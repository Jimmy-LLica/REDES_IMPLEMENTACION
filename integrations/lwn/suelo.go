package device

import (
	"encoding/binary"
	"encoding/json"
	"math"
	"math/rand"
	"os"
	"strconv"
	"sync"
	"time"

	"github.com/brocaar/lorawan"
)

var soilMu sync.Mutex
var soils = make(map[string][]float64)
var previous = make(map[string]time.Time)
var irrigation = make(map[string]int)
var soilRng = rand.New(rand.NewSource(71))
var layoutOnce sync.Once
var layouts map[string][4]int

func soilLayout(id string) ([4]int, bool) {
	layoutOnce.Do(func() {
		if data, err := os.ReadFile("/app/suelos.json"); err == nil {
			json.Unmarshal(data, &layouts)
		}
	})
	if layout, ok := layouts[id]; ok {
		return layout, true
	}
	return [4]int{0, 1, 2, 3}, false
}
func (d *Device) riegoPayload(original lorawan.Payload) lorawan.Payload {
	p, err := original.MarshalBinary()
	if err != nil || len(p) != 46 || p[0] != 3 {
		return original
	}
	soilMu.Lock()
	defer soilMu.Unlock()
	id := d.Info.DevEUI.String()
	now := time.Now()
	layout, calibrated := soilLayout(id)
	lower := []float64{12, 18, 26, 35}
	upper := []float64{18, 26, 35, 45}
	drying := []float64{4.8, 3.8, 3, 2.2}
	gain := []float64{.55, .43, .35, .27}
	wet := []float64{900, 1000, 1100, 1200}
	dry := []float64{3600, 3500, 3400, 3300}
	cc := []float64{18, 26, 35, 45}
	qa := []float64{.0000004, .0000006, .0000008, .000001}
	values, ok := soils[id]
	if !ok {
		values = make([]float64, 4)
		for i, t := range layout {
			values[i] = lower[t] + 1
		}
		values[0] -= 2
		irrigation[id] = -1
	}
	faults := make(map[string][]int)
	json.Unmarshal([]byte(os.Getenv("RG_SENSOR_FAILURES")), &faults)
	failed := make(map[int]bool)
	bad := make([]int, 4)
	for _, index := range faults[id] {
		if index >= 0 && index < 16 {
			failed[index] = true
			bad[index/4]++
		}
	}
	temperature := 24.0
	if value, err := strconv.ParseFloat(os.Getenv("RG_TEMPERATURE_C"), 64); err == nil {
		temperature = value
	}
	offset, _ := strconv.ParseFloat(os.Getenv("RG_SENSOR_OFFSET_ADC"), 64)
	// Modelo remoto en minutos reales; RF y volumen SQL comparten esta escala.
	elapsed := now.Sub(previous[id]).Minutes()
	if !ok {
		elapsed = 0
	}
	if elapsed > 2 {
		elapsed = 2
	}
	active := irrigation[id]
	if active >= 0 && bad[active] >= 2 {
		active = -1
	}
	for i := range values {
		values[i] = math.Max(0, values[i]-drying[layout[i]]*elapsed/1440)
		if i == active {
			values[i] += gain[layout[i]] * elapsed
		}
	}
	observed := make([]float64, 4)
	counts := make([]int, 4)
	for i := 0; i < 16; i++ {
		if failed[i] {
			binary.BigEndian.PutUint16(p[14+2*i:16+2*i], 65535)
			continue
		}
		s := i / 4
		t := layout[s]
		b := -cc[t]/(dry[t]-wet[t]) - qa[t]*(dry[t]+wet[t])
		c := -qa[t]*dry[t]*dry[t] - b*dry[t]
		raw := (-b - math.Sqrt(b*b-4*qa[t]*(c-values[s]))) / (2 * qa[t])
		raw = math.Max(1, math.Min(4094, math.Round(raw+soilRng.NormFloat64()*3+(temperature-25)*1.5+offset)))
		binary.BigEndian.PutUint16(p[14+2*i:16+2*i], uint16(raw))
		observed[s] += math.Max(0, math.Min(100, qa[t]*raw*raw+b*raw+c))
		counts[s]++
	}
	for i := range observed {
		if counts[i] > 0 {
			observed[i] /= float64(counts[i])
		}
	}
	if active >= 0 && observed[active] >= upper[layout[active]] {
		active = -1
	}
	if active < 0 {
		for i := range values {
			if bad[i] < 2 && observed[i] <= lower[layout[i]] && (active < 0 || observed[i]/lower[layout[i]] < observed[active]/lower[layout[active]]) {
				active = i
			}
		}
	}
	p[1] = byte(active + 1)
	if calibrated {
		p[1] |= 0x80
	}
	binary.BigEndian.PutUint32(p[10:14], uint32(now.Unix()))
	if active >= 0 {
		binary.BigEndian.PutUint16(p[6:8], 1200)
		binary.BigEndian.PutUint16(p[8:10], 180)
	} else {
		binary.BigEndian.PutUint16(p[6:8], 0)
		binary.BigEndian.PutUint16(p[8:10], 0)
	}
	binary.BigEndian.PutUint16(p[2:4], uint16(int16(math.Round(temperature*100))))
	soils[id] = values
	previous[id] = now
	irrigation[id] = active
	return &lorawan.DataPayload{Bytes: p}
}

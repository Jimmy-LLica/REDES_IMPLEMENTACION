package forwarder

// Modelo didáctico de pérdidas logarítmicas y captura simplificada.
// No modela propagación medida, multitrayecto, interferencia externa ni colisión simétrica.
import (
 "fmt"
 "math"
 "math/rand"
 "os"
 "strconv"
 "sync"
 "time"
 m "github.com/arslab/lwnsimulator/simulator/components/forwarder/models"
 pkt "github.com/arslab/lwnsimulator/simulator/resources/communication/packets"
 loc "github.com/arslab/lwnsimulator/simulator/resources/location"
)
var rfMu sync.Mutex
var busy = make(map[string]time.Time)
var rng = rand.New(rand.NewSource(42))
func radio(p pkt.RXPK, d m.InfoDevice, g m.InfoGateway) (pkt.RXPK, bool) {
 rfMu.Lock(); defer rfMu.Unlock()
 distance := math.Max(1, loc.GetDistance(d.Location.Latitude,d.Location.Longitude,g.Location.Latitude,g.Location.Longitude)*1000)
 p.RSSI = int16(math.Round(14 - 31.7 - 27*math.Log10(distance) + 2*rng.NormFloat64()))
 p.LSNR = float64(p.RSSI) + 117
 sf, bw := 7, 125
 fmt.Sscanf(p.DatR,"SF%dBW%d",&sf,&bw)
 symbol := math.Pow(2,float64(sf))/float64(bw*1000)
 de:=0.0; if symbol>=0.016 {de=1}
 symbols:=8+math.Max(0,math.Ceil((8*float64(p.Size)-4*float64(sf)+44)/(4*(float64(sf)-2*de))))*5
 toa:=time.Duration((12.25+symbols)*symbol*1e9)
 key:=fmt.Sprintf("%s:%.3f:%d",g.MACAddress,p.Frequency,sf)
 now:=time.Now()
 drop,_:=strconv.ParseFloat(os.Getenv("RG_RF_DROP"),64)
 if now.Before(busy[key]) || p.LSNR < -7.5-2.5*float64(sf-7) || rng.Float64()<drop {
  fmt.Printf("RG_RF_DROP dev=%s gw=%s distance=%.1f sf=%d rssi=%d snr=%.1f\n",d.DevEUI,g.MACAddress,distance,sf,p.RSSI,p.LSNR)
  return p,false
 }
 busy[key]=now.Add(toa)
 return p,true
}

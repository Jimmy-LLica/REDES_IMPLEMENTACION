'use strict';

// Valores de ensayo. No sustituyen una curva medida ni una caracterización de campo.
const Agronomia = (() => {
  const PROFILES = Object.freeze({
    arenoso: { name: 'Arenoso', cc: 18, pmp: 7, lower: 12, upper: 18, drying: 4.8, gain: .55, a: .0000004, dry: 3600, wet: 900 },
    franco_arenoso: { name: 'Franco-arenoso', cc: 26, pmp: 11, lower: 18, upper: 26, drying: 3.8, gain: .43, a: .0000006, dry: 3500, wet: 1000 },
    franco: { name: 'Franco', cc: 35, pmp: 16, lower: 26, upper: 35, drying: 3, gain: .35, a: .0000008, dry: 3400, wet: 1100 },
    franco_arcilloso: { name: 'Franco-arcilloso', cc: 45, pmp: 23, lower: 35, upper: 45, drying: 2.2, gain: .27, a: .000001, dry: 3300, wet: 1200 }
  });
  const TYPES = Object.freeze(Object.keys(PROFILES));
  const POSITIONS = [[2.5, 2.5], [7.5, 2.5], [2.5, 7.5], [7.5, 7.5]];
  const FARMS = Object.freeze({
    'tacna-centro': { name: 'Tacna Centro', lat: -18.0146, lon: -70.2536, sources: ['wokwi'], ttl: 4200, soilTypes: TYPES },
    'tacna-norte': { name: 'Tacna Norte', lat: -17.9946, lon: -70.2536, sources: ['packet-tracer', 'lorawan'], ttl: 8500, soilTypes: ['arenoso', 'arenoso', 'franco_arenoso', 'franco'] },
    'tacna-sur': { name: 'Tacna Sur', lat: -18.0446, lon: -70.2536, sources: ['packet-tracer', 'lorawan'], ttl: 8500, soilTypes: ['franco_arcilloso', 'franco', 'franco_arcilloso', 'franco_arenoso'] },
    'tacna-este': { name: 'Tacna Este', lat: -18.0146, lon: -70.2136, sources: ['lorawan'], ttl: 90000, soilTypes: ['franco', 'franco', 'franco_arenoso', 'franco_arcilloso'] }
  });
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  function curve(type) {
    const p = PROFILES[type];
    if (!p) throw new RangeError('Tipo de suelo desconocido');
    const b = -p.cc / (p.dry - p.wet) - p.a * (p.dry + p.wet);
    return { a: p.a, b, c: -p.a * p.dry * p.dry - b * p.dry };
  }
  function calibrate(raw, type) {
    if (!Number.isInteger(raw) || raw <= 0 || raw >= 4095) return null;
    const { a, b, c } = curve(type);
    return clamp(a * raw * raw + b * raw + c, 0, 100);
  }
  function rawFor(moisture, type) {
    const { a, b, c } = curve(type);
    return Math.round(clamp((-b - Math.sqrt(b * b - 4 * a * (c - moisture))) / (2 * a), 1, 4094));
  }
  function sectors(raw, types = TYPES) {
    if (!Array.isArray(raw) || raw.length !== 16 || !Array.isArray(types) || types.length !== 4
      || !types.every(t => Object.hasOwn(PROFILES, t))
      || !raw.every(n => n === null || (Number.isInteger(n) && n >= 0 && n <= 4095))) {
      throw new RangeError('Se requieren 16 ADC de 12 bits (o null) y cuatro perfiles de suelo');
    }
    return types.map((type, index) => {
      const p = PROFILES[type];
      const sensors = raw.slice(index * 4, index * 4 + 4).map((adc, j) => {
        const moisture = calibrate(adc, type);
        return { id: 'S' + (index + 1) + '-H' + (j + 1), raw: adc, moisture,
          uncalibrated: moisture === null ? null : 100 * (4095 - adc) / 4095,
          valid: moisture !== null, x: POSITIONS[j][0], y: POSITIONS[j][1], radius: 3.54 };
      });
      const valid = sensors.filter(s => s.valid);
      // Se tolera una avería; con dos o más se inhibe ese sector.
      return { id: 'S' + (index + 1), type, ...p, sensors, operational: valid.length >= 3,
        coverage: valid.length * 25, degraded: valid.length < 4,
        moisture: valid.length >= 3 ? valid.reduce((s, v) => s + v.moisture, 0) / valid.length : null };
    });
  }
  function gaussian(random = Math.random) {
    return Math.sqrt(-2 * Math.log(Math.max(Number.EPSILON, random()))) * Math.cos(2 * Math.PI * random());
  }
  function simulate(moisture, type, { temperature = 25, noise = 3, offset = 0, drift = 1.5, random = Math.random } = {}) {
    return Math.round(clamp(rawFor(moisture, type) + gaussian(random) * noise + (temperature - 25) * drift + offset, 1, 4094));
  }
  function distanceBetween(from, to) {
    const radians = degrees => degrees * Math.PI / 180;
    const lat = radians(to.lat - from.lat);
    const lon = radians(to.lon - from.lon);
    const a = Math.sin(lat / 2) ** 2 + Math.cos(radians(from.lat)) * Math.cos(radians(to.lat)) * Math.sin(lon / 2) ** 2;
    return 6371000 * 2 * Math.asin(Math.sqrt(Math.min(1, a)));
  }
  return { PROFILES, TYPES, POSITIONS, FARMS, curve, calibrate, rawFor, sectors, simulate, distanceBetween };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = Agronomia;

'use strict';

const Telemetria = (() => {
  const agro = typeof Agronomia !== 'undefined' ? Agronomia : require('./agronomia');
  const AREAS = Object.freeze({
    'tacna-centro': { name: 'Tacna Centro', source: 'wokwi', ttl: 4200 },
    'tacna-norte': { name: 'Tacna Norte', source: 'packet-tracer', ttl: 8500 },
    'tacna-sur': { name: 'Tacna Sur', source: 'packet-tracer', ttl: 8500 },
    'tacna-este': { name: 'Tacna Este', source: 'lorawan', ttl: 90000 }
  });
  const between = (value, min, max) => Number.isFinite(value) && value >= min && value <= max;
  const present = (value, min, max) => value === null || between(value, min, max);

  function accept(store, data, source, now, config) {
    const reject = (error, status = 400) => {
      if (data && Object.hasOwn(AREAS, data.farm)) {
        store._diagnostics ||= {};
        store._diagnostics[data.farm] = { at: now, error, status };
      }
      return { error, status };
    };
    if (!data || ![2, 3].includes(data.v)) return reject('Se requiere telemetría v2 o v3.');
    const area = Object.hasOwn(AREAS, data.farm) ? AREAS[data.farm] : null;
    let calibrated = null;
    if (data.v === 3) {
      // Los programas Cisco recién generados declaran el perfil; el .pkt anterior conserva la calibración original.
      const types = source === 'lorawan' && data.soilLayout === 'parcela' ? agro.FARMS[data.farm]?.soilTypes : data.soilTypes;
      try { calibrated = agro.sectors(data.raw, types); }
      catch (error) { return reject(error.message); }
      data = { ...data, soil: calibrated.map(s => s.moisture) };
    }
    const ttl = source === 'lorawan' ? 90000 : area?.ttl;
    if (!area || !agro.FARMS[data.farm].sources.includes(source) || typeof data.boot !== 'string' || !/^[a-zA-Z0-9_-]{1,40}$/.test(data.boot)
      || !Number.isSafeInteger(data.seq) || !between(data.seq, 1, 4294967295)
      || !Number.isInteger(data.valve) || !between(data.valve, 0, 4)
      || !between(data.flow, 0, config.flow) || !between(data.pressure, 0, config.pressure)
      || !Array.isArray(data.soil) || data.soil.length !== 4 || !data.soil.every((value) => present(value, 0, 100))
      || !data.air || !present(data.air.temperature, -40, 80) || !present(data.air.humidity, 0, 100)) {
      return reject('Campos o parcela inválidos.');
    }
    if (source === 'wokwi' && data.sampledAt === 0) return { sync: true };
    if (!Number.isSafeInteger(data.sampledAt) || data.sampledAt <= 0
      || data.sampledAt > now + 1500 || now - data.sampledAt >= ttl) {
      return reject('Muestra vencida o reloj fuera de rango.', 409);
    }
    const entry = store[data.farm] || { packets: 0, samples: 0, inBand: 0, liters: 0, last: null, retired: [] };
    const previous = entry.last;
    if (source === 'packet-tracer' && previous?.source === 'lorawan' && available(previous, data.farm, now)) {
      return reject('LoRaWAN es la fuente activa de esta parcela; no mezclar con Packet Tracer.', 409);
    }
    if (previous && (entry.retired.includes(data.boot) || data.sampledAt < previous.sampledAt
      || (data.boot === previous.boot && data.seq <= previous.seq)
      || (data.boot !== previous.boot && data.sampledAt <= previous.sampledAt))) {
      return reject('Muestra repetida o fuera de orden.', 409);
    }
    if (previous?.boot !== undefined && previous.boot !== data.boot) {
      entry.retired = [...entry.retired, previous.boot].slice(-16);
    }
    const elapsed = previous ? data.sampledAt - previous.sampledAt : 0;
    let intervalLiters = 0;
    if (previous?.boot === data.boot && data.valve > 0 && data.valve === previous.valve && elapsed > 0 && elapsed < ttl) {
      intervalLiters = (previous.flow + data.flow) * elapsed / 120000;
      entry.liters += intervalLiters;
    }
    for (const [index, moisture] of data.soil.entries()) {
      if (moisture === null) continue;
      entry.samples++;
      const band = calibrated?.[index] || config;
      if (moisture >= band.lower && moisture <= band.upper) entry.inBand++;
    }
    entry.packets++;
    const packet = {
      boot: data.boot, seq: data.seq, valve: data.valve, flow: data.flow, pressure: data.pressure,
      soil: data.soil, air: { temperature: data.air.temperature, humidity: data.air.humidity },
      sampledAt: data.sampledAt, at: now, source, ttl, v: data.v,
      sectors: calibrated, raw: data.raw || null, rf: data.rf || null, intervalLiters
    };
    if (data.rf) {
      const gap = previous?.rf && previous.boot === data.boot ? Math.max(0, data.rf.fcnt - previous.rf.fcnt - 1) : 0;
      entry.rfReceived = (entry.rfReceived || 0) + 1;
      entry.rfMissing = (entry.rfMissing || 0) + gap;
      packet.rf.missing = gap;
    }
    entry.last = packet;
    store[data.farm] = entry;
    return { packet, entry };
  }

  function available(packet, area, now) {
    const ttl = packet?.ttl || AREAS[area]?.ttl || 0;
    return Boolean(packet && now >= packet.at && now - packet.sampledAt < ttl && now - packet.at < ttl);
  }

  function summary(store, now) {
    return Object.entries(AREAS).map(([id, area]) => {
      const item = store[id];
      const last = item?.last || null;
      const soil = last?.soil.filter((value) => value !== null) || [];
      return {
        id, name: area.name, source: last?.source || area.source, last, online: available(last, id, now),
        ttl: last?.ttl || area.ttl, receivedAge: last ? Math.max(0, now - last.at) : null,
        diagnostic: store._diagnostics?.[id] || null,
        rfReceived: item?.rfReceived || 0, rfMissing: item?.rfMissing || 0,
        pdr: item?.rfReceived ? 100 * item.rfReceived / (item.rfReceived + item.rfMissing) : null,
        age: last ? Math.max(0, now - last.sampledAt) : null,
        packets: item?.packets ?? 0, samples: item?.samples ?? 0, liters: item?.liters ?? 0,
        band: item?.samples ? 100 * item.inBand / item.samples : null,
        meanSoil: soil.length ? soil.reduce((sum, value) => sum + value, 0) / soil.length : null
      };
    });
  }

  return { accept, available, summary };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = Telemetria;

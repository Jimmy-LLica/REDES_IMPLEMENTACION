'use strict';
const LoRaWAN = (() => {
  const DEVICES = { 'a840410000000001': 'tacna-norte', 'a840410000000002': 'tacna-sur', 'a840410000000003': 'tacna-este' };
  const AU915_CHANNELS = Object.freeze([915.2, 915.4, 915.6, 915.8, 916.0, 916.2, 916.4, 916.6]);
  function toHex(bytes) {
    return Array.from(bytes, b => b.toString(16).padStart(2, '0').toUpperCase()).join('');
  }
  function sensitivity(sf) {
    return -7.5 - 2.5 * (sf - 7);
  }
  function describeFrame(rawHex) {
    if (typeof rawHex !== 'string' || !/^[0-9a-fA-F]{92}$/.test(rawHex)) return null;
    const hex = rawHex.toUpperCase();
    const byte = i => parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    const u16 = i => (byte(i) << 8) | byte(i + 1);
    const s16 = i => { const v = u16(i); return v > 32767 ? v - 65536 : v; };
    const u32 = i => ((byte(i) * 16777216) + (byte(i + 1) << 16) + (byte(i + 2) << 8) + byte(i + 3)) >>> 0;
    const vByte = byte(0), flags = byte(1), valve = flags & 0x7f, design = Boolean(flags & 0x80);
    const epoch = u32(10);
    const probes = Array.from({ length: 16 }, (_, i) => {
      const adc = u16(14 + i * 2);
      return {
        id: 'S' + (Math.floor(i / 4) + 1) + '-H' + ((i % 4) + 1),
        hex: hex.slice(28 + i * 4, 32 + i * 4),
        adc: adc === 65535 ? null : adc,
        fault: adc === 65535
      };
    });
    return [
      { key: 'ver', label: 'Versión', range: 'B0', bytes: hex.slice(0, 2), cls: 'seg-ver', detail: 'RG3 (v' + vByte + ')' },
      { key: 'valve', label: 'Válvula + Diseño', range: 'B1', bytes: hex.slice(2, 4), cls: 'seg-valve',
        detail: (valve ? 'Válvula S' + valve : 'Válvulas cerradas') + (design ? ' · perfil parcela' : ' · perfil base') },
      { key: 'temp', label: 'Temp. aire', range: 'B2–B3', bytes: hex.slice(4, 8), cls: 'seg-air', detail: (s16(2) / 100).toFixed(2) + ' °C' },
      { key: 'hum', label: 'Humedad aire', range: 'B4–B5', bytes: hex.slice(8, 12), cls: 'seg-air', detail: (u16(4) / 100).toFixed(2) + ' %' },
      { key: 'flow', label: 'Caudal', range: 'B6–B7', bytes: hex.slice(12, 16), cls: 'seg-hyd', detail: (u16(6) / 100).toFixed(2) + ' L/min' },
      { key: 'pres', label: 'Presión', range: 'B8–B9', bytes: hex.slice(16, 20), cls: 'seg-hyd', detail: (u16(8) / 100).toFixed(2) + ' bar' },
      { key: 'ts', label: 'Timestamp UTC', range: 'B10–B13', bytes: hex.slice(20, 28), cls: 'seg-time',
        detail: epoch ? new Date(epoch * 1000).toISOString().replace('.000Z', 'Z') : '0 (hora GW)' },
      { key: 'adc', label: '16 sondas ADC', range: 'B14–B45', bytes: hex.slice(28, 92), cls: 'seg-adc', probes }
    ];
  }
  // RG3, 46 bytes big endian. El bit 7 del byte de válvula habilita el diseño por parcela.
  function decode(bytes) {
    if (bytes.length !== 46 || bytes[0] !== 3 || (bytes[1] & 0x7f) > 4) throw new RangeError('Trama RG3 inválida');
    const u16 = i => (bytes[i] << 8) | bytes[i + 1];
    const temp = u16(2);
    return { v: 3, valve: bytes[1] & 0x7f, ...(bytes[1] & 0x80 ? { soilLayout: 'parcela' } : {}), air: { temperature: (temp > 32767 ? temp - 65536 : temp) / 100, humidity: u16(4) / 100 },
      flow: u16(6) / 100, pressure: u16(8) / 100,
      sampledAt: ((bytes[10] * 16777216 + bytes[11] * 65536 + bytes[12] * 256 + bytes[13]) >>> 0) * 1000,
      raw: Array.from({ length: 16 }, (_, i) => u16(14 + i * 2) === 65535 ? null : u16(14 + i * 2)) };
  }
  function encode(packet) {
    const bytes = new Uint8Array(46);
    const view = new DataView(bytes.buffer);
    bytes[0] = 3; bytes[1] = packet.valve | (packet.soilLayout === 'parcela' ? 0x80 : 0);
    view.setInt16(2, Math.round(packet.air.temperature * 100));
    view.setUint16(4, Math.round(packet.air.humidity * 100));
    view.setUint16(6, Math.round(packet.flow * 100)); view.setUint16(8, Math.round(packet.pressure * 100));
    view.setUint32(10, Math.floor(packet.sampledAt / 1000));
    packet.raw.forEach((v, i) => view.setUint16(14 + i * 2, v === null ? 65535 : v));
    return bytes;
  }
  function airtime(bytes, sf, bandwidth = 125000, codingRate = 1) {
    const symbol = 2 ** sf / bandwidth;
    const de = symbol >= .016 ? 1 : 0;
    const payload = 8 + Math.max(0, Math.ceil((8 * bytes - 4 * sf + 28 + 16) / (4 * (sf - 2 * de))) * (codingRate + 4));
    return (8 + 4.25 + payload) * symbol * 1000;
  }
  function uplink(event, now = Date.now()) {
    const devEui = event.deviceInfo?.devEui?.toLowerCase();
    const farm = DEVICES[devEui];
    if (!farm || event.fPort !== 10 || !Number.isInteger(event.fCnt) || event.fCnt < 0) throw new RangeError('Uplink no registrado o puerto distinto de 10');
    const bytes = Buffer.from(event.data || '', 'base64');
    const packet = decode(bytes);
    const rx = [...(event.rxInfo || [])].sort((a, b) => b.snr - a.snr)[0];
    const lora = event.txInfo?.modulation?.lora;
    if (!rx || !lora || !Number.isFinite(rx.rssi) || !Number.isFinite(rx.snr)) throw new RangeError('Uplink sin metadatos RF');
    // Los nodos heredados de LWN usan una carga estática sin reloj: usar el tiempo de recepción de GW, nunca Date.now como muestra.
    if (!packet.sampledAt) packet.sampledAt = Date.parse(rx.gwTime || event.time || '');
    return { ...packet, farm, boot: 'lora-' + (event.devAddr || event.deviceInfo.devAddr || 'session'), seq: event.fCnt + 1,
      rf: { devEui, devAddr: event.devAddr || event.deviceInfo?.devAddr || null, fPort: event.fPort, gatewayId: rx.gatewayId,
        fcnt: event.fCnt, frequency: event.txInfo.frequency / 1e6,
        sf: lora.spreadingFactor, bandwidth: lora.bandwidth, rssi: rx.rssi, snr: rx.snr,
        toaMs: airtime(46 + 13, lora.spreadingFactor, lora.bandwidth), payloadBytes: 46,
        rawHex: toHex(bytes), latencyMs: now - packet.sampledAt, simulated: true } };
  }
  return { DEVICES, AU915_CHANNELS, decode, encode, toHex, sensitivity, describeFrame, airtime, uplink };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = LoRaWAN;

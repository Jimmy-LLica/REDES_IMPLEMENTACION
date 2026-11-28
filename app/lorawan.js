'use strict';
const LoRaWAN = (() => {
  const DEVICES = { 'a840410000000001': 'tacna-norte', 'a840410000000002': 'tacna-sur', 'a840410000000003': 'tacna-este' };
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
    const packet = decode(Buffer.from(event.data || '', 'base64'));
    const rx = [...(event.rxInfo || [])].sort((a, b) => b.snr - a.snr)[0];
    const lora = event.txInfo?.modulation?.lora;
    if (!rx || !lora || !Number.isFinite(rx.rssi) || !Number.isFinite(rx.snr)) throw new RangeError('Uplink sin metadatos RF');
    // Los nodos heredados de LWN usan una carga estática sin reloj: usar el tiempo de recepción de GW, nunca Date.now como muestra.
    if (!packet.sampledAt) packet.sampledAt = Date.parse(rx.gwTime || event.time || '');
    return { ...packet, farm, boot: 'lora-' + (event.devAddr || event.deviceInfo.devAddr || 'session'), seq: event.fCnt + 1,
      rf: { devEui, gatewayId: rx.gatewayId, fcnt: event.fCnt, frequency: event.txInfo.frequency / 1e6,
        sf: lora.spreadingFactor, bandwidth: lora.bandwidth, rssi: rx.rssi, snr: rx.snr,
        toaMs: airtime(46 + 13, lora.spreadingFactor, lora.bandwidth), payloadBytes: 46,
        latencyMs: now - packet.sampledAt, simulated: true } };
  }
  return { DEVICES, decode, encode, airtime, uplink };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = LoRaWAN;

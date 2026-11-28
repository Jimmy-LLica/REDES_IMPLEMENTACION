// Codec Javascript de ChirpStack. RG3 big endian, puerto 10, 46 bytes.
function decodeUplink(input) {
  var b = input.bytes;
  if (input.fPort !== 10 || b.length !== 46 || b[0] !== 3 || (b[1] & 127) > 4) return { errors: ['RG3 inválido'] };
  function u16(i) { return (b[i] << 8) | b[i + 1]; }
  var t = u16(2), raw = [];
  for (var i = 0; i < 16; i++) { var n = u16(14 + 2 * i); raw.push(n === 65535 ? null : n); }
  var result = { v: 3, valve: b[1] & 127, raw: raw,
    sampledAt: (b[10] * 16777216 + b[11] * 65536 + b[12] * 256 + b[13]) * 1000,
    flow: u16(6) / 100, pressure: u16(8) / 100,
    air: { temperature: (t > 32767 ? t - 65536 : t) / 100, humidity: u16(4) / 100 } };
  if (b[1] & 128) result.soilLayout = 'parcela';
  return { data: result };
}

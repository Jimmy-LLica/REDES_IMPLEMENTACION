'use strict';
const fs = require('node:fs');
const path = require('node:path');
const agro = require('../app/agronomia');
const file = path.join(__dirname, '../wokwi/diagram.json');
const diagram = JSON.parse(fs.readFileSync(file));
diagram.parts = diagram.parts.filter(p => !/^soil\d+$/.test(p.id) && p.id !== 'frontend');
diagram.connections = diagram.connections.filter(c => !c.some(v => typeof v === 'string' && /^(soil\d+|frontend):/.test(v)));
diagram.parts.push({ type: 'chip-frontend', id: 'frontend', top: 65, left: -200, attrs: {} });
agro.TYPES.forEach((type, s) => {
  for (let h = 0; h < 4; h++) {
    const id = 'soil' + (s * 4 + h + 1);
    const adc = agro.rawFor(agro.PROFILES[type].lower - 1, type);
    diagram.parts.push({ type: 'wokwi-potentiometer', id, top: -300 + s * 190 + Math.floor(h / 2) * 80,
      left: -620 + h % 2 * 135, attrs: { value: String(Math.round(adc * 1023 / 4095)), label: 'S' + (s + 1) + '-H' + (h + 1) } });
    diagram.connections.push([id + ':SIG', 'frontend:C' + (s * 4 + h), 'green', []],
      [id + ':VCC', 'esp:3V3', 'red', []], [id + ':GND', 'esp:GND.1', 'black', []]);
  }
});
for (const [pin, gpio] of [['S0',12],['S1',13],['S2',14],['S3',27],['SDA',25],['SCL',26],['VCC','3V3'],['GND','GND.1']]) {
  diagram.connections.push(['frontend:' + pin, 'esp:' + gpio, pin === 'GND' ? 'black' : 'blue', []]);
}
fs.writeFileSync(file, JSON.stringify(diagram, null, 2) + '\n');
console.log('Circuito v3: 16 sondas independientes, multiplexor + ADC funcional I2C, DHT22 y cuatro válvulas.');

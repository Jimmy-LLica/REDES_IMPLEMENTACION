'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const agro = require('../app/agronomia');
const { DEVICES } = require('../app/lorawan');
const layouts = Object.fromEntries(Object.entries(DEVICES).map(([dev, farm]) => [dev, agro.FARMS[farm].soilTypes.map(type => agro.TYPES.indexOf(type))]));
fs.writeFileSync(path.join(__dirname, 'lwn', 'suelos.json'), JSON.stringify(layouts, null, 2) + '\n');
const here = __dirname;
if (!fs.existsSync(path.join(here, '.env'))) {
  fs.writeFileSync(path.join(here, '.env'), 'RG_DB_PASSWORD=' + crypto.randomBytes(24).toString('hex') + '\nRG_API_SECRET=' + crypto.randomBytes(32).toString('hex') + '\n');
}
const secret = fs.readFileSync(path.join(here, '.env'), 'utf8').match(/^RG_DB_PASSWORD=(.+)$/m)[1];
// Usuario de laboratorio generado localmente, nunca subir .env al repositorio.
fs.writeFileSync(path.join(here, 'sql', '000-chirpstack.sql'), "CREATE DATABASE chirpstack;\n\\connect chirpstack\nCREATE EXTENSION IF NOT EXISTS pg_trgm;\nCREATE EXTENSION IF NOT EXISTS hstore;\nCREATE EXTENSION IF NOT EXISTS \"uuid-ossp\";\n");
const quote = v => "'" + String(v).replaceAll("'", "''") + "'";
let sql = '';
for (const [farm, p] of Object.entries(agro.FARMS)) {
  const distance = agro.distanceBetween(agro.FARMS['tacna-centro'], p);
  sql += `INSERT INTO dim_parcelas VALUES (${quote(farm)},${quote(p.name)},${p.lat},${p.lon},${distance},${quote(p.sources.at(-1))}) ON CONFLICT(farm_id) DO UPDATE SET distancia_gw_m=EXCLUDED.distancia_gw_m;\n`;
  p.soilTypes.forEach((type, i) => {
    const s = farm + '-S' + (i + 1), profile = agro.PROFILES[type], c = agro.curve(type);
    sql += `INSERT INTO dim_sectores VALUES (${quote(s)},${quote(farm)},${quote(type)},${profile.cc},${profile.pmp},${profile.lower},${profile.upper},100,${c.a},${c.b},${c.c}) ON CONFLICT(sector_id) DO UPDATE SET tipo_suelo=EXCLUDED.tipo_suelo, cc_pct=EXCLUDED.cc_pct, pmp_pct=EXCLUDED.pmp_pct, umbral_min=EXCLUDED.umbral_min, umbral_max=EXCLUDED.umbral_max, curva_a=EXCLUDED.curva_a, curva_b=EXCLUDED.curva_b, curva_c=EXCLUDED.curva_c;\n`;
    agro.POSITIONS.forEach(([x, y], j) => {
      sql += `INSERT INTO dim_sensores VALUES (${quote(s + '-H' + (j + 1))},${quote(s)},${x},${y},3.54,${profile.dry},${profile.wet}) ON CONFLICT(sensor_id) DO UPDATE SET adc_seco=EXCLUDED.adc_seco, adc_humedo=EXCLUDED.adc_humedo;\n`;
    });
  });
}
fs.writeFileSync(path.join(here, 'sql', '002-dimensiones.sql'), sql);
console.log('Configuración y 64 sensores preparados para Docker Engine/Compose. Para despliegue automático consulta integrations/VPS-WEB.md.');
console.log('Con el complemento de túnel activo: postgres://riegoguard:' + secret.replace(/./g, '*') + '@127.0.0.1:15432/riegoguard');

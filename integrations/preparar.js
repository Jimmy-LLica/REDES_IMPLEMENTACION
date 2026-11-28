'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const agro = require('../app/agronomia');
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
  const distance = Math.hypot((p.lat + 18.0146) * 111320, (p.lon + 70.2536) * 111320 * Math.cos(18.0146 * Math.PI / 180));
  sql += `INSERT INTO dim_parcelas VALUES (${quote(farm)},${quote(p.name)},${p.lat},${p.lon},${distance},${quote(p.sources.at(-1))}) ON CONFLICT(farm_id) DO NOTHING;\n`;
  agro.TYPES.forEach((type, i) => {
    const s = farm + '-S' + (i + 1), profile = agro.PROFILES[type], c = agro.curve(type);
    sql += `INSERT INTO dim_sectores VALUES (${quote(s)},${quote(farm)},${quote(type)},${profile.cc},${profile.pmp},${profile.lower},${profile.upper},100,${c.a},${c.b},${c.c}) ON CONFLICT(sector_id) DO NOTHING;\n`;
    agro.POSITIONS.forEach(([x, y], j) => {
      sql += `INSERT INTO dim_sensores VALUES (${quote(s + '-H' + (j + 1))},${quote(s)},${x},${y},3.54,${profile.dry},${profile.wet}) ON CONFLICT(sensor_id) DO NOTHING;\n`;
    });
  });
}
fs.writeFileSync(path.join(here, 'sql', '002-dimensiones.sql'), sql);
console.log('Configuración y 64 sensores preparados para Docker Engine/Compose. Para despliegue automático consulta integrations/VPS-WEB.md.');
console.log('Con el complemento de túnel activo: postgres://riegoguard:' + secret.replace(/./g, '*') + '@127.0.0.1:15432/riegoguard');

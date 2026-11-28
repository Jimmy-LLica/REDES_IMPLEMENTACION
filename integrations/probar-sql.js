'use strict';
// Prueba real contra PostgreSQL/TimescaleDB. Solo se ejecuta al solicitarla.
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { Pool } = require('pg');
const agro = require('../app/agronomia');
const telemetry = require('../app/telemetria');
const model = require('../app/simulador');
const { create } = require('../app/persistencia');

async function run() {
  if (!process.env.RG_DATABASE_URL) throw new Error('Define RG_DATABASE_URL con una base de pruebas TimescaleDB; no uses el histórico de exposición.');
  const pool = new Pool({ connectionString: process.env.RG_DATABASE_URL });
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'riegoguard-sql-'));
  const service = create({ root, pool, interval: 60000 });
  try {
    for (const file of ['001-esquema.sql','002-dimensiones.sql']) await pool.query(await fs.readFile(path.join(__dirname,'sql',file),'utf8'));
    const ts = Date.now(); const boot = 'sql-test-' + crypto.randomBytes(4).toString('hex');
    const raw = agro.TYPES.flatMap(t => Array(4).fill(agro.rawFor(agro.PROFILES[t].lower, t)));
    const input = { v:3, farm:'tacna-centro',boot,seq:1,sampledAt:ts,raw,valve:1,flow:12,pressure:1.8,air:{temperature:24,humidity:55} };
    const centro = telemetry.accept({},input,'wokwi',ts,model.CONFIG).packet;
    assert.ok(centro); await service.record(input.farm,centro);
    await service.recordEvents(input.farm,'event-'+boot,[{id:1,title:'Válvula S1 abierta',detail:'Prueba SQL aislada',kind:'water',minute:360}]);
    await service.flush();assert.equal(service.status().pending,0,service.status().error);
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM fact_lecturas_suelo WHERE ts=$1',[new Date(ts)])).rows[0].n,16);
    // Un reintento conserva la misma clave y el mismo tiempo de adquisición.
    await service.record(input.farm,centro);await service.flush();
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM fact_lecturas_suelo WHERE ts=$1',[new Date(ts)])).rows[0].n,16);
    for (const view of ['bi_operacion','bi_calibracion','bi_red','bi_tiempo_banda']) await pool.query('SELECT * FROM '+view+' LIMIT 1');
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM timescaledb_information.hypertables WHERE hypertable_name LIKE 'fact_%'")).rows[0].n,4);
    console.log('SQL OK: 16 lecturas, transacción, evento, reintento sin duplicados, cuatro vistas y cuatro hypertables.');
  } finally {await service.close();}
}
run().catch(error=>{console.error(error.message);process.exitCode=1;});

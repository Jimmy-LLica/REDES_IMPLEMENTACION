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
    // Las lecturas de la prueba histórica deben preceder al final de la consulta.
    const ts = Date.now() - 2000; const boot = 'sql-test-' + crypto.randomBytes(4).toString('hex');
    const raw = agro.TYPES.flatMap(t => Array(4).fill(agro.rawFor(agro.PROFILES[t].lower, t)));
    const input = { v:3, farm:'tacna-centro',boot,seq:1,sampledAt:ts,raw,valve:1,flow:12,pressure:1.8,air:{temperature:24,humidity:55} };
    const centro = telemetry.accept({},input,'wokwi',ts,model.CONFIG).packet;
    assert.ok(centro); await service.record(input.farm,centro);
    await service.recordEvents(input.farm,'event-'+boot,[{id:1,title:'Válvula S1 abierta',detail:'Prueba SQL aislada',kind:'water',minute:360}]);
    await service.recordBaseline(ts, [{ service: 'Mosquitto MQTT', zone: 'Core', proto: 'TCP', port: 1883, ip: '10.40.0.35', ok: true, latencyMs: 1.25, detail: 'Handshake TCP OK' }]);
    await service.flush();assert.equal(service.status().pending,0,service.status().error);
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM fact_lecturas_suelo WHERE ts=$1',[new Date(ts)])).rows[0].n,16);
    const sur = 'tacna-sur';
    const recent = { ...input, farm: sur, valve: 1, sampledAt: ts + 100,
      soilTypes: agro.FARMS[sur].soilTypes, boot: boot + '-sur' };
    const legacy = { ...recent, sampledAt: ts - 100, soilTypes: undefined, boot: boot + '-old' };
    await service.record(sur, telemetry.accept({}, recent, 'packet-tracer', ts + 100, model.CONFIG).packet);
    await service.record(sur, telemetry.accept({}, legacy, 'packet-tracer', ts - 100, model.CONFIG).packet);
    await service.flush();
    // Simula una fila previa a la migración sin columna poblada.
    await pool.query('UPDATE fact_lecturas_suelo SET perfil_suelo=NULL WHERE ts=$1', [new Date(legacy.sampledAt)]);
    const history = await pool.query('SELECT tipo_suelo FROM bi_calibracion WHERE sensor_id=$1 AND ts IN ($2,$3) ORDER BY ts',
      [sur + '-S1-H1', new Date(legacy.sampledAt), new Date(recent.sampledAt)]);
    assert.deepEqual(history.rows.map(row => row.tipo_suelo), ['arenoso', 'franco_arcilloso']);
    const wireless = { ...recent, boot: boot + '-radio', sampledAt: ts - 1000, rf: {
      devEui: 'a840410000000002', fcnt: 9, gatewayId: '70b3d57ed006fc00', frequency: 915.2,
      sf: 10, rssi: -105, snr: 6, toaMs: 600, payloadBytes: 46, latencyMs: 1000
    }};
    await service.record(sur, telemetry.accept({}, wireless, 'lorawan', ts, model.CONFIG).packet);
    await service.flush();
    const report = await service.report('1', sur);
    assert.equal(report.farm, sur);
    assert.equal(report.radioFarms[0].rssi, -105);
    assert.ok(report.radioFarms[0].distance > 0);
    assert.equal(report.spreading[0].sf, 10);
    assert.equal(report.soil[0].valid, 48);
    assert.equal(report.traffic.reduce((sum,row) => sum + row.count,0),3);
    assert.deepEqual((await service.report('1','tacna-este')).radio, []);
    await assert.rejects(service.report('48', sur), RangeError);
    // Un reintento conserva la misma clave y el mismo tiempo de adquisición.
    await service.record(input.farm,centro);await service.flush();
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM fact_lecturas_suelo WHERE ts=$1',[new Date(ts)])).rows[0].n,16);
    for (const view of ['bi_operacion','bi_calibracion','bi_red','bi_tiempo_banda','bi_linea_base_red']) await pool.query('SELECT * FROM '+view+' LIMIT 1');
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM timescaledb_information.hypertables WHERE hypertable_name LIKE 'fact_%'")).rows[0].n,5);
    const baseHist = await service.baselineHistory(10);
    assert.equal(baseHist.connected, true);
    assert.ok(baseHist.totals.linea_base >= 1);
    assert.equal(baseHist.hypertables.length, 5);
    console.log('SQL OK: 16 lecturas, eventos, línea base de red, reintento sin duplicados, cinco vistas, cinco hypertables y analítica filtrada.');
  } finally {await service.close();}
}
run().catch(error=>{console.error(error.message);process.exitCode=1;});

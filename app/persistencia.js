'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const analytics = require('./analitica');

// Cola en disco: la caída de PostgreSQL no bloquea el controlador ni borra muestras.
function create({ root, connectionString = process.env.RG_DATABASE_URL, pool: injectedPool, interval = 5000 } = {}) {
  const directory = path.join(root, 'data', 'pendientes-sql');
  const status = { enabled: Boolean(connectionString || injectedPool), connected: false, pending: 0, saved: 0, error: null, lastSaved: null };
  let pool = injectedPool;
  let writing = Promise.resolve();
  let flushing = false;
  let stopped = false;
  async function record(farm, packet) {
    const data = JSON.stringify({ farm, packet });
    const id = createHash('sha256').update(farm + ':' + packet.boot + ':' + packet.seq).digest('hex');
    writing = writing.catch(() => {}).then(async () => {
      await fs.mkdir(directory, { recursive: true });
      await fs.writeFile(path.join(directory, id + '.tmp'), data);
      await fs.rename(path.join(directory, id + '.tmp'), path.join(directory, id + '.json'));
      status.pending = (await fs.readdir(directory)).filter(f => f.endsWith('.json')).length;
    });
    return writing;
  }
  async function save(client, item, ingestionId) {
    const { farm, packet: p } = item;
    const ts = new Date(p.sampledAt);
    await client.query('BEGIN');
    try {
      if (p.kind === 'baseline') {
        for (const probe of p.probes || []) {
          await client.query(`INSERT INTO fact_linea_base_red
            (ts,ingestion_id,servicio,zona_red,protocolo,puerto,ip_destino,alcanzable,latencia_ms,detalle)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT DO NOTHING`,
          [ts, ingestionId, probe.service, probe.zone, probe.proto, probe.port, probe.ip, Boolean(probe.ok), probe.latencyMs, probe.detail]);
        }
        await client.query('COMMIT');
        return;
      }
      if (p.kind === 'events') {
        for (const event of p.events) {
          const sector = event.title.match(/S[1-4]/)?.[0] || 'general';
          await client.query(`INSERT INTO fact_eventos_alertas
            (ts,ingestion_id,farm_id,sector_id,tipo,severidad,mensaje,recuperado_offline)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING`,
          [ts, ingestionId, farm, farm + '-' + sector, event.title,
            event.kind === 'alarm' ? 'critica' : event.kind === 'warning' ? 'advertencia' : 'info',
            event.detail + ' [minuto virtual ' + event.minute + ']', Boolean(event.pending)]);
        }
        await client.query('COMMIT');
        return;
      }
      for (const [index, sector] of (p.sectors || []).entries()) {
        for (const sensor of sector.sensors) {
          await client.query(`INSERT INTO fact_lecturas_suelo
            (ts,ingestion_id,sensor_id,raw_adc,humedad_sin_calibrar,humedad_calibrada,en_banda,estado_sensor,perfil_suelo)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING`,
          [ts, ingestionId, farm + '-' + sensor.id, sensor.raw, sensor.uncalibrated, sensor.moisture,
            sensor.valid ? sensor.moisture >= sector.lower && sensor.moisture <= sector.upper : null, sensor.valid ? 'ok' : 'averiado', sector.type]);
        }
      }
      // v2 conserva cuatro observaciones, nunca inventa las otras doce sondas.
      if (!p.sectors) for (const [i, moisture] of p.soil.entries()) {
        await client.query(`INSERT INTO fact_lecturas_suelo
          (ts,ingestion_id,sensor_id,humedad_calibrada,en_banda,estado_sensor)
          VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,
        [ts, ingestionId, farm + '-S' + (i + 1) + '-H1', moisture, moisture === null ? null : moisture >= 35 && moisture <= 45, 'legado-v2']);
      }
      await client.query(`INSERT INTO fact_operacion_hidraulica
        (ts,ingestion_id,farm_id,sector_activo,valvula,caudal_l_min,presion_bar,litros_intervalo,temp_aire,humedad_aire,fuente,version,perfil_suelo)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) ON CONFLICT DO NOTHING`,
      [ts, ingestionId, farm, p.valve ? farm + '-S' + p.valve : null, p.valve, p.flow, p.pressure, p.intervalLiters || 0,
        p.air.temperature, p.air.humidity, p.source, p.v || 2, p.sectors?.[p.valve - 1]?.type ?? null]);
      if (p.rf) {
        const r = p.rf;
        await client.query(`INSERT INTO fact_metricas_lorawan
          (ts,ingestion_id,farm_id,dev_eui,gateway_id,frecuencia_mhz,sf,rssi_dbm,snr_db,toa_ms,payload_bytes,fcnt,perdidos_estimados,latencia_ms)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) ON CONFLICT DO NOTHING`,
        [ts, ingestionId, farm, r.devEui, r.gatewayId, r.frequency, r.sf, r.rssi, r.snr, r.toaMs, r.payloadBytes, r.fcnt, r.missing || 0, r.latencyMs]);
      }
      for (const sector of p.sectors || []) if (sector.degraded) {
        await client.query(`INSERT INTO fact_eventos_alertas
          (ts,ingestion_id,farm_id,sector_id,tipo,severidad,mensaje,recuperado_offline)
          VALUES($1,$2,$3,$4,'sensor-degradado',$5,$6,false) ON CONFLICT DO NOTHING`,
        [ts, ingestionId, farm, farm + '-' + sector.id, sector.operational ? 'advertencia' : 'critica',
          'Sondas operativas: ' + sector.sensors.filter(s => s.valid).length + '/4; cobertura geométrica: ' + sector.coverage + '%']);
      }
      await client.query('COMMIT');
    } catch (error) { await client.query('ROLLBACK'); throw error; }
  }
  function getPool() {
    if (!pool) {
      const { Pool } = require('../integrations/node_modules/pg');
      pool = new Pool({ connectionString, connectionTimeoutMillis: 2000, max: 2 });
      pool.on('error', error => { status.connected = false; status.error = error.message; });
    }
    return pool;
  }
  async function report(hours, farm) {
    const filters = analytics.selection(hours, farm);
    return status.enabled && !stopped ? analytics.read(getPool(), filters) : null;
  }

  async function baselineHistory(limit = 21) {
    if (!status.enabled || stopped) {
      return { enabled: false, connected: false, summary: [], recent: [], totals: null, hypertables: [] };
    }
    const parsedLimit = Number(limit);
    const safeLimit = Math.min(50, Math.max(5, Number.isFinite(parsedLimit) ? Math.trunc(parsedLimit) : 21));
    const db = getPool();
    const client = await db.connect();
    try {
      const [summaryRes, recentRes, totalsRes] = await Promise.all([
        client.query(`
          SELECT servicio, zona_red, protocolo, puerto, ip_destino,
            COUNT(*)::int AS muestras,
            COUNT(*) FILTER (WHERE alcanzable)::int AS exitosas,
            ROUND(AVG(latencia_ms)::numeric, 2)::double precision AS avg_ms,
            ROUND(MIN(latencia_ms)::numeric, 2)::double precision AS min_ms,
            ROUND(MAX(latencia_ms)::numeric, 2)::double precision AS max_ms,
            MAX(ts) AS ultima_ts
          FROM bi_linea_base_red
          WHERE ts >= NOW() - interval '24 hours'
          GROUP BY servicio, zona_red, protocolo, puerto, ip_destino
          ORDER BY servicio ASC
        `),
        client.query(`
          SELECT ts, servicio, zona_red, protocolo, puerto, ip_destino, alcanzable, latencia_ms, detalle
          FROM bi_linea_base_red
          ORDER BY ts DESC, servicio ASC
          LIMIT $1
        `, [safeLimit]),
        client.query(`
          SELECT
            (SELECT COUNT(*)::int FROM fact_linea_base_red) AS linea_base,
            (SELECT COUNT(*)::int FROM fact_metricas_lorawan) AS lorawan,
            (SELECT COUNT(*)::int FROM fact_lecturas_suelo) AS suelo,
            (SELECT COUNT(*)::int FROM fact_operacion_hidraulica) AS hidraulica,
            (SELECT COUNT(*)::int FROM fact_eventos_alertas) AS eventos
        `)
      ]);
      let hypertables = [];
      try {
        const htRes = await client.query(`
          SELECT hypertable_name, num_chunks::int AS num_chunks
          FROM timescaledb_information.hypertables
          ORDER BY hypertable_name
        `);
        hypertables = htRes.rows;
      } catch {}
      status.connected = true;
      status.error = null;
      return {
        enabled: true,
        connected: true,
        at: Date.now(),
        summary: summaryRes.rows,
        recent: recentRes.rows,
        totals: totalsRes.rows[0] || null,
        hypertables
      };
    } catch (error) {
      status.connected = false;
      status.error = error.message;
      throw error;
    } finally {
      client.release();
    }
  }

  async function flush() {
    if (flushing || stopped) return;
    flushing = true;
    try {
      await writing;
      await fs.mkdir(directory, { recursive: true });
      const files = (await fs.readdir(directory)).filter(f => f.endsWith('.json'));
      status.pending = files.length;
      if (!status.enabled) return;
      const client = await getPool().connect();
      try {
        await client.query('SELECT 1');
        status.connected = true; status.error = null;
        for (const file of files.slice(0, 100)) {
          const item = JSON.parse(await fs.readFile(path.join(directory, file), 'utf8'));
          await save(client, item, file.slice(0, -5));
          await fs.unlink(path.join(directory, file));
          status.pending--; status.saved++; status.lastSaved = Date.now();
        }
      } finally { client.release(); }
    } catch (error) { status.connected = false; status.error = error.message; }
    finally { flushing = false; }
  }
  const timer = setInterval(flush, interval);
  timer.unref();
  const recordEvents = (farm, boot, events) => record(farm, { kind: 'events', boot, seq: events[0].id,
    sampledAt: Date.now(), events });
  const recordBaseline = (sampledAt, probes) => record('red-infra', { kind: 'baseline', boot: 'red', seq: sampledAt,
    sampledAt, probes });
  return { record, recordEvents, recordBaseline, flush, report, baselineHistory, status: () => ({ ...status }), close: async () => { stopped = true; clearInterval(timer); await writing; await pool?.end(); } };
}
module.exports = { create };

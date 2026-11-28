'use strict';

const { FARMS } = require('./agronomia');
const WINDOWS = Object.freeze({ '1': '2 minutes', '24': '15 minutes', '168': '2 hours' });

function selection(hours = '24', farm = 'all') {
  if (typeof hours !== 'string' || !Object.hasOwn(WINDOWS, hours)
      || typeof farm !== 'string' || (farm !== 'all' && !Object.hasOwn(FARMS, farm))) {
    throw new RangeError('Selecciona 1 h, 24 h o 7 días y una parcela registrada.');
  }
  return { hours: Number(hours), farm, bucket: WINDOWS[hours] };
}

// Cada serie usa solo filas del mismo intervalo. Los intervalos sin tramas se omiten.
async function read(pool, { hours, farm, bucket }, end = new Date()) {
  const start = new Date(end.getTime() - hours * 3600000);
  const { rows } = await pool.query({
    text: `
WITH traffic AS (
 SELECT time_bucket($4::interval,ts) AS bucket, fuente AS source, count(*)::int AS count
 FROM fact_operacion_hidraulica WHERE ts >= $1 AND ts <= $2 AND ($3::text IS NULL OR farm_id=$3)
 GROUP BY 1,2
), radio AS (
 SELECT farm_id AS farm, time_bucket($4::interval,ts) AS bucket, avg(rssi_dbm) AS rssi,
 avg(snr_db) AS snr, avg(latencia_ms) FILTER (WHERE latencia_ms>=0) AS latency
 FROM fact_metricas_lorawan WHERE ts >= $1 AND ts <= $2 AND ($3::text IS NULL OR farm_id=$3)
 GROUP BY 1,2
), rf_farms AS (
 SELECT farm_id AS farm, count(*)::int AS received, sum(coalesce(perdidos_estimados,0)) AS missing,
 avg(rssi_dbm) AS rssi, avg(snr_db) AS snr, avg(distancia_gw_m) AS distance
 FROM bi_red WHERE ts >= $1 AND ts <= $2 AND ($3::text IS NULL OR farm_id=$3) GROUP BY 1
), spreading AS (
 SELECT sf, count(*)::int AS count, avg(toa_ms) AS airtime
 FROM fact_metricas_lorawan WHERE ts >= $1 AND ts <= $2 AND ($3::text IS NULL OR farm_id=$3)
 AND sf IS NOT NULL GROUP BY sf
), irrigation AS (
 SELECT farm_id AS farm, sum(litros_intervalo) AS liters
 FROM fact_operacion_hidraulica WHERE ts >= $1 AND ts <= $2 AND ($3::text IS NULL OR farm_id=$3) GROUP BY 1
), soil AS (
 SELECT t.farm_id AS farm, count(*) FILTER (WHERE estado_sensor='ok')::int AS valid,
 count(*) FILTER (WHERE estado_sensor='averiado')::int AS failed,
 avg(humedad_calibrada) FILTER (WHERE humedad_sin_calibrar IS NOT NULL) AS calibrated,
 avg(humedad_sin_calibrar) FILTER (WHERE humedad_calibrada IS NOT NULL) AS uncalibrated,
 100.0*count(*) FILTER (WHERE en_banda)/nullif(count(en_banda),0) AS band
 FROM fact_lecturas_suelo f JOIN dim_sensores s USING(sensor_id) JOIN dim_sectores t USING(sector_id)
 WHERE f.ts >= $1 AND f.ts <= $2 AND ($3::text IS NULL OR t.farm_id=$3) GROUP BY 1
)
SELECT coalesce((SELECT json_agg(traffic ORDER BY bucket,source) FROM traffic),'[]') AS traffic,
 coalesce((SELECT json_agg(radio ORDER BY bucket,farm) FROM radio),'[]') AS radio,
 coalesce((SELECT json_agg(rf_farms ORDER BY farm) FROM rf_farms),'[]') AS "radioFarms",
 coalesce((SELECT json_agg(spreading ORDER BY sf) FROM spreading),'[]') AS spreading,
 coalesce((SELECT json_agg(irrigation ORDER BY farm) FROM irrigation),'[]') AS irrigation,
 coalesce((SELECT json_agg(soil ORDER BY farm) FROM soil),'[]') AS soil`,
    values: [start, end, farm === 'all' ? null : farm, bucket],
    query_timeout: 6000
  });
  return { from: start, to: end, hours, farm, stepMs: Number.parseInt(bucket, 10) * (bucket.endsWith("hours") ? 3600000 : 60000), ...rows[0] };
}

module.exports = { selection, read };

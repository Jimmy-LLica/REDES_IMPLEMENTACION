CREATE EXTENSION IF NOT EXISTS timescaledb;
CREATE TABLE IF NOT EXISTS dim_parcelas (
 farm_id text PRIMARY KEY, nombre text NOT NULL, lat double precision, lon double precision,
 distancia_gw_m double precision, fuente text NOT NULL);
CREATE TABLE IF NOT EXISTS dim_sectores (
 sector_id text PRIMARY KEY, farm_id text NOT NULL REFERENCES dim_parcelas,
 tipo_suelo text NOT NULL, cc_pct real, pmp_pct real, umbral_min real, umbral_max real,
 area_m2 real NOT NULL DEFAULT 100, curva_a double precision, curva_b double precision, curva_c double precision);
CREATE TABLE IF NOT EXISTS dim_sensores (
 sensor_id text PRIMARY KEY, sector_id text NOT NULL REFERENCES dim_sectores,
 pos_x real, pos_y real, radio_cobertura_m real, adc_seco int, adc_humedo int);
CREATE TABLE IF NOT EXISTS fact_lecturas_suelo (
 ts timestamptz NOT NULL, ingestion_id text NOT NULL, sensor_id text NOT NULL REFERENCES dim_sensores,
 raw_adc int, humedad_sin_calibrar real, humedad_calibrada real, en_banda boolean, estado_sensor text,
 PRIMARY KEY(ts,ingestion_id,sensor_id));
CREATE TABLE IF NOT EXISTS fact_operacion_hidraulica (
 ts timestamptz NOT NULL, ingestion_id text NOT NULL, farm_id text NOT NULL REFERENCES dim_parcelas,
 sector_activo text, valvula int, caudal_l_min real, presion_bar real, litros_intervalo double precision,
 temp_aire real, humedad_aire real, fuente text, version int, PRIMARY KEY(ts,ingestion_id));
CREATE TABLE IF NOT EXISTS fact_metricas_lorawan (
 ts timestamptz NOT NULL, ingestion_id text NOT NULL, farm_id text NOT NULL REFERENCES dim_parcelas,
 dev_eui text, gateway_id text, frecuencia_mhz real, sf int, rssi_dbm real, snr_db real,
 toa_ms real, payload_bytes int, fcnt bigint, perdidos_estimados int, latencia_ms real,
 PRIMARY KEY(ts,ingestion_id));
CREATE TABLE IF NOT EXISTS fact_eventos_alertas (
 ts timestamptz NOT NULL, ingestion_id text NOT NULL, farm_id text NOT NULL REFERENCES dim_parcelas,
 sector_id text NOT NULL, tipo text, severidad text, mensaje text, recuperado_offline boolean,
 PRIMARY KEY(ts,ingestion_id,sector_id,tipo));
SELECT create_hypertable('fact_lecturas_suelo','ts',if_not_exists=>TRUE);
SELECT create_hypertable('fact_operacion_hidraulica','ts',if_not_exists=>TRUE);
SELECT create_hypertable('fact_metricas_lorawan','ts',if_not_exists=>TRUE);
SELECT create_hypertable('fact_eventos_alertas','ts',if_not_exists=>TRUE);
CREATE OR REPLACE VIEW bi_calibracion AS
 SELECT f.*,s.sector_id,s.pos_x,s.pos_y,s.radio_cobertura_m,t.farm_id,t.tipo_suelo,t.cc_pct,t.pmp_pct,
 t.umbral_min,t.umbral_max,p.nombre,
 f.humedad_sin_calibrar-f.humedad_calibrada AS diferencia_calibracion,h.temp_aire
 FROM fact_lecturas_suelo f JOIN dim_sensores s USING(sensor_id)
 JOIN dim_sectores t USING(sector_id) JOIN dim_parcelas p USING(farm_id)
 JOIN fact_operacion_hidraulica h ON h.ts=f.ts AND h.ingestion_id=f.ingestion_id;
CREATE OR REPLACE VIEW bi_operacion AS
 SELECT f.*,p.nombre,400.0 AS area_parcela_m2,
 (f.ts AT TIME ZONE 'America/Lima')::date AS fecha_lima,
 f.litros_intervalo/400.0 AS litros_m2_intervalo,s.tipo_suelo
 FROM fact_operacion_hidraulica f JOIN dim_parcelas p USING(farm_id)
 LEFT JOIN dim_sectores s ON s.sector_id=f.sector_activo;
CREATE OR REPLACE VIEW bi_red AS
 SELECT f.*,p.nombre,p.distancia_gw_m,p.lat,p.lon
 FROM fact_metricas_lorawan f JOIN dim_parcelas p USING(farm_id);
-- Tiempo observado válido: nunca rellenar un corte como si el sensor siguiera en banda.
CREATE OR REPLACE VIEW bi_tiempo_banda AS
 WITH muestras AS (
 SELECT f.*,LEAD(ts) OVER (PARTITION BY sensor_id ORDER BY ts) AS siguiente
 FROM fact_lecturas_suelo f)
 SELECT m.*,s.sector_id,t.farm_id,t.tipo_suelo,
 CASE WHEN m.siguiente>m.ts AND m.siguiente-m.ts < CASE WHEN h.fuente='lorawan' THEN interval '90 seconds'
 WHEN h.fuente='wokwi' THEN interval '4.2 seconds' ELSE interval '8.5 seconds' END
 AND m.humedad_calibrada IS NOT NULL THEN EXTRACT(epoch FROM m.siguiente-m.ts) ELSE 0 END AS segundos_validos
 FROM muestras m JOIN dim_sensores s USING(sensor_id) JOIN dim_sectores t USING(sector_id)
 JOIN fact_operacion_hidraulica h ON h.ts=m.ts AND h.ingestion_id=m.ingestion_id;

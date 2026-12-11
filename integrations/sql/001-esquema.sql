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
CREATE TABLE IF NOT EXISTS fact_linea_base_red (
 ts timestamptz NOT NULL, ingestion_id text NOT NULL, servicio text NOT NULL,
 zona_red text, protocolo text, puerto int, ip_destino text,
 alcanzable boolean NOT NULL, latencia_ms real, detalle text,
 PRIMARY KEY(ts,ingestion_id,servicio));
SELECT create_hypertable('fact_lecturas_suelo','ts',if_not_exists=>TRUE);
SELECT create_hypertable('fact_operacion_hidraulica','ts',if_not_exists=>TRUE);
SELECT create_hypertable('fact_metricas_lorawan','ts',if_not_exists=>TRUE);
SELECT create_hypertable('fact_eventos_alertas','ts',if_not_exists=>TRUE);
SELECT create_hypertable('fact_linea_base_red','ts',if_not_exists=>TRUE);
-- Centro conserva el orden original. Sus cuatro filas también sirven de catálogo de perfiles.
-- En el histórico sin perfil explícito se usa el sector homólogo de ese orden original.
ALTER TABLE fact_lecturas_suelo ADD COLUMN IF NOT EXISTS perfil_suelo text;
ALTER TABLE fact_operacion_hidraulica ADD COLUMN IF NOT EXISTS perfil_suelo text;

CREATE OR REPLACE VIEW bi_calibracion AS
 SELECT f.ts,f.ingestion_id,f.sensor_id,f.raw_adc,f.humedad_sin_calibrar,f.humedad_calibrada,f.en_banda,f.estado_sensor,
 s.sector_id,s.pos_x,s.pos_y,s.radio_cobertura_m,t.farm_id,b.tipo_suelo,b.cc_pct,b.pmp_pct,b.umbral_min,b.umbral_max,p.nombre,
 f.humedad_sin_calibrar-f.humedad_calibrada AS diferencia_calibracion,h.temp_aire
 FROM fact_lecturas_suelo f JOIN dim_sensores s USING(sensor_id)
 JOIN dim_sectores t USING(sector_id) JOIN dim_parcelas p USING(farm_id)
 LEFT JOIN dim_sectores b ON b.farm_id='tacna-centro' AND
 ((f.perfil_suelo IS NOT NULL AND b.tipo_suelo=f.perfil_suelo) OR
  (f.perfil_suelo IS NULL AND b.sector_id='tacna-centro-' || right(s.sector_id,2)))
 JOIN fact_operacion_hidraulica h ON h.ts=f.ts AND h.ingestion_id=f.ingestion_id;

CREATE OR REPLACE VIEW bi_operacion AS
 SELECT f.ts,f.ingestion_id,f.farm_id,f.sector_activo,f.valvula,f.caudal_l_min,f.presion_bar,f.litros_intervalo,
 f.temp_aire,f.humedad_aire,f.fuente,f.version,p.nombre,400.0 AS area_parcela_m2,
 (f.ts AT TIME ZONE 'America/Lima')::date AS fecha_lima,
 f.litros_intervalo/400.0 AS litros_m2_intervalo,
 COALESCE(f.perfil_suelo,b.tipo_suelo) AS tipo_suelo
 FROM fact_operacion_hidraulica f JOIN dim_parcelas p USING(farm_id)
 LEFT JOIN dim_sectores b ON b.sector_id='tacna-centro-' || right(f.sector_activo,2);
CREATE OR REPLACE VIEW bi_red AS
 SELECT f.*,p.nombre,p.distancia_gw_m,p.lat,p.lon
 FROM fact_metricas_lorawan f JOIN dim_parcelas p USING(farm_id);
CREATE OR REPLACE VIEW bi_linea_base_red AS
 SELECT ts,ingestion_id,servicio,zona_red,protocolo,puerto,ip_destino,alcanzable,latencia_ms,detalle,
 (ts AT TIME ZONE 'America/Lima')::date AS fecha_lima
 FROM fact_linea_base_red;
-- Tiempo observado válido: no se rellena un intervalo durante un corte ni entre perfiles diferentes.
CREATE OR REPLACE VIEW bi_tiempo_banda AS
 WITH muestras AS (
 SELECT ts,ingestion_id,sensor_id,raw_adc,humedad_sin_calibrar,humedad_calibrada,en_banda,estado_sensor,
 LEAD(ts) OVER (PARTITION BY sensor_id ORDER BY ts) AS siguiente,sector_id,farm_id,tipo_suelo,
 LEAD(tipo_suelo) OVER (PARTITION BY sensor_id ORDER BY ts) AS siguiente_perfil
 FROM bi_calibracion)
 SELECT m.ts,m.ingestion_id,m.sensor_id,m.raw_adc,m.humedad_sin_calibrar,m.humedad_calibrada,m.en_banda,m.estado_sensor,
 m.siguiente,m.sector_id,m.farm_id,m.tipo_suelo,
 CASE WHEN m.siguiente>m.ts AND m.siguiente-m.ts < CASE WHEN h.fuente='lorawan' THEN interval '90 seconds'
 WHEN h.fuente='wokwi' THEN interval '4.2 seconds' ELSE interval '8.5 seconds' END
 AND m.humedad_calibrada IS NOT NULL AND m.tipo_suelo IS NOT DISTINCT FROM m.siguiente_perfil
 THEN EXTRACT(epoch FROM m.siguiente-m.ts) ELSE 0 END AS segundos_validos
 FROM muestras m JOIN fact_operacion_hidraulica h ON h.ts=m.ts AND h.ingestion_id=m.ingestion_id;

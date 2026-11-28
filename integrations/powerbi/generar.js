'use strict';
const fs = require('node:fs');
const path = require('node:path');
const root = __dirname;
const write = (file, data) => { const target = path.join(root, file); fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, JSON.stringify(data, null, 2) + '\n'); };
const schema = (kind, version) => 'https://developer.microsoft.com/json-schemas/fabric/item/report/definition/' + kind + '/' + version + '/schema.json';
const definitions = {
  Parcelas: { view: 'dim_parcelas', columns: { farm_id: 'string', nombre: 'string', lat: 'double', lon: 'double', distancia_gw_m: 'double', fuente: 'string' }, measures: {} },
  Operacion: { view: 'bi_operacion', columns: { ts: 'dateTime', farm_id: 'string', nombre: 'string', sector_activo: 'string', tipo_suelo: 'string', valvula: 'int64', caudal_l_min: 'double', presion_bar: 'double', litros_intervalo: 'double', temp_aire: 'double', humedad_aire: 'double', fecha_lima: 'dateTime', fuente: 'string' }, measures: {
    'Litros': 'SUM(Operacion[litros_intervalo])',
    'Litros por m2 dia observado': 'DIVIDE([Litros],400 * DISTINCTCOUNT(Operacion[farm_id]) * DISTINCTCOUNT(Operacion[fecha_lima]))',
    'Litros por m2 suelo dia observado': 'DIVIDE([Litros],100 * DISTINCTCOUNT(Operacion[farm_id]) * DISTINCTCOUNT(Operacion[fecha_lima]))',
    'Caudal promedio': 'AVERAGE(Operacion[caudal_l_min])', 'Temperatura promedio': 'AVERAGE(Operacion[temp_aire])'
  } },
  Calibracion: { view: 'bi_calibracion', columns: { ts: 'dateTime', farm_id: 'string', nombre: 'string', sector_id: 'string', sensor_id: 'string', tipo_suelo: 'string', raw_adc: 'int64', humedad_sin_calibrar: 'double', humedad_calibrada: 'double', diferencia_calibracion: 'double', temp_aire: 'double', estado_sensor: 'string', cc_pct: 'double', pmp_pct: 'double', umbral_min: 'double', umbral_max: 'double' }, measures: {
    'Calibrada VWC': 'AVERAGE(Calibracion[humedad_calibrada])',
    'Sin calibrar indice': 'AVERAGE(Calibracion[humedad_sin_calibrar])',
    'Diferencia de escala': 'AVERAGE(Calibracion[diferencia_calibracion])',
    'Muestras averiadas': 'CALCULATE(COUNTROWS(Calibracion),Calibracion[estado_sensor]="averiado")',
    'Cobertura muestral operativa': 'DIVIDE(CALCULATE(COUNTROWS(Calibracion),Calibracion[estado_sensor]="ok"),CALCULATE(COUNTROWS(Calibracion),Calibracion[estado_sensor] IN {"ok","averiado"}))'
  } },
  Red: { view: 'bi_red', columns: { ts: 'dateTime', farm_id: 'string', nombre: 'string', dev_eui: 'string', gateway_id: 'string', distancia_gw_m: 'double', frecuencia_mhz: 'double', sf: 'int64', rssi_dbm: 'double', snr_db: 'double', toa_ms: 'double', fcnt: 'int64', perdidos_estimados: 'int64', latencia_ms: 'double' }, measures: {
    'RSSI simulado': 'AVERAGE(Red[rssi_dbm])', 'SNR simulado': 'AVERAGE(Red[snr_db])',
    'ToA calculado ms': 'AVERAGE(Red[toa_ms])', 'Uplinks': 'COUNTROWS(Red)',
    'Entrega estimada FCnt': 'DIVIDE(COUNTROWS(Red),COUNTROWS(Red)+SUM(Red[perdidos_estimados]))',
    'Latencia promedio ms': 'AVERAGE(Red[latencia_ms])'
  } },
  Banda: { view: 'bi_tiempo_banda', columns: { ts: 'dateTime', farm_id: 'string', sector_id: 'string', sensor_id: 'string', tipo_suelo: 'string', en_banda: 'boolean', segundos_validos: 'double' }, measures: {
    'Tiempo observado en banda': 'DIVIDE(CALCULATE(SUM(Banda[segundos_validos]),Banda[en_banda]=TRUE()),SUM(Banda[segundos_validos]))'
  } }
};
write('RiegoGuard.pbip', { $schema: 'https://developer.microsoft.com/json-schemas/fabric/pbip/pbipProperties/1.0.0/schema.json', version: '1.0', artifacts: [{ report: { path: 'RiegoGuard.Report' } }], settings: { enableAutoRecovery: true } });
write('RiegoGuard.SemanticModel/definition.pbism', { $schema: 'https://developer.microsoft.com/json-schemas/fabric/item/semanticModel/definitionProperties/1.0.0/schema.json', version: '1.0', settings: {} });
write('RiegoGuard.SemanticModel/model.bim', { name: 'RiegoGuard', compatibilityLevel: 1600, model: {
  culture: 'es-PE', defaultPowerBIDataSourceVersion: 'powerBI_V3',
  tables: Object.entries(definitions).map(([name, d]) => ({ name,
    columns: Object.entries(d.columns).map(([column, dataType]) => ({ name: column, dataType, sourceColumn: column,
      summarizeBy: ['string', 'dateTime', 'boolean'].includes(dataType) ? 'none' : 'sum' })),
    measures: Object.entries(d.measures).map(([measure, expression]) => ({ name: measure, expression,
      formatString: measure.includes('Entrega') || measure.includes('Tiempo observado') || measure.includes('Cobertura') ? '0.0%' : '#,0.00' })),
    partitions: [{ name, mode: 'import', source: { type: 'm', expression: [
      'let', '  Origen = PostgreSQL.Database("localhost:5433", "riegoguard", [CreateNavigationProperties=false]),',
      '  Datos = Origen{[Schema="public",Item="' + d.view + '"]}[Data]', 'in', '  Datos'
    ] } }]
  })),
  relationships: ['Operacion','Calibracion','Red','Banda'].map(table => ({ name: table + '-Parcela',
    fromTable: table, fromColumn: 'farm_id', toTable: 'Parcelas', toColumn: 'farm_id', crossFilteringBehavior: 'oneDirection' }))
} });
write('RiegoGuard.Report/definition.pbir', { $schema: 'https://developer.microsoft.com/json-schemas/fabric/item/report/definitionProperties/2.0.0/schema.json', version: '4.0', datasetReference: { byPath: { path: '../RiegoGuard.SemanticModel' } } });
write('RiegoGuard.Report/definition/version.json', { $schema: schema('versionMetadata', '1.0.0'), version: '2.0.0' });
write('RiegoGuard.Report/definition/report.json', { $schema: schema('report', '3.0.0'), themeCollection: { baseTheme: { name: 'CY24SU10',
  reportVersionAtImport: { visual: '2.1.0', page: '2.0.0', report: '3.0.0' }, type: 'SharedResources' } } });
const column = (table, property) => ({ field: { Column: { Expression: { SourceRef: { Entity: table } }, Property: property } }, queryRef: table + '.' + property, nativeQueryRef: property });
const measure = (table, property) => ({ field: { Measure: { Expression: { SourceRef: { Entity: table } }, Property: property } }, queryRef: table + '.' + property, nativeQueryRef: property });
const pages = [
  { name: 'operacion', title: '01 · Operación agronómica', visuals: [
    ['card', { Values: [measure('Operacion', 'Litros por m2 dia observado')] }],
    ['clusteredColumnChart', { Category: [column('Parcelas', 'nombre')], Y: [measure('Operacion', 'Litros')] }],
    ['clusteredBarChart', { Category: [column('Banda', 'tipo_suelo')], Y: [measure('Banda', 'Tiempo observado en banda')] }],
    ['tableEx', { Values: [column('Parcelas', 'nombre'), column('Operacion', 'tipo_suelo'), measure('Operacion', 'Litros'), measure('Operacion', 'Litros por m2 suelo dia observado'), measure('Operacion', 'Caudal promedio')] }]
  ] },
  { name: 'calibracion', title: '02 · Calibración y sensores', visuals: [
    ['card', { Values: [measure('Calibracion', 'Muestras averiadas')] }],
    ['clusteredColumnChart', { Category: [column('Calibracion', 'tipo_suelo')], Y: [measure('Calibracion', 'Calibrada VWC'), measure('Calibracion', 'Sin calibrar indice')] }],
    ['tableEx', { Values: [column('Parcelas', 'nombre'), column('Calibracion', 'sensor_id'), column('Calibracion', 'temp_aire'), column('Calibracion', 'estado_sensor'), measure('Calibracion', 'Diferencia de escala')] }],
    ['clusteredBarChart', { Category: [column('Calibracion', 'tipo_suelo')], Y: [measure('Calibracion', 'Cobertura muestral operativa')] }]
  ] },
  { name: 'red', title: '03 · Desempeño LoRaWAN simulado', visuals: [
    ['card', { Values: [measure('Red', 'Entrega estimada FCnt')] }],
    ['clusteredColumnChart', { Category: [column('Parcelas', 'nombre')], Y: [measure('Red', 'RSSI simulado')] }],
    ['clusteredColumnChart', { Category: [column('Red', 'sf')], Y: [measure('Red', 'Uplinks')] }],
    ['tableEx', { Values: [column('Red', 'nombre'), column('Red', 'distancia_gw_m'), measure('Red', 'SNR simulado'), measure('Red', 'ToA calculado ms'), measure('Red', 'Latencia promedio ms')] }]
  ] }
];
write('RiegoGuard.Report/definition/pages/pages.json', { $schema: schema('pagesMetadata', '1.0.0'), pageOrder: ['red', ...pages.filter(p => p.name !== 'red').map(p => p.name)], activePageName: 'red' });
for (const p of pages) {
  const directory = 'RiegoGuard.Report/definition/pages/' + p.name;
  write(directory + '/page.json', { $schema: schema('page', '2.0.0'), name: p.name, displayName: p.title, displayOption: 'FitToPage', width: 1280, height: 720 });
  p.visuals.forEach(([visualType, roles], i) => {
    const name = p.name + '-visual-' + i;
    write(directory + '/visuals/' + name + '/visual.json', { $schema: schema('visualContainer', '2.1.0'), name,
      position: { x: 24 + i % 2 * 628, y: 24 + Math.floor(i / 2) * 342, width: 604, height: 318, z: i, tabOrder: i },
      visual: { visualType, query: { queryState: Object.fromEntries(Object.entries(roles).map(([role, projections]) => [role, { projections }])) } }
    });
  });
}
console.log('Proyecto Power BI generado con tres páginas y doce visuales. Abre RiegoGuard.pbip.');

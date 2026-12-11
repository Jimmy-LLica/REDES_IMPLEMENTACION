'use strict';

const envPath = require('node:path').join(__dirname, 'integrations', '.env');
if (require('node:fs').existsSync(envPath)) {
  process.loadEnvFile(envPath);
  process.env.RG_DATABASE_URL ||= 'postgres://riegoguard:' + process.env.RG_DB_PASSWORD + '@127.0.0.1:5432/riegoguard';
}
process.env.RG_MQTT_HOST ||= '127.0.0.1';
process.env.RG_MQTT_PORT ||= '1883';
if (!process.env.RG_MQTT_URL) {
  const user = process.env.RG_MQTT_NR_USER;
  const pass = process.env.RG_MQTT_NR_PASSWORD;
  const auth = user && pass ? encodeURIComponent(user) + ':' + encodeURIComponent(pass) + '@' : '';
  process.env.RG_MQTT_URL = 'mqtt://' + auth + process.env.RG_MQTT_HOST + ':' + process.env.RG_MQTT_PORT;
}

const root = process.env.RG_DATA_DIR || __dirname;
const powerBi = require('./app/powerbi').create({ root, fallback: process.env.RG_POWERBI_EMBED_URL });
const persistencia = require('./app/persistencia').create({ root });
const redSonda = require('./app/red-sonda').create({
  persistence: persistencia,
  dnsServer: process.env.RG_DNS_SERVER || null,
  mqttHost: process.env.RG_MQTT_HOST,
  mqttPort: Number(process.env.RG_MQTT_PORT || 1883),
  mqttUser: process.env.RG_MQTT_NR_USER || null,
  mqttPass: process.env.RG_MQTT_NR_PASSWORD || null,
  publicHost: process.env.RG_PUBLIC_HOST || null,
  portalHost: process.env.RG_DNS_SERVER ? '10.40.0.2' : null
});

module.exports = {
  uiHost: '0.0.0.0',
  uiPort: Number(process.env.PORT) || 1880,
  flowFile: 'flows.json',
  flowFilePretty: true,
  functionGlobalContext: {
    powerBi,
    release: process.env.RG_RELEASE || null,
    persistencia,
    redSonda
  },
  contextStorage: {
    default: { module: 'memory' },
    historico: { module: 'localfilesystem', config: { flushInterval: 15 } }
  },
  editorTheme: { projects: { enabled: false } }
};

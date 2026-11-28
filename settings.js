'use strict';

const envPath = require('node:path').join(__dirname, 'integrations', '.env');
if (require('node:fs').existsSync(envPath)) {
  process.loadEnvFile(envPath);
  process.env.RG_DATABASE_URL ||= 'postgres://riegoguard:' + process.env.RG_DB_PASSWORD + '@127.0.0.1:5432/riegoguard';
}
process.env.RG_MQTT_HOST ||= '127.0.0.1';
process.env.RG_MQTT_PORT ||= '1883';

module.exports = {
  uiHost: '0.0.0.0',
  uiPort: Number(process.env.PORT) || 1880,
  flowFile: 'flows.json',
  flowFilePretty: true,
  functionGlobalContext: {
    persistencia: require('./app/persistencia').create({ root: process.env.RG_DATA_DIR || __dirname })
  },
  contextStorage: {
    default: { module: 'memory' },
    historico: { module: 'localfilesystem', config: { flushInterval: 15 } }
  },
  editorTheme: { projects: { enabled: false } }
};

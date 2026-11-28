'use strict';

const envPath = require('node:path').join(__dirname, 'integrations', '.env');
if (require('node:fs').existsSync(envPath)) {
  process.loadEnvFile(envPath);
  process.env.RG_DATABASE_URL ||= 'postgres://riegoguard:' + process.env.RG_DB_PASSWORD + '@127.0.0.1:5432/riegoguard';
}
process.env.RG_MQTT_HOST ||= '127.0.0.1';
process.env.RG_MQTT_PORT ||= '1883';

function powerBiEmbedUrl(value) {
  try {
    const url = new URL(value);
    if (url.origin !== 'https://app.powerbi.com' || url.pathname !== '/reportEmbed' ||
        url.username || url.password || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(url.searchParams.get('reportId') || '')) return null;
    url.searchParams.set('autoAuth', 'true');
    return url.href;
  } catch {
    return null;
  }
}

module.exports = {
  uiHost: '0.0.0.0',
  uiPort: Number(process.env.PORT) || 1880,
  flowFile: 'flows.json',
  flowFilePretty: true,
  functionGlobalContext: {
    powerBiEmbedUrl: powerBiEmbedUrl(process.env.RG_POWERBI_EMBED_URL),
    persistencia: require('./app/persistencia').create({ root: process.env.RG_DATA_DIR || __dirname })
  },
  contextStorage: {
    default: { module: 'memory' },
    historico: { module: 'localfilesystem', config: { flushInterval: 15 } }
  },
  editorTheme: { projects: { enabled: false } }
};

'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const guid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
function validate(value) {
  if (typeof value !== 'string' || value.length > 3000) return null;
  try {
    const url = new URL(value);
    const reportId = url.searchParams.get('reportId');
    if (url.origin !== 'https://app.powerbi.com' || url.pathname !== '/reportEmbed' ||
        url.username || url.password || !guid.test(reportId || '')) return null;
    const embed = new URL('https://app.powerbi.com/reportEmbed');
    embed.searchParams.set('reportId', reportId);
    embed.searchParams.set('autoAuth', 'true');
    for (const key of ['ctid', 'groupId']) {
      const id = url.searchParams.get(key);
      if (id && guid.test(id)) embed.searchParams.set(key, id);
    }
    const page = url.searchParams.get('pageName');
    if (page && /^[a-zA-Z0-9_-]{1,100}$/.test(page)) embed.searchParams.set('pageName', page);
    return embed.href;
  } catch {
    return null;
  }
}

function create({ root, fallback }) {
  const file = path.join(root, 'powerbi.json');
  async function read() {
    try {
      return validate(JSON.parse(await fs.readFile(file, 'utf8')).embedUrl) || validate(fallback);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      return validate(fallback);
    }
  }
  async function link(value) {
    const embedUrl = validate(value);
    if (!embedUrl) throw new RangeError('Pega el enlace seguro de Power BI Service que contiene reportEmbed y reportId.');
    await fs.mkdir(root, { recursive: true });
    const temp = file + '.' + randomUUID() + '.tmp';
    try {
      await fs.writeFile(temp, JSON.stringify({ embedUrl }), { mode: 0o600 });
      await fs.rename(temp, file);
    } finally {
      await fs.rm(temp, { force: true });
    }
    return embedUrl;
  }
  return { read, link };
}

module.exports = { create, validate };

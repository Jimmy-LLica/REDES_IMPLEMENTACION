'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const agro = require('../app/agronomia');
const lora = require('../app/lorawan');
const gatewayId = '70b3d57ed006fc00';

function devices() {
  const keysFile = process.env.RG_CHIRPSTACK_KEYS_FILE || path.join(__dirname, 'claves-nodos.local.json');
  const keys = fs.existsSync(keysFile) ? JSON.parse(fs.readFileSync(keysFile)) : {};
  const result = Object.entries(lora.DEVICES).map(([devEui, farm], i) => {
    keys[devEui] ||= crypto.randomBytes(16).toString('hex');
    const p = agro.FARMS[farm];
    const raw = p.soilTypes.flatMap(t => Array(4).fill(agro.rawFor(agro.PROFILES[t].lower - 1, t)));
    const packet = { valve: 0, sampledAt: 0, soilLayout: 'parcela', raw, air: { temperature: 24, humidity: 55 }, flow: 0, pressure: 0 };
    return { farm, devEui, key: keys[devEui], lwn: { id: i, info: {
      name: p.name, devEUI: devEui, devAddr: '00000000', nwkSKey: '0'.repeat(32), appSKey: '0'.repeat(32), appKey: keys[devEui],
      configuration: { region: 5, sendInterval: 30 + i * 3, ackTimeout: 3, range: 30000,
        supportedOtaa: true, supportedADR: true, supportedFragment: false,
        supportedClassB: false, supportedClassC: false, dataRate: [5, 3, 0][i], rx1DROffset: 0, nbRetransmission: 1 },
      status: { active: true, mtype: 'UnConfirmedDataUp', base64: true,
        payload: Buffer.from(lora.encode(packet)).toString('base64'), infoUplink: { fport: 10, fcnt: 0 }, fcntDown: 0 },
      rxs: [{ delay: 1000, durationOpen: 1000 },
        { channel: { freqDownlink: 923300000 }, delay: 2000, durationOpen: 1000, dataRate: 8 }],
      location: { latitude: p.lat, longitude: p.lon, altitude: 550 }
    } } };
  });
  fs.writeFileSync(keysFile, JSON.stringify(keys, null, 2));
  return result;
}

async function provision({ token = process.env.RG_CHIRPSTACK_TOKEN, request = fetch } = {}) {
  if (!token) throw new Error('Crea una API key de administrador en ChirpStack y define RG_CHIRPSTACK_TOKEN. Consulta GUIA.md.');
  const call = async (base, route, body, method = body ? 'POST' : 'GET') => {
    const response = await request(base + route, { method,
      headers: { 'Content-Type': 'application/json',
        ...(base === chirpstackBase ? { 'Grpc-Metadata-Authorization': 'Bearer ' + token } : {}) },
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw new Error(route + ' HTTP ' + response.status + ' ' + (await response.text()).slice(0, 180));
    return response.json();
  };
  const chirpstackBase = process.env.RG_CHIRPSTACK_API || 'http://127.0.0.1:8090/api';
  const lwnBase = process.env.RG_LWN_API || 'http://127.0.0.1:8000/api';
  const api = (route, body, method) => call(chirpstackBase, route, body, method);
  const lwn = (route, body) => call(lwnBase, route, body);
  if (await lwn('/status')) await lwn('/stop');
  const ensure = async (route, name, key, value) => {
    const existing = await api(route + '?limit=100' + (value.tenantId ? '&tenantId=' + encodeURIComponent(value.tenantId) : ''));
    const found = (existing.result || []).find(p => p.name === name);
    return found?.id || (await api(route, { [key]: value })).id;
  };
  const tenantId = await ensure('/tenants', 'RiegoGuard', 'tenant', { name: 'RiegoGuard', canHaveGateways: true, maxDeviceCount: 10, maxGatewayCount: 2 });
  const script = fs.readFileSync(path.join(__dirname, 'decoder-chirpstack.js'), 'utf8');
  const deviceProfile = {
    tenantId, name: 'RiegoGuard AU915', region: 'AU915', regionConfigId: 'au915_0', macVersion: 'LORAWAN_1_0_3',
    regParamsRevision: 'A', supportsOtaa: true, supportsClassB: false, supportsClassC: false,
    adrAlgorithmId: 'default', uplinkInterval: 30, payloadCodecRuntime: 'JS', payloadCodecScript: script
  };
  const deviceProfileId = await ensure('/device-profiles', deviceProfile.name, 'deviceProfile', deviceProfile);
  const profileRoute = '/device-profiles/' + deviceProfileId;
  const currentProfile = (await api(profileRoute)).deviceProfile;
  if (currentProfile.payloadCodecScript !== script) {
    await api(profileRoute, { deviceProfile: { ...currentProfile, payloadCodecScript: script } }, 'PUT');
  }
  const applicationId = await ensure('/applications', 'RiegoGuard Tacna', 'application', { tenantId, name: 'RiegoGuard Tacna' });
  const gateways = await api('/gateways?limit=100&tenantId=' + tenantId);
  if (!(gateways.result || []).some(g => g.gatewayId === gatewayId)) {
    await api('/gateways', { gateway: { tenantId, gatewayId, name: 'Gateway Tacna Centro', statsInterval: 30,
      location: { latitude: -18.0146, longitude: -70.2536, altitude: 550 } } });
  }
  await lwn('/bridge/save', { ip: 'gateway-bridge', port: '1700' });
  const currentGws = await lwn('/gateways');
  if (!Object.values(currentGws || {}).some(g => g.info?.macAddress === gatewayId)) {
    const r = await lwn('/add-gateway', { id: 0, info: { active: true, typeGateway: false, name: 'Gateway Tacna Centro',
      macAddress: gatewayId, keepAlive: 10, ip: 'gateway-bridge', port: '1700',
      location: { latitude: -18.0146, longitude: -70.2536, altitude: 550 } } });
    if (r.code !== 0 && r.status !== '<nil>') throw new Error('LWN gateway: ' + JSON.stringify(r));
  }
  const currentDevices = await lwn('/devices');
  for (const item of devices()) {
    const existing = await api('/devices?limit=100&applicationId=' + applicationId);
    if (!(existing.result || []).some(d => d.devEui === item.devEui)) {
      await api('/devices', { device: { applicationId, deviceProfileId, devEui: item.devEui, name: item.farm, skipFcntCheck: false } });
      await api('/devices/' + item.devEui + '/keys', { deviceKeys: { devEui: item.devEui, nwkKey: item.key } });
    }
    const current = Object.values(currentDevices || {}).find(d => d.info?.devEUI === item.devEui);
    if (!current) {
      const r = await lwn('/add-device', item.lwn);
      if (r.code !== 0 && r.status !== '<nil>') throw new Error('LWN device: ' + JSON.stringify(r));
    } else if (!current.info.rxs || current.info.rxs.length !== 2) {
      const r = await lwn('/up-device', { ...current, info: { ...current.info, rxs: item.lwn.info.rxs } });
      if (r.code !== 0 && r.status !== '<nil>') throw new Error('LWN ventanas RX: ' + JSON.stringify(r));
    }
  }
  await lwn('/start');
  console.log('Gateway y tres nodos OTAA registrados. Espera uplinks de 30/33/36 segundos. Aplicación: ' + applicationId);
}
if (require.main === module) provision().catch(e => { console.error(e.message); process.exitCode = 1; });
module.exports = { devices, provision };

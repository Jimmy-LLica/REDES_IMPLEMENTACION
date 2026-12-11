'use strict';

const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const tls = require('node:tls');
const dns = require('node:dns');
const crypto = require('node:crypto');

const DNS_HOSTS = {
  portal: { fqdn: 'portal.riegoguard.tacna.local', zone: 'Zona DMZ', ipv4: '10.40.0.2', ipv6: 'fd40:7ac4:0:1::2', srv: '_https._tcp' },
  lwn: { fqdn: 'lwn.riegoguard.tacna.local', zone: 'Zona Campo LPWAN', ipv4: '10.40.0.18', ipv6: 'fd40:7ac4:0:2::18' },
  gw: { fqdn: 'gw.riegoguard.tacna.local', zone: 'Zona Campo LPWAN', ipv4: '10.40.0.19', ipv6: 'fd40:7ac4:0:2::19', srv: '_lorawan._udp' },
  chirpstack: { fqdn: 'chirpstack.riegoguard.tacna.local', zone: 'Zona Core', ipv4: '10.40.0.34', ipv6: 'fd40:7ac4:0:3::34' },
  mqtt: { fqdn: 'mqtt.riegoguard.tacna.local', zone: 'Zona Core', ipv4: '10.40.0.35', ipv6: 'fd40:7ac4:0:3::35', srv: '_mqtt._tcp' },
  nodered: { fqdn: 'nodered.riegoguard.tacna.local', zone: 'Zona Core', ipv4: '10.40.0.36', ipv6: 'fd40:7ac4:0:3::36' },
  restapi: { fqdn: 'restapi.riegoguard.tacna.local', zone: 'Zona Core', ipv4: '10.40.0.37', ipv6: 'fd40:7ac4:0:3::37' },
  dns: { fqdn: 'dns.riegoguard.tacna.local', zone: 'Zona Core', ipv4: '10.40.0.38', ipv6: 'fd40:7ac4:0:3::38' },
  db: { fqdn: 'db.riegoguard.tacna.local', zone: 'Zona Datos', ipv4: '10.40.0.50', ipv6: 'fd40:7ac4:0:4::50', srv: '_postgresql._tcp' },
  redis: { fqdn: 'redis.riegoguard.tacna.local', zone: 'Zona Datos', ipv4: '10.40.0.51', ipv6: 'fd40:7ac4:0:4::51' }
};

const DNS_SERVICES = ['_https._tcp', '_mqtt._tcp', '_postgresql._tcp', '_lorawan._udp'];

const VLSM_SUBNETS = [
  {
    id: 'net_dmz',
    name: 'Zona DMZ / Borde Web',
    network: '10.40.0.0/28',
    netAddress: '10.40.0.0',
    mask: '255.255.255.240',
    prefixLen: 28,
    gateway: '10.40.0.1',
    firstHost: '10.40.0.2',
    lastHost: '10.40.0.14',
    broadcast: '10.40.0.15',
    usableHosts: 14,
    ipv6Prefix: 'fd40:7ac4:0:1::/64',
    internal: false,
    attachedToNodeRed: true
  },
  {
    id: 'net_campo',
    name: 'Zona Campo LPWAN',
    network: '10.40.0.16/28',
    netAddress: '10.40.0.16',
    mask: '255.255.255.240',
    prefixLen: 28,
    gateway: '10.40.0.17',
    firstHost: '10.40.0.18',
    lastHost: '10.40.0.30',
    broadcast: '10.40.0.31',
    usableHosts: 14,
    ipv6Prefix: 'fd40:7ac4:0:2::/64',
    internal: true,
    attachedToNodeRed: false
  },
  {
    id: 'net_core',
    name: 'Zona Core / Mensajería',
    network: '10.40.0.32/28',
    netAddress: '10.40.0.32',
    mask: '255.255.255.240',
    prefixLen: 28,
    gateway: '10.40.0.33',
    firstHost: '10.40.0.34',
    lastHost: '10.40.0.46',
    broadcast: '10.40.0.47',
    usableHosts: 14,
    ipv6Prefix: 'fd40:7ac4:0:3::/64',
    internal: true,
    attachedToNodeRed: true
  },
  {
    id: 'net_datos',
    name: 'Zona Datos / Persistencia',
    network: '10.40.0.48/28',
    netAddress: '10.40.0.48',
    mask: '255.255.255.240',
    prefixLen: 28,
    gateway: '10.40.0.49',
    firstHost: '10.40.0.50',
    lastHost: '10.40.0.62',
    broadcast: '10.40.0.63',
    usableHosts: 14,
    ipv6Prefix: 'fd40:7ac4:0:4::/64',
    internal: true,
    attachedToNodeRed: true
  }
];

const MQTT_REASON_CODES = {
  0x00: 'Success',
  0x01: 'Granted QoS 1',
  0x80: 'Unspecified error',
  0x86: 'Bad User Name or Password',
  0x87: 'Not authorized'
};

function parseProcArp(text) {
  if (!text) return [];
  const lines = text.trim().split(/\r?\n/).slice(1);
  return lines.map(line => line.trim().split(/\s+/)).filter(p => p.length >= 6).map(p => ({
    ip: p[0],
    hwType: p[1],
    flags: p[2],
    mac: p[3],
    device: p[5]
  }));
}

function hexLeToIpv4(hex) {
  if (!/^[0-9a-fA-F]{8}$/.test(hex)) return '0.0.0.0';
  const b = [];
  for (let i = 6; i >= 0; i -= 2) b.push(parseInt(hex.slice(i, i + 2), 16));
  return b.join('.');
}

function parseProcRoute(text) {
  if (!text) return [];
  const lines = text.trim().split(/\r?\n/).slice(1);
  return lines.map(line => line.trim().split(/\s+/)).filter(p => p.length >= 8).map(p => ({
    iface: p[0],
    destination: hexLeToIpv4(p[1]),
    gateway: hexLeToIpv4(p[2]),
    flags: p[3],
    metric: Number(p[6]) || 0,
    mask: hexLeToIpv4(p[7])
  }));
}

const TCP_STATES = {
  '01': 'ESTABLISHED', '02': 'SYN_SENT', '03': 'SYN_RECV', '06': 'TIME_WAIT', '0A': 'LISTEN'
};

function parseProcSockets(text, proto = 'tcp') {
  if (!text) return { proto, listenPorts: [], establishedCount: 0, total: 0 };
  const lines = text.trim().split(/\r?\n/).slice(1);
  const listenPorts = new Set();
  let establishedCount = 0;
  let total = 0;
  const isTcp = proto.startsWith('tcp');
  for (const line of lines) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 4) continue;
    total++;
    const portHex = parts[1].split(':')[1];
    const port = parseInt(portHex, 16);
    const st = parts[3].toUpperCase();
    if (isTcp) {
      if (st === '0A' && Number.isFinite(port)) listenPorts.add(port);
      if (st === '01') establishedCount++;
    } else if (st === '07' && Number.isFinite(port)) {
      listenPorts.add(port);
    }
  }
  return { proto, listenPorts: [...listenPorts].sort((a, b) => a - b), establishedCount, total };
}

function readSafe(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch { return ''; }
}

function readInterfaces() {
  const nics = os.networkInterfaces();
  const list = [];
  for (const [name, addrs] of Object.entries(nics)) {
    const ext = (addrs || []).filter(a => !a.internal);
    if (!ext.length) continue;
    const mac = ext.find(a => a.mac && a.mac !== '00:00:00:00:00:00')?.mac || '—';
    list.push({
      name,
      mac,
      ipv4: ext.filter(a => a.family === 'IPv4').map(a => a.cidr || a.address),
      ipv6Ula: ext.filter(a => a.family === 'IPv6' && /^f[cd]/i.test(a.address)).map(a => a.cidr || a.address),
      ipv6Lla: ext.filter(a => a.family === 'IPv6' && /^fe80:/i.test(a.address)).map(a => a.address)
    });
  }
  return list;
}

function compressIpv6Hextets(groups) {
  let bestStart = -1;
  let bestLen = 0;
  let curStart = -1;
  let curLen = 0;
  for (let i = 0; i < groups.length; i++) {
    if (groups[i] === 0) {
      if (curStart === -1) curStart = i;
      curLen++;
      if (curLen > bestLen) {
        bestStart = curStart;
        bestLen = curLen;
      }
    } else {
      curStart = -1;
      curLen = 0;
    }
  }
  const hex = groups.map(g => g.toString(16));
  if (bestLen < 2) return hex.join(':');
  const left = hex.slice(0, bestStart).join(':');
  const right = hex.slice(bestStart + bestLen).join(':');
  return (left ? left : '') + '::' + (right ? right : '');
}

function normalizeIpv6(addr) {
  if (!addr || typeof addr !== 'string') return '';
  const clean = addr.split('%')[0].split('/')[0].trim().toLowerCase();
  const halves = clean.split('::');
  if (halves.length > 2) return clean;
  const parseSide = side => side ? side.split(':').filter(Boolean).map(h => parseInt(h, 16)) : [];
  if (halves.length === 2) {
    const left = parseSide(halves[0]);
    const right = parseSide(halves[1]);
    const missing = 8 - (left.length + right.length);
    if (missing < 0 || [...left, ...right].some(n => !Number.isFinite(n))) return clean;
    return compressIpv6Hextets([...left, ...Array(missing).fill(0), ...right]);
  }
  const groups = parseSide(clean);
  if (groups.length !== 8 || groups.some(n => !Number.isFinite(n))) return clean;
  return compressIpv6Hextets(groups);
}

function computeEui64(mac) {
  if (!mac || typeof mac !== 'string') return null;
  const octets = mac.trim().split(/[:-]/).map(p => parseInt(p, 16));
  if (octets.length !== 6 || octets.some(o => !Number.isFinite(o) || o < 0 || o > 255)) return null;
  const firstByteBefore = octets[0].toString(16).padStart(2, '0');
  const flipped = octets[0] ^ 0x02;
  const firstByteAfter = flipped.toString(16).padStart(2, '0');
  const iidBytes = [flipped, octets[1], octets[2], 0xff, 0xfe, octets[3], octets[4], octets[5]];
  const iidGroups = [];
  for (let i = 0; i < 8; i += 2) {
    iidGroups.push(((iidBytes[i] << 8) | iidBytes[i + 1]));
  }
  const eui64InterfaceId = iidGroups.map(g => g.toString(16).padStart(4, '0')).join(':');
  const fullLlaGroups = [0xfe80, 0, 0, 0, ...iidGroups];
  const canonicalLla = compressIpv6Hextets(fullLlaGroups);
  return {
    mac: octets.map(o => o.toString(16).padStart(2, '0')).join(':'),
    firstByteBefore,
    firstByteAfter,
    eui64InterfaceId,
    lla: canonicalLla,
    canonicalLla
  };
}

function toHexSpaced(buf) {
  return Buffer.from(buf).toString('hex').toUpperCase().replace(/(.{2})(?=.)/g, '$1 ');
}

function encodeMqttVarInt(n) {
  const bytes = [];
  let x = n;
  do {
    let encoded = x % 128;
    x = Math.floor(x / 128);
    if (x > 0) encoded |= 0x80;
    bytes.push(encoded);
  } while (x > 0);
  return Buffer.from(bytes);
}

function decodeMqttVarInt(buf, offset = 0) {
  let multiplier = 1;
  let value = 0;
  let bytesRead = 0;
  let encoded = 0;
  do {
    if (offset + bytesRead >= buf.length) return null;
    encoded = buf[offset + bytesRead];
    value += (encoded & 127) * multiplier;
    if (bytesRead >= 3 && (encoded & 128) !== 0) throw new Error('MQTT Variable Byte Integer malformado');
    multiplier *= 128;
    bytesRead++;
  } while ((encoded & 128) !== 0);
  return { value, bytesRead };
}

function encodeMqttString(str) {
  const body = Buffer.from(String(str), 'utf8');
  const len = Buffer.alloc(2);
  len.writeUInt16BE(body.length, 0);
  return Buffer.concat([len, body]);
}

function buildMqtt5Connect({ clientId, username = null, password = null } = {}) {
  let flags = 0x02; // Clean Start
  const payloadParts = [encodeMqttString(clientId || 'rg-audit')];
  if (username != null) {
    flags |= 0x80;
    payloadParts.push(encodeMqttString(username));
  }
  if (password != null) {
    flags |= 0x40;
    payloadParts.push(encodeMqttString(password));
  }
  const variableHeader = Buffer.concat([
    encodeMqttString('MQTT'),
    Buffer.from([0x05, flags, 0x00, 0x1e, 0x00]) // MQTT v5.0, flags, KeepAlive=30s, PropertiesLen=0
  ]);
  const body = Buffer.concat([variableHeader, ...payloadParts]);
  return Buffer.concat([Buffer.from([0x10]), encodeMqttVarInt(body.length), body]);
}

function buildMqtt5Publish({ topic, payload, packetId = 1 }) {
  const idBuf = Buffer.alloc(2);
  idBuf.writeUInt16BE(packetId, 0);
  const body = Buffer.concat([
    encodeMqttString(topic),
    idBuf,
    Buffer.from([0x00]), // PropertiesLen=0
    Buffer.from(String(payload ?? ''), 'utf8')
  ]);
  return Buffer.concat([Buffer.from([0x32]), encodeMqttVarInt(body.length), body]);
}

function buildMqtt5Subscribe({ topic, packetId = 2, qos = 1 }) {
  const idBuf = Buffer.alloc(2);
  idBuf.writeUInt16BE(packetId, 0);
  const body = Buffer.concat([
    idBuf,
    Buffer.from([0x00]), // PropertiesLen=0
    encodeMqttString(topic),
    Buffer.from([qos & 0x03])
  ]);
  return Buffer.concat([Buffer.from([0x82]), encodeMqttVarInt(body.length), body]);
}

function parseMqtt5Packet(buf) {
  if (!buf || buf.length < 2) return null;
  const decoded = decodeMqttVarInt(buf, 1);
  if (!decoded) return null;
  const totalLength = 1 + decoded.bytesRead + decoded.value;
  if (buf.length < totalLength) return null;
  return {
    packetType: buf[0] >> 4,
    flags: buf[0] & 0x0f,
    body: buf.subarray(1 + decoded.bytesRead, totalLength),
    raw: buf.subarray(0, totalLength),
    totalLength
  };
}

function describeMqttReasonCode(code) {
  if (code == null || !Number.isFinite(code)) return 'Desconocido';
  return MQTT_REASON_CODES[code] || `Código 0x${code.toString(16).padStart(2, '0').toUpperCase()}`;
}

function formatHexCode(code) {
  if (code == null || !Number.isFinite(code)) return '—';
  return `0x${code.toString(16).padStart(2, '0').toUpperCase()} (${code})`;
}

function randomClientId(suffix) {
  return `rg-audit-${suffix}-${crypto.randomBytes(3).toString('hex')}`;
}

function runMqttExchange(host, port, fn, timeoutMs = 2500) {
  return new Promise((resolve, reject) => {
    const start = performance.now();
    let buffer = Buffer.alloc(0);
    let waiter = null;
    let settled = false;
    const sock = net.createConnection({ host, port });

    const cleanup = () => {
      sock.removeAllListeners();
      sock.destroy();
    };

    const fail = err => {
      if (settled) return;
      settled = true;
      if (waiter) {
        const w = waiter;
        waiter = null;
        w.reject(err);
      }
      cleanup();
      reject(err);
    };

    const readPacket = expectedType => new Promise((res, rej) => {
      const check = () => {
        try {
          while (true) {
            const parsed = parseMqtt5Packet(buffer);
            if (!parsed) return false;
            buffer = buffer.subarray(parsed.totalLength);
            if (expectedType != null && parsed.packetType !== expectedType) {
              // Ignorar PUBLISH entrantes en suscripciones activas mientras esperamos SUBACK/PUBACK.
              if (parsed.packetType === 3) continue;
              waiter = null;
              rej(new Error(`Paquete MQTT inesperado: tipo ${parsed.packetType}, esperado ${expectedType}`));
              return true;
            }
            waiter = null;
            res(parsed);
            return true;
          }
        } catch (err) {
          waiter = null;
          rej(err);
          return true;
        }
      };
      if (check()) return;
      waiter = { resolve: check, reject: rej };
    });

    sock.setTimeout(timeoutMs);
    sock.once('timeout', () => fail(new Error(`Timeout MQTT ${timeoutMs} ms`)));
    sock.once('error', err => fail(new Error(err.code || err.message)));
    sock.on('data', chunk => {
      buffer = Buffer.concat([buffer, chunk]);
      if (waiter) waiter.resolve();
    });
    sock.once('connect', async () => {
      try {
        const result = await fn({
          send: pkt => sock.write(pkt),
          readPacket,
          elapsedMs: () => Number((performance.now() - start).toFixed(2)),
          disconnect: () => sock.end(Buffer.from([0xe0, 0x00]))
        });
        if (!settled) {
          settled = true;
          cleanup();
          resolve(result);
        }
      } catch (err) {
        fail(err);
      }
    });
  });
}

async function auditMqttAaa({
  host = process.env.RG_MQTT_HOST || '127.0.0.1',
  port = Number(process.env.RG_MQTT_PORT || 1883),
  username = process.env.RG_MQTT_NR_USER || null,
  password = process.env.RG_MQTT_NR_PASSWORD || null,
  timeoutMs = 2500
} = {}) {
  const steps = [];

  // 1. Conexión anónima sin credenciales
  try {
    const connectPkt = buildMqtt5Connect({ clientId: randomClientId('anon') });
    const res = await runMqttExchange(host, port, async io => {
      io.send(connectPkt);
      const connack = await io.readPacket(2);
      const reasonCode = connack.body.length >= 2 ? connack.body[1] : null;
      return { rxHex: toHexSpaced(connack.raw), reasonCode, latencyMs: io.elapsedMs() };
    }, timeoutMs);
    const rejected = res.reasonCode !== null && res.reasonCode !== 0x00;
    steps.push({
      id: 'anon-connect',
      title: '1. Conexión anónima sin credenciales',
      rule: 'mosquitto.conf · allow_anonymous false',
      expected: 'Rechazo en CONNACK (RC 0x86 / 0x87)',
      outcome: rejected ? 'BLOQUEADO · Correcto' : 'PERMITIDO · Fallo de seguridad',
      passed: rejected,
      reasonCode: res.reasonCode,
      reasonHex: formatHexCode(res.reasonCode),
      reasonText: describeMqttReasonCode(res.reasonCode),
      latencyMs: res.latencyMs,
      detail: rejected
        ? `El broker rechazó el CONNECT anónimo con ${formatHexCode(res.reasonCode)} (${describeMqttReasonCode(res.reasonCode)}).`
        : 'El broker aceptó un cliente sin credenciales.',
      txHex: toHexSpaced(connectPkt),
      rxHex: res.rxHex
    });
  } catch (err) {
    steps.push({
      id: 'anon-connect',
      title: '1. Conexión anónima sin credenciales',
      rule: 'mosquitto.conf · allow_anonymous false',
      expected: 'Rechazo en CONNACK (RC 0x86 / 0x87)',
      outcome: 'Error de conexión',
      passed: false,
      reasonCode: null,
      reasonHex: '—',
      reasonText: err.message,
      latencyMs: null,
      detail: err.message,
      txHex: '—',
      rxHex: '—'
    });
  }

  // 2. Autenticación con contraseña incorrecta (nunca expone secretos reales)
  try {
    const testUser = username || 'nodered';
    const badConnectPkt = buildMqtt5Connect({
      clientId: randomClientId('badpw'),
      username: testUser,
      password: 'clave-invalida-si882'
    });
    const res = await runMqttExchange(host, port, async io => {
      io.send(badConnectPkt);
      const connack = await io.readPacket(2);
      const reasonCode = connack.body.length >= 2 ? connack.body[1] : null;
      return { rxHex: toHexSpaced(connack.raw), reasonCode, latencyMs: io.elapsedMs() };
    }, timeoutMs);
    const rejected = res.reasonCode !== null && res.reasonCode !== 0x00;
    steps.push({
      id: 'bad-password',
      title: '2. Autenticación con credencial inválida',
      rule: 'mosquitto.conf · password_file PBKDF2-SHA512 ($7$)',
      expected: 'Rechazo en CONNACK (RC 0x86 / 0x87)',
      outcome: rejected ? 'BLOQUEADO · Correcto' : 'PERMITIDO · Fallo de seguridad',
      passed: rejected,
      reasonCode: res.reasonCode,
      reasonHex: formatHexCode(res.reasonCode),
      reasonText: describeMqttReasonCode(res.reasonCode),
      latencyMs: res.latencyMs,
      detail: rejected
        ? `Mosquitto validó el hash PBKDF2-SHA512 del usuario «${testUser}» y rechazó la clave errónea con ${formatHexCode(res.reasonCode)}.`
        : 'Mosquitto aceptó una contraseña inválida.',
      txHex: `CONNECT MQTT v5 · user=${testUser} · pass=[redactado · prueba negativa] (${badConnectPkt.length} B)`,
      rxHex: res.rxHex
    });
  } catch (err) {
    steps.push({
      id: 'bad-password',
      title: '2. Autenticación con credencial inválida',
      rule: 'mosquitto.conf · password_file PBKDF2-SHA512 ($7$)',
      expected: 'Rechazo en CONNACK (RC 0x86 / 0x87)',
      outcome: 'Error de conexión',
      passed: false,
      reasonCode: null,
      reasonHex: '—',
      reasonText: err.message,
      latencyMs: null,
      detail: err.message,
      txHex: '—',
      rxHex: '—'
    });
  }

  const configured = Boolean(username && password);

  // 3. Control de escritura ACL (nodered tiene solo read en mosquitto.acl)
  if (configured) {
    try {
      const pubPkt = buildMqtt5Publish({
        topic: 'application/audit-si882/device/test/event/up',
        payload: 'prueba-acl-solo-lectura',
        packetId: 1
      });
      const res = await runMqttExchange(host, port, async io => {
        io.send(buildMqtt5Connect({ clientId: randomClientId('aclpub'), username, password }));
        const connack = await io.readPacket(2);
        const connRc = connack.body.length >= 2 ? connack.body[1] : null;
        if (connRc !== 0x00) {
          throw new Error(`Fallo de login como ${username}: ${formatHexCode(connRc)}`);
        }
        const tPub = performance.now();
        io.send(pubPkt);
        const puback = await io.readPacket(4);
        const reasonCode = puback.body.length >= 3 ? puback.body[2] : 0x00;
        const pubLatency = Number((performance.now() - tPub).toFixed(2));
        io.disconnect();
        return {
          connRc,
          rxHex: toHexSpaced(puback.raw),
          reasonCode,
          latencyMs: pubLatency
        };
      }, timeoutMs);
      const denied = res.reasonCode === 0x87;
      steps.push({
        id: 'acl-write-denied',
        title: '3. Publicación bloqueada por ACL (mínimo privilegio)',
        rule: `mosquitto.acl · user ${username} solo topic read application/+/device/+/event/up`,
        expected: 'CONNACK 0x00 seguido de PUBACK 0x87 (Not authorized)',
        outcome: denied ? 'BLOQUEADO POR ACL · Correcto' : 'PERMITIDO · Fallo de ACL',
        passed: denied,
        reasonCode: res.reasonCode,
        reasonHex: formatHexCode(res.reasonCode),
        reasonText: describeMqttReasonCode(res.reasonCode),
        latencyMs: res.latencyMs,
        detail: denied
          ? `Sesión autenticada (CONNACK 0x00), pero al publicar QoS 1 sobre application/audit-si882/... Mosquitto devolvió PUBACK ${formatHexCode(res.reasonCode)}.`
          : `La publicación devolvió ${formatHexCode(res.reasonCode)} en lugar de 0x87.`,
        txHex: toHexSpaced(pubPkt),
        rxHex: res.rxHex
      });
    } catch (err) {
      steps.push({
        id: 'acl-write-denied',
        title: '3. Publicación bloqueada por ACL (mínimo privilegio)',
        rule: `mosquitto.acl · user ${username} solo topic read application/+/device/+/event/up`,
        expected: 'CONNACK 0x00 seguido de PUBACK 0x87 (Not authorized)',
        outcome: 'Error de prueba',
        passed: false,
        reasonCode: null,
        reasonHex: '—',
        reasonText: err.message,
        latencyMs: null,
        detail: err.message,
        txHex: '—',
        rxHex: '—'
      });
    }

    // 4. Aislamiento por rol: gateway bloqueado (PUBACK 0x87) y telemetría autorizada (SUBACK 0x01)
    try {
      const pubGwDenyPkt = buildMqtt5Publish({
        topic: 'au915_0/gateway/70b3d57ed006fc00/event/up',
        payload: 'prueba-acl-gateway',
        packetId: 11
      });
      const subOkPkt = buildMqtt5Subscribe({ topic: 'application/+/device/+/event/up', packetId: 10, qos: 1 });
      const res = await runMqttExchange(host, port, async io => {
        io.send(buildMqtt5Connect({ clientId: randomClientId('aclsub'), username, password }));
        const connack = await io.readPacket(2);
        const connRc = connack.body.length >= 2 ? connack.body[1] : null;
        if (connRc !== 0x00) {
          throw new Error(`Fallo de login como ${username}: ${formatHexCode(connRc)}`);
        }
        const tOp = performance.now();
        io.send(pubGwDenyPkt);
        const pubackDeny = await io.readPacket(4);
        io.send(subOkPkt);
        const subackOk = await io.readPacket(9);
        const opLatency = Number((performance.now() - tOp).toFixed(2));
        io.disconnect();
        const extractSubRc = body => {
          if (!body || body.length < 4) return null;
          const props = decodeMqttVarInt(body, 2);
          if (!props) return null;
          const idx = 2 + props.bytesRead + props.value;
          return idx < body.length ? body[idx] : null;
        };
        return {
          deniedCode: pubackDeny.body.length >= 3 ? pubackDeny.body[2] : 0x00,
          allowedCode: extractSubRc(subackOk.body),
          rxDenyHex: toHexSpaced(pubackDeny.raw),
          rxOkHex: toHexSpaced(subackOk.raw),
          latencyMs: opLatency
        };
      }, timeoutMs);
      const passed = res.deniedCode === 0x87 && res.allowedCode === 0x01;
      steps.push({
        id: 'acl-gateway-scope',
        title: '4. Aislamiento por rol: gateway bloqueado y telemetría autorizada',
        rule: 'mosquitto.acl · application/+ (read) vs au915_0/gateway/# reservado a gw-bridge/chirpstack',
        expected: 'PUBACK #11 = 0x87 (Not authorized) · SUBACK #10 = 0x01 (Granted QoS 1)',
        outcome: passed ? 'AISLAMIENTO POR TÓPICO · Correcto' : 'ALCANCE INESPERADO',
        passed,
        reasonCode: res.deniedCode,
        reasonHex: `Deny:${formatHexCode(res.deniedCode)} · OK:${formatHexCode(res.allowedCode)}`,
        reasonText: `${describeMqttReasonCode(res.deniedCode)} / ${describeMqttReasonCode(res.allowedCode)}`,
        latencyMs: res.latencyMs,
        detail: passed
          ? `Escritura en zona de gateway LoRaWAN (au915_0/gateway/...) bloqueada con ${formatHexCode(res.deniedCode)}; suscripción en telemetría (application/+/device/+/event/up) concedida con ${formatHexCode(res.allowedCode)}.`
          : `Códigos obtenidos: gateway=${formatHexCode(res.deniedCode)}, suscripción=${formatHexCode(res.allowedCode)}.`,
        txHex: `PUB#11 (gw): ${toHexSpaced(pubGwDenyPkt)}\nSUB#10 (app): ${toHexSpaced(subOkPkt)}`,
        rxHex: `PUBACK#11: ${res.rxDenyHex}\nSUBACK#10: ${res.rxOkHex}`
      });
    } catch (err) {
      steps.push({
        id: 'acl-gateway-scope',
        title: '4. Aislamiento por rol: gateway bloqueado y telemetría autorizada',
        rule: 'mosquitto.acl · application/+ (read) vs au915_0/gateway/#',
        expected: 'PUBACK #11 = 0x87 · SUBACK #10 = 0x01',
        outcome: 'Error de prueba',
        passed: false,
        reasonCode: null,
        reasonHex: '—',
        reasonText: err.message,
        latencyMs: null,
        detail: err.message,
        txHex: '—',
        rxHex: '—'
      });
    }
  } else {
    const skippedDetail = 'Credenciales RG_MQTT_NR_USER / RG_MQTT_NR_PASSWORD no configuradas en esta instancia local.';
    steps.push({
      id: 'acl-write-denied',
      title: '3. Publicación bloqueada por ACL (mínimo privilegio)',
      rule: 'mosquitto.acl · user nodered solo topic read',
      expected: 'PUBACK 0x87 (Not authorized)',
      outcome: 'No configurado localmente',
      passed: false,
      reasonCode: null,
      reasonHex: '—',
      reasonText: skippedDetail,
      latencyMs: null,
      detail: skippedDetail,
      txHex: '—',
      rxHex: '—'
    });
    steps.push({
      id: 'acl-subscribe-scope',
      title: '4. Alcance de suscripción ACL por prefijo de tópico',
      rule: 'mosquitto.acl · aislamiento de tópicos por rol',
      expected: 'SUBACK #10 = 0x01 · SUBACK #11 = 0x87',
      outcome: 'No configurado localmente',
      passed: false,
      reasonCode: null,
      reasonHex: '—',
      reasonText: skippedDetail,
      latencyMs: null,
      detail: skippedDetail,
      txHex: '—',
      rxHex: '—'
    });
  }

  const passedCount = steps.filter(s => s.passed).length;
  return {
    at: Date.now(),
    host,
    port,
    protocol: 'MQTT v5.0 (TCP)',
    configured,
    passedCount,
    totalSteps: steps.length,
    allPassed: passedCount === steps.length,
    steps
  };
}

function tcpProbe(host, port, timeoutMs = 1500) {
  return new Promise(resolve => {
    const start = performance.now();
    let settled = false;
    const sock = net.createConnection({ host, port });
    const done = (ok, error = null, snapshot = null) => {
      if (settled) return;
      settled = true;
      const latencyMs = Number((performance.now() - start).toFixed(2));
      const info = {
        ok,
        latencyMs,
        localAddress: snapshot?.localAddress ?? sock.localAddress ?? null,
        localPort: snapshot?.localPort ?? sock.localPort ?? null,
        remoteAddress: snapshot?.remoteAddress ?? sock.remoteAddress ?? host,
        remotePort: port,
        remoteFamily: snapshot?.remoteFamily ?? sock.remoteFamily ?? null,
        error
      };
      sock.destroy();
      resolve(info);
    };
    sock.setTimeout(timeoutMs);
    sock.once('connect', () => done(true, null, {
      localAddress: sock.localAddress || null,
      localPort: sock.localPort || null,
      remoteAddress: sock.remoteAddress || host,
      remoteFamily: sock.remoteFamily || null
    }));
    sock.once('timeout', () => done(false, 'Timeout TCP ' + timeoutMs + ' ms'));
    sock.once('error', err => done(false, err.code || err.message));
  });
}

async function multiTcpProbe(host, port, { count = 3, timeoutMs = 1500 } = {}) {
  const samples = [];
  let lastGood = null;
  let lastError = null;
  for (let i = 0; i < count; i++) {
    const r = await tcpProbe(host, port, timeoutMs);
    if (r.ok) {
      samples.push(r.latencyMs);
      lastGood = r;
    } else {
      lastError = r.error;
    }
  }
  const ok = samples.length === count;
  const minMs = samples.length ? Number(Math.min(...samples).toFixed(2)) : null;
  const maxMs = samples.length ? Number(Math.max(...samples).toFixed(2)) : null;
  const avgMs = samples.length ? Number((samples.reduce((a, b) => a + b, 0) / samples.length).toFixed(2)) : null;
  let jitterMs = null;
  if (samples.length > 1) {
    let diffSum = 0;
    for (let i = 1; i < samples.length; i++) diffSum += Math.abs(samples[i] - samples[i - 1]);
    jitterMs = Number((diffSum / (samples.length - 1)).toFixed(2));
  } else if (samples.length === 1) {
    jitterMs = 0;
  }
  return {
    host,
    port,
    ok,
    successCount: samples.length,
    attempts: count,
    samplesMs: samples,
    minMs,
    avgMs,
    maxMs,
    jitterMs,
    localAddress: lastGood?.localAddress || null,
    localPort: lastGood?.localPort || null,
    remoteAddress: lastGood?.remoteAddress || host,
    remoteFamily: lastGood?.remoteFamily || null,
    error: ok ? null : (lastError || 'Fallo en handshake TCP')
  };
}

function tlsHttpAudit(portalHost, publicHost = null, timeoutMs = 2500) {
  if (!portalHost) {
    return Promise.resolve({
      configured: false,
      ok: false,
      authProtected: false,
      host: null,
      port: 443,
      detail: 'Portal Caddy no activo en esta instancia.'
    });
  }
  return new Promise(resolve => {
    const start = performance.now();
    let settled = false;
    const isDnsName = Boolean(publicHost && net.isIP(publicHost) === 0);
    const sock = tls.connect({
      host: portalHost,
      port: 443,
      rejectUnauthorized: false,
      ...(isDnsName ? { servername: publicHost } : {})
    });
    let rawResp = '';
    const finish = payload => {
      if (settled) return;
      settled = true;
      sock.removeAllListeners();
      sock.destroy();
      resolve(payload);
    };

    sock.setTimeout(timeoutMs);
    sock.once('timeout', () => finish({
      configured: true,
      ok: false,
      authProtected: false,
      host: portalHost,
      port: 443,
      latencyMs: Number((performance.now() - start).toFixed(2)),
      detail: `Timeout TLS/HTTPS ${timeoutMs} ms`
    }));
    sock.once('error', err => finish({
      configured: true,
      ok: false,
      authProtected: false,
      host: portalHost,
      port: 443,
      latencyMs: Number((performance.now() - start).toFixed(2)),
      detail: err.code || err.message
    }));

    let tlsMeta = null;
    sock.once('secureConnect', () => {
      const cert = sock.getPeerCertificate(false) || {};
      const cipher = sock.getCipher() || {};
      const protocol = sock.getProtocol() || null;
      const sanRaw = cert.subjectaltname || '';
      const firstSan = sanRaw.split(',').map(s => s.trim().replace(/^(IP Address|DNS):/i, '')).find(Boolean);
      const hostHeader = publicHost || firstSan || cert.subject?.CN || portalHost;
      tlsMeta = {
        protocol,
        cipherName: cipher.standardName || cipher.name || '—',
        cipherVersion: cipher.version || protocol || '—',
        subjectCn: cert.subject?.CN || '—',
        issuerCn: cert.issuer?.CN || '—',
        san: sanRaw || '—',
        validFrom: cert.valid_from || '—',
        validTo: cert.valid_to || '—',
        fingerprint256: cert.fingerprint256 || '—',
        localAddress: sock.localAddress || null,
        localPort: sock.localPort || null,
        remoteAddress: sock.remoteAddress || portalHost,
        hostHeader
      };
      sock.write(`GET /riegoguard/red/linea-base HTTP/1.1\r\nHost: ${hostHeader}\r\nUser-Agent: RiegoGuard-SI882-Probe\r\nConnection: close\r\n\r\n`);
    });

    const parseAndFinish = () => {
      const head = rawResp.split('\r\n\r\n')[0];
      const lines = head.split('\r\n');
      const statusLine = lines[0] || '';
      const m = statusLine.match(/^HTTP\/\d\.\d\s+(\d{3})\s*(.*)$/i);
      const httpStatus = m ? Number(m[1]) : null;
      const httpStatusText = m ? m[2].trim() : statusLine;
      const headers = {};
      for (const line of lines.slice(1)) {
        const idx = line.indexOf(':');
        if (idx > 0) headers[line.slice(0, idx).trim().toLowerCase()] = line.slice(idx + 1).trim();
      }
      const wanted = ['strict-transport-security', 'x-content-type-options', 'x-frame-options', 'referrer-policy', 'www-authenticate'];
      const securityHeaders = {};
      for (const key of wanted) securityHeaders[key] = headers[key] || null;
      const authProtected = httpStatus === 401;
      finish({
        configured: true,
        ok: Boolean(tlsMeta?.protocol && authProtected),
        authProtected,
        host: portalHost,
        port: 443,
        latencyMs: Number((performance.now() - start).toFixed(2)),
        ...tlsMeta,
        httpStatus,
        httpStatusText,
        securityHeaders,
        detail: authProtected
          ? `${tlsMeta?.protocol} (${tlsMeta?.cipherName}) activo · Petición sin credenciales bloqueada con HTTP 401.`
          : `TLS ${tlsMeta?.protocol || '—'} · HTTP ${httpStatus ?? 'sin respuesta'} (se esperaba 401 sin credenciales).`
      });
    };

    sock.on('data', chunk => {
      rawResp += chunk.toString('utf8');
      if (rawResp.includes('\r\n\r\n')) parseAndFinish();
    });
    sock.once('end', () => {
      if (!settled) parseAndFinish();
    });
  });
}

async function dnsAudit(dnsServer, timeoutMs = 2000) {
  if (!dnsServer) {
    return { configured: false, ok: false, server: null, a: [], aaaa: [], srv: [], ptr: [], latencyMs: null, error: 'DNS interno no configurado' };
  }
  const resolver = new dns.promises.Resolver();
  resolver.setServers([dnsServer]);
  const start = performance.now();
  const withTimeout = p => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('DNS_TIMEOUT')), timeoutMs))]);
  try {
    const [rA, rAAAA, rSRV, rPTR] = await withTimeout(Promise.allSettled([
      resolver.resolve4('db.riegoguard.tacna.local'),
      resolver.resolve6('mqtt.riegoguard.tacna.local'),
      resolver.resolveSrv('_mqtt._tcp.riegoguard.tacna.local'),
      resolver.reverse('10.40.0.50')
    ]));
    const latencyMs = Number((performance.now() - start).toFixed(2));
    const a = rA.status === 'fulfilled' ? rA.value : [];
    const aaaa = rAAAA.status === 'fulfilled' ? rAAAA.value : [];
    const srv = rSRV.status === 'fulfilled' ? rSRV.value : [];
    const ptr = rPTR.status === 'fulfilled' ? rPTR.value : [];
    const firstErr = [rA, rAAAA, rSRV, rPTR].find(r => r.status === 'rejected')?.reason;
    return {
      configured: true,
      ok: a.length > 0 && aaaa.length > 0,
      server: dnsServer,
      a,
      aaaa,
      srv,
      ptr,
      latencyMs,
      error: a.length ? null : (firstErr?.code || firstErr?.message || 'Sin respuesta DNS')
    };
  } catch (error) {
    return { configured: true, ok: false, server: dnsServer, a: [], aaaa: [], srv: [], ptr: [], latencyMs: Number((performance.now() - start).toFixed(2)), error: error.message };
  }
}

async function queryDns({ dnsServer = process.env.RG_DNS_SERVER || null, host = 'db', record = 'ALL', timeoutMs = 2000 } = {}) {
  const hostKey = String(host || 'db').trim().toLowerCase();
  const recordType = String(record || 'ALL').trim().toUpperCase();
  const allowedHosts = ['all', ...Object.keys(DNS_HOSTS)];
  const allowedTypes = ['ALL', 'A', 'AAAA', 'PTR', 'SRV', 'SOA'];
  if (!allowedHosts.includes(hostKey)) {
    const err = new RangeError('Host DNS no permitido en la consulta.');
    throw err;
  }
  if (!allowedTypes.includes(recordType)) {
    const err = new RangeError('Tipo de registro DNS no permitido.');
    throw err;
  }
  if (!dnsServer) {
    return {
      at: Date.now(),
      configured: false,
      ok: false,
      server: null,
      port: 53,
      hostKey,
      recordType,
      fqdn: hostKey === 'all' ? 'riegoguard.tacna.local' : DNS_HOSTS[hostKey].fqdn,
      zone: hostKey === 'all' ? 'Todas las zonas' : DNS_HOSTS[hostKey].zone,
      latencyMs: null,
      records: [],
      srvRecords: [],
      soa: null,
      ns: [],
      error: 'CoreDNS interno no configurado en esta instancia local.',
      digOutput: '; CoreDNS interno (10.40.0.38:53) no disponible fuera del stack Docker.'
    };
  }

  const resolver = new dns.promises.Resolver();
  resolver.setServers([dnsServer]);
  const withTimeout = p => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('DNS_TIMEOUT')), timeoutMs))]);
  const start = performance.now();
  const records = [];
  const srvRecords = [];
  let soa = null;
  let ns = [];

  try {
    const [soaRes, nsRes] = await withTimeout(Promise.allSettled([
      resolver.resolveSoa('riegoguard.tacna.local'),
      resolver.resolveNs('riegoguard.tacna.local')
    ]));
    if (soaRes.status === 'fulfilled') soa = soaRes.value;
    if (nsRes.status === 'fulfilled') ns = nsRes.value;

    const targetKeys = hostKey === 'all' ? Object.keys(DNS_HOSTS) : [hostKey];
    const queryHost = async key => {
      const meta = DNS_HOSTS[key];
      const tasks = [];
      if (recordType === 'ALL' || recordType === 'A') {
        tasks.push(resolver.resolve4(meta.fqdn, { ttl: true }).then(vals => {
          for (const v of vals) records.push({ hostKey: key, name: meta.fqdn, type: 'A', ttl: v.ttl ?? 300, value: v.address, zone: meta.zone });
        }).catch(() => {}));
      }
      if (recordType === 'ALL' || recordType === 'AAAA') {
        tasks.push(resolver.resolve6(meta.fqdn, { ttl: true }).then(vals => {
          for (const v of vals) records.push({ hostKey: key, name: meta.fqdn, type: 'AAAA', ttl: v.ttl ?? 300, value: v.address, zone: meta.zone });
        }).catch(() => {}));
      }
      if (recordType === 'ALL' || recordType === 'PTR') {
        const ptrName = meta.ipv4.split('.').reverse().join('.') + '.in-addr.arpa';
        tasks.push(resolver.reverse(meta.ipv4).then(vals => {
          for (const v of vals) records.push({ hostKey: key, name: ptrName, type: 'PTR', ttl: 300, value: v, zone: meta.zone });
        }).catch(() => {}));
      }
      await withTimeout(Promise.all(tasks));
    };

    const srvList = hostKey === 'all'
      ? (recordType === 'ALL' || recordType === 'SRV' ? DNS_SERVICES : [])
      : ((recordType === 'SRV' || (recordType === 'ALL' && DNS_HOSTS[hostKey].srv))
        ? [DNS_HOSTS[hostKey].srv || '_mqtt._tcp'] : []);

    await Promise.all([
      ...targetKeys.map(queryHost),
      ...srvList.map(svc => withTimeout(resolver.resolveSrv(svc + '.riegoguard.tacna.local')).then(vals => {
        for (const s of vals) {
          const entry = { service: svc + '.riegoguard.tacna.local', priority: s.priority, weight: s.weight, port: s.port, target: s.name };
          srvRecords.push(entry);
          records.push({
            hostKey: 'srv',
            name: entry.service,
            type: 'SRV',
            ttl: 300,
            value: `${s.priority} ${s.weight} ${s.port} ${s.name}`,
            zone: 'Servicios SRV'
          });
        }
      }).catch(() => {}))
    ]);

    if (recordType === 'SOA' && soa) {
      records.push({
        hostKey: 'soa',
        name: 'riegoguard.tacna.local',
        type: 'SOA',
        ttl: soa.minttl ?? 300,
        value: `${soa.nsname} ${soa.hostmaster} (serial ${soa.serial})`,
        zone: 'Zona autoritativa'
      });
    }

    const latencyMs = Number((performance.now() - start).toFixed(2));
    const questionName = hostKey === 'all' ? 'riegoguard.tacna.local' : DNS_HOSTS[hostKey].fqdn;
    const answerLines = records.map(r => `${r.name.padEnd(36)} ${String(r.ttl).padStart(4)} IN ${r.type.padEnd(5)} ${r.value}`);
    const authorityLine = soa
      ? `riegoguard.tacna.local.              300 IN SOA   ${soa.nsname}. ${soa.hostmaster}. ${soa.serial} ${soa.refresh} ${soa.retry} ${soa.expire} ${soa.minttl}`
      : '; sin registro SOA';
    const digOutput = [
      `; <<>> RiegoGuard DNS Probe <<>> @${dnsServer} ${questionName} ${recordType}`,
      `;; opcode: QUERY, status: ${records.length ? 'NOERROR' : 'NXDOMAIN'}, port: 53 (UDP)`,
      '',
      ';; QUESTION SECTION:',
      `;${questionName}.                IN      ${recordType}`,
      '',
      ';; ANSWER SECTION:',
      ...(answerLines.length ? answerLines : ['; (sin registros devueltos para esta consulta)']),
      '',
      ';; AUTHORITY SECTION:',
      authorityLine,
      ...(ns.length ? ns.map(n => `riegoguard.tacna.local.              300 IN NS    ${n}.`) : []),
      '',
      `;; Query time: ${latencyMs} msec`,
      `;; SERVER: ${dnsServer}#53(${dnsServer}) (UDP)`
    ].join('\n');

    return {
      at: Date.now(),
      configured: true,
      ok: records.length > 0,
      server: dnsServer,
      port: 53,
      hostKey,
      recordType,
      fqdn: questionName,
      zone: hostKey === 'all' ? 'Todas las zonas (10 hosts + 4 SRV)' : DNS_HOSTS[hostKey].zone,
      latencyMs,
      records,
      srvRecords,
      soa,
      ns,
      digOutput
    };
  } catch (error) {
    return {
      at: Date.now(),
      configured: true,
      ok: false,
      server: dnsServer,
      port: 53,
      hostKey,
      recordType,
      fqdn: hostKey === 'all' ? 'riegoguard.tacna.local' : DNS_HOSTS[hostKey].fqdn,
      zone: hostKey === 'all' ? 'Todas las zonas' : DNS_HOSTS[hostKey].zone,
      latencyMs: Number((performance.now() - start).toFixed(2)),
      records,
      srvRecords,
      soa,
      ns,
      error: error.message,
      digOutput: `; Error consultando ${dnsServer}:53 -> ${error.message}`
    };
  }
}

async function auditVlsm({ inDockerStack = false, mqttPort = 1883, dbPort = 5432, timeoutMs = 1000 } = {}) {
  const ifaces = readInterfaces();
  const routes = parseProcRoute(readSafe('/proc/net/route'));

  const eui64Checks = ifaces.map(nic => {
    const calc = computeEui64(nic.mac);
    const kernelLlaRaw = nic.ipv6Lla[0] || null;
    const kernelLla = kernelLlaRaw ? normalizeIpv6(kernelLlaRaw) : null;
    const matches = Boolean(calc && kernelLla && calc.canonicalLla === kernelLla);
    return {
      iface: nic.name,
      mac: nic.mac,
      firstByteBefore: calc?.firstByteBefore || '—',
      firstByteAfter: calc?.firstByteAfter || '—',
      eui64InterfaceId: calc?.eui64InterfaceId || '—',
      computedLla: calc?.canonicalLla || '—',
      kernelLla: kernelLla || '—',
      ipv4: nic.ipv4[0] || '—',
      ipv6Ula: nic.ipv6Ula[0] || '—',
      eui64MatchesKernel: matches
    };
  });

  const subnets = VLSM_SUBNETS.map(sub => {
    const nic = ifaces.find(i => i.ipv4.some(ip => ip.startsWith(sub.netAddress.slice(0, sub.netAddress.lastIndexOf('.') + 1)) && (() => {
      const hostOctet = Number(ip.split('/')[0].split('.')[3]);
      const baseOctet = Number(sub.netAddress.split('.')[3]);
      return hostOctet >= baseOctet && hostOctet <= baseOctet + 15;
    })()));
    const kernelRoute = routes.find(r => r.destination === sub.netAddress && r.mask === sub.mask);
    return {
      ...sub,
      nodeRedIface: nic?.name || null,
      nodeRedIpv4: nic?.ipv4[0] || null,
      nodeRedIpv6: nic?.ipv6Ula[0] || null,
      kernelRouteConfirmed: Boolean(kernelRoute)
    };
  });

  let segmentationChecks = [];
  if (inDockerStack) {
    const targets = [
      { label: 'LWN-Simulator (interfaz DMZ)', zone: 'net_dmz · 10.40.0.0/28', proto: 'IPv4', host: '10.40.0.5', port: 8000, expected: 'allow' },
      { label: 'LWN-Simulator (interfaz Campo)', zone: 'net_campo · 10.40.0.16/28', proto: 'IPv4', host: '10.40.0.18', port: 8000, expected: 'block' },
      { label: 'LWN-Simulator IPv6 (interfaz Campo)', zone: 'net_campo · fd40:7ac4:0:2::/64', proto: 'IPv6', host: 'fd40:7ac4:0:2::18', port: 8000, expected: 'block' },
      { label: 'ChirpStack v4 (Core)', zone: 'net_core · 10.40.0.32/28', proto: 'IPv4', host: '10.40.0.34', port: 8080, expected: 'allow' },
      { label: 'Mosquitto AAA (Core)', zone: 'net_core · 10.40.0.32/28', proto: 'IPv4', host: '10.40.0.35', port: mqttPort, expected: 'allow' },
      { label: 'Mosquitto IPv6 (Core)', zone: 'net_core · fd40:7ac4:0:3::/64', proto: 'IPv6', host: 'fd40:7ac4:0:3::35', port: mqttPort, expected: 'allow' },
      { label: 'TimescaleDB (Datos)', zone: 'net_datos · 10.40.0.48/28', proto: 'IPv4', host: '10.40.0.50', port: dbPort, expected: 'allow' },
      { label: 'TimescaleDB IPv6 (Datos)', zone: 'net_datos · fd40:7ac4:0:4::/64', proto: 'IPv6', host: 'fd40:7ac4:0:4::50', port: dbPort, expected: 'allow' },
      { label: 'Redis Cache (Datos)', zone: 'net_datos · 10.40.0.48/28', proto: 'IPv4', host: '10.40.0.51', port: 6379, expected: 'allow' }
    ];
    segmentationChecks = await Promise.all(targets.map(t => tcpProbe(t.host, t.port, timeoutMs).then(r => {
      const policyPassed = t.expected === 'allow' ? r.ok : !r.ok;
      return {
        label: t.label,
        zone: t.zone,
        proto: t.proto,
        target: `${t.host}:${t.port}`,
        expected: t.expected,
        reachable: r.ok,
        latencyMs: r.latencyMs,
        policyPassed,
        detail: t.expected === 'allow'
          ? (r.ok ? 'Acceso autorizado (ruta directa /28)' : r.error)
          : (!r.ok ? `Aislado correctamente (${r.error})` : 'Infracción de aislamiento: alcanzable')
      };
    })));
  }

  const allowChecks = segmentationChecks.filter(c => c.expected === 'allow');
  const blockChecks = segmentationChecks.filter(c => c.expected === 'block');
  const euiMatchedCount = eui64Checks.filter(e => e.eui64MatchesKernel).length;
  const allSegmentationOk = segmentationChecks.length > 0 && segmentationChecks.every(c => c.policyPassed);

  return {
    at: Date.now(),
    inDockerStack,
    subnets,
    eui64Checks,
    euiMatchedCount,
    segmentationChecks,
    allowPassed: allowChecks.filter(c => c.policyPassed).length,
    allowTotal: allowChecks.length,
    blockPassed: blockChecks.filter(c => c.policyPassed).length,
    blockTotal: blockChecks.length,
    allPassed: inDockerStack ? (allSegmentationOk && euiMatchedCount === eui64Checks.length && eui64Checks.length > 0) : true,
    kernelRoutesCount: routes.filter(r => r.mask === '255.255.255.240').length
  };
}

async function auditTransport({
  inDockerStack = false,
  mqttHost = process.env.RG_MQTT_HOST || '127.0.0.1',
  mqttPort = Number(process.env.RG_MQTT_PORT || 1883),
  dbHost = null,
  dbPort = 5432,
  portalHost = null,
  publicHost = null,
  timeoutMs = 2000
} = {}) {
  const targets = [
    { service: 'Mosquitto MQTT', stack: 'IPv4 /28', host: inDockerStack ? '10.40.0.35' : mqttHost, port: mqttPort },
    { service: 'TimescaleDB', stack: 'IPv4 /28', host: inDockerStack ? '10.40.0.50' : (dbHost || '127.0.0.1'), port: dbPort }
  ];
  if (inDockerStack) {
    targets.splice(1, 0, { service: 'Mosquitto MQTT', stack: 'IPv6 ULA /64', host: 'fd40:7ac4:0:3::35', port: mqttPort });
    targets.push({ service: 'TimescaleDB', stack: 'IPv6 ULA /64', host: 'fd40:7ac4:0:4::50', port: dbPort });
    targets.push({ service: 'ChirpStack v4', stack: 'IPv4 /28', host: '10.40.0.34', port: 8080 });
    targets.push({ service: 'Redis Cache', stack: 'IPv4 /28', host: '10.40.0.51', port: 6379 });
  }

  const [sockets, tlsAudit] = await Promise.all([
    Promise.all(targets.map(async t => ({
      service: t.service,
      stack: t.stack,
      ...(await multiTcpProbe(t.host, t.port, { count: 3, timeoutMs }))
    }))),
    tlsHttpAudit(portalHost, publicHost, timeoutMs)
  ]);

  return {
    at: Date.now(),
    inDockerStack,
    sockets,
    tlsAudit
  };
}

function parseDbTarget() {
  try {
    if (process.env.RG_DATABASE_URL) {
      const u = new URL(process.env.RG_DATABASE_URL);
      return { host: u.hostname, port: Number(u.port || 5432) };
    }
  } catch {}
  return { host: process.env.RG_DNS_SERVER ? 'postgres' : '127.0.0.1', port: 5432 };
}

function create({
  persistence = null,
  dnsServer = process.env.RG_DNS_SERVER || null,
  mqttHost = process.env.RG_MQTT_HOST || '127.0.0.1',
  mqttPort = Number(process.env.RG_MQTT_PORT || 1883),
  mqttUser = process.env.RG_MQTT_NR_USER || null,
  mqttPass = process.env.RG_MQTT_NR_PASSWORD || null,
  publicHost = process.env.RG_PUBLIC_HOST || null,
  portalHost = process.env.RG_DNS_SERVER ? '10.40.0.2' : null,
  dbHost = null,
  dbPort = null,
  chirpstackHost = null,
  lwnHost = null,
  interval = 60000
} = {}) {
  const dbTarget = parseDbTarget();
  const resolvedDbHost = dbHost || dbTarget.host;
  const resolvedDbPort = dbPort || dbTarget.port;
  const inDockerStack = Boolean(dnsServer);
  let inflight = null;
  let lastResult = null;

  async function runProbe() {
    const ts = Date.now();
    const ifaces = readInterfaces();
    const hasIpv6Ula = ifaces.some(n => n.ipv6Ula.length > 0);
    const arp = parseProcArp(readSafe('/proc/net/arp'));
    const routes = parseProcRoute(readSafe('/proc/net/route'));
    const sockets = [
      parseProcSockets(readSafe('/proc/net/tcp'), 'tcp'),
      parseProcSockets(readSafe('/proc/net/tcp6'), 'tcp6'),
      parseProcSockets(readSafe('/proc/net/udp'), 'udp'),
      parseProcSockets(readSafe('/proc/net/udp6'), 'udp6')
    ].filter(s => s.total > 0);

    const targets = [
      { service: 'Mosquitto MQTT (AAA)', zone: 'Core / Campo', proto: 'TCP', host: mqttHost, port: mqttPort },
      { service: 'TimescaleDB', zone: 'Datos', proto: 'TCP', host: resolvedDbHost, port: resolvedDbPort }
    ];
    if (inDockerStack || chirpstackHost) {
      targets.push({ service: 'ChirpStack v4', zone: 'Core / DMZ', proto: 'TCP', host: chirpstackHost || 'chirpstack', port: 8080 });
    }
    if (inDockerStack || lwnHost) {
      targets.push({ service: 'LWN-Simulator', zone: 'DMZ / Campo', proto: 'TCP', host: lwnHost || 'lwn', port: 8000 });
    }
    if (hasIpv6Ula) {
      targets.push({ service: 'Mosquitto IPv6 (ULA)', zone: 'Core (IPv6 /64)', proto: 'TCP6', host: 'fd40:7ac4:0:3::35', port: mqttPort });
      targets.push({ service: 'TimescaleDB IPv6 (ULA)', zone: 'Datos (IPv6 /64)', proto: 'TCP6', host: 'fd40:7ac4:0:4::50', port: resolvedDbPort });
    }

    const [dnsResult, ...tcpResults] = await Promise.all([
      dnsAudit(dnsServer),
      ...targets.map(t => tcpProbe(t.host, t.port).then(r => ({
        service: t.service,
        zone: t.zone,
        proto: t.proto,
        port: t.port,
        ip: r.remoteAddress || t.host,
        ok: r.ok,
        latencyMs: r.latencyMs,
        detail: r.ok ? 'Handshake TCP OK' : r.error
      })))
    ]);

    const probes = [...tcpResults];
    if (dnsServer) {
      probes.push({
        service: 'CoreDNS Interno',
        zone: 'Core',
        proto: 'DNS/UDP',
        port: 53,
        ip: dnsServer,
        ok: dnsResult.ok,
        latencyMs: dnsResult.latencyMs,
        detail: dnsResult.ok ? 'A/AAAA/SRV/PTR OK' : (dnsResult.error || 'Sin respuesta')
      });
    }

    const payload = {
      at: ts,
      hostname: os.hostname(),
      interfaces: ifaces,
      arp,
      routes,
      sockets,
      dns: dnsResult,
      probes,
      security: {
        mqttAuthEnabled: Boolean(mqttPass),
        vlsmSegmented: ifaces.some(i => i.ipv4.some(ip => ip.startsWith('10.40.0.'))),
        ipv6DualStack: hasIpv6Ula
      }
    };

    if (persistence?.recordBaseline && persistence.status?.().enabled) {
      try {
        await persistence.recordBaseline(ts, probes);
        if (persistence.flush) await persistence.flush();
      } catch {}
    }
    lastResult = payload;
    return payload;
  }

  function probe() {
    if (!inflight) {
      inflight = runProbe().finally(() => { inflight = null; });
    }
    return inflight;
  }

  async function runTest(tipo, params = {}) {
    const kind = String(tipo || '').trim().toLowerCase();
    if (kind === 'mqtt-aaa') {
      return auditMqttAaa({ host: mqttHost, port: mqttPort, username: mqttUser, password: mqttPass });
    }
    if (kind === 'dns') {
      return queryDns({ dnsServer, host: params.host || 'db', record: params.record || 'ALL' });
    }
    if (kind === 'vlsm') {
      return auditVlsm({ inDockerStack, mqttPort, dbPort: resolvedDbPort });
    }
    if (kind === 'transporte') {
      return auditTransport({
        inDockerStack,
        mqttHost,
        mqttPort,
        dbHost: resolvedDbHost,
        dbPort: resolvedDbPort,
        portalHost,
        publicHost
      });
    }
    throw new RangeError('Tipo de prueba no válido. Usa: mqtt-aaa, dns, vlsm, transporte o sql-historico.');
  }

  let timer = null;
  if (interval > 0) {
    timer = setInterval(() => { probe().catch(() => {}); }, interval);
    timer.unref();
  }

  return {
    probe,
    runTest,
    latest: () => lastResult,
    close: () => { if (timer) clearInterval(timer); }
  };
}

module.exports = {
  create,
  tcpProbe,
  multiTcpProbe,
  tlsHttpAudit,
  dnsAudit,
  queryDns,
  auditMqttAaa,
  auditVlsm,
  auditTransport,
  computeEui64,
  normalizeIpv6,
  buildMqtt5Connect,
  buildMqtt5Publish,
  buildMqtt5Subscribe,
  parseMqtt5Packet,
  encodeMqttVarInt,
  decodeMqttVarInt,
  parseProcArp,
  parseProcRoute,
  parseProcSockets,
  DNS_HOSTS,
  VLSM_SUBNETS,
  TCP_STATES
};

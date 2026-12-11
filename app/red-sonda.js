'use strict';

const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const dns = require('node:dns');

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

function tcpProbe(host, port, timeoutMs = 1500) {
  return new Promise(resolve => {
    const start = performance.now();
    let settled = false;
    const sock = net.createConnection({ host, port });
    const done = (ok, error = null) => {
      if (settled) return;
      settled = true;
      const latencyMs = Number((performance.now() - start).toFixed(2));
      const info = { ok, latencyMs, remoteAddress: sock.remoteAddress || host, remoteFamily: sock.remoteFamily || null, error };
      sock.destroy();
      resolve(info);
    };
    sock.setTimeout(timeoutMs);
    sock.once('connect', () => done(true));
    sock.once('timeout', () => done(false, 'Timeout TCP ' + timeoutMs + ' ms'));
    sock.once('error', err => done(false, err.code || err.message));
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
        mqttAuthEnabled: Boolean(process.env.RG_MQTT_NR_PASSWORD),
        vlsmSegmented: ifaces.some(i => i.ipv4.some(ip => ip.startsWith('10.40.0.'))),
        ipv6DualStack: hasIpv6Ula
      }
    };

    if (persistence?.recordBaseline && persistence.status?.().enabled) {
      persistence.recordBaseline(ts, probes).catch(() => {});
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

  let timer = null;
  if (interval > 0) {
    timer = setInterval(() => { probe().catch(() => {}); }, interval);
    timer.unref();
  }

  return {
    probe,
    latest: () => lastResult,
    close: () => { if (timer) clearInterval(timer); }
  };
}

module.exports = { create, tcpProbe, dnsAudit, parseProcArp, parseProcRoute, parseProcSockets, TCP_STATES };

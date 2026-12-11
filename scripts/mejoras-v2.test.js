'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const agro = require('../app/agronomia');
const telemetry = require('../app/telemetria');
const model = require('../app/simulador');
const lora = require('../app/lorawan');
const { create } = require('../app/persistencia');
const redSonda = require('../app/red-sonda');
const { mosquittoHash } = require('../integrations/preparar');
const time = 1800000000000;
const raw = () => agro.TYPES.flatMap(t => Array(4).fill(agro.rawFor(agro.PROFILES[t].lower - 1, t)));
const packet = extra => ({ v: 3, farm: 'tacna-centro', boot: 'v3-test', seq: 1, sampledAt: time,
  raw: raw(), valve: 0, flow: 12, pressure: 1.8, air: { temperature: 24, humidity: 55 }, ...extra });

test('Las cuatro curvas son inversas, monótonas y reproducen CC en el extremo húmedo', () => {
  for (const [type, p] of Object.entries(agro.PROFILES)) {
    assert.ok(Math.abs(agro.calibrate(p.wet, type) - p.cc) < 1e-7);
    assert.ok(agro.calibrate(1500, type) > agro.calibrate(2500, type));
    assert.ok(Math.abs(agro.calibrate(agro.rawFor(p.lower, type), type) - p.lower) < .02);
  }
});
test('Las cuatro parcelas existen y una avería por sector permite seguir con tres sondas', () => {
  assert.equal(Object.keys(agro.FARMS).length, 4);
  for (let i = 0; i < 4; i++) {
    const values = raw(); values[i * 4] = null;
    const sector = agro.sectors(values)[i];
    assert.equal(sector.coverage, 75); assert.equal(sector.operational, true);
    values[i * 4 + 1] = 4095;
    assert.equal(agro.sectors(values)[i].operational, false);
    assert.equal(agro.sectors(values)[i].moisture, null);
  }
});
for (let index = 0; index < 4; index++) test('S' + (index + 1) + ' controla por su banda v3 y cierra ante dos averías', () => {
  const state = model.create(); const store = {}; let seq = 0;
  const values = agro.TYPES.flatMap((t, i) => Array(4).fill(agro.rawFor(agro.PROFILES[t][i === index ? 'lower' : 'upper'] - (i === index ? 1 : 0), t)));
  const supply = (valve, data = values) => {
    const result = telemetry.accept(store, packet({ raw: data, seq: ++seq, sampledAt: time + seq, valve }), 'wokwi', time + seq, model.CONFIG);
    assert.ok(result.packet, result.error); model.setSupply(state, true, result.packet);
  };
  supply(0); model.dispatch(state, 'start'); assert.equal(state.active, index);
  const initial = state.sectors[index].moisture;
  supply(index + 1); model.dispatch(state, 'tick'); assert.ok(state.sectors[index].moisture > initial);
  const one = [...values]; one[index * 4] = null; supply(index + 1, one);
  assert.equal(state.active, index);
  one[index * 4 + 1] = null; supply(index + 1, one);
  assert.equal(state.active, null); assert.equal(state.sectors[index].valid, false);
});
test('RG3 y el decoder de ChirpStack conservan las 16 lecturas, incluyendo avería y temperatura negativa', async () => {
  const input = packet({ sampledAt: time, air: { temperature: -2.5, humidity: 55 }, raw: raw().map((v, i) => i === 5 ? null : v) });
  const bytes = lora.encode(input); assert.equal(bytes.length, 46);
  const decoded = lora.decode(bytes); assert.deepEqual(decoded.raw, input.raw);
  assert.equal(decoded.air.temperature, -2.5);
  const sandbox = vm.createContext({});
  vm.runInContext(await fs.readFile(path.join(__dirname, '../integrations/decoder-chirpstack.js'), 'utf8'), sandbox);
  assert.deepEqual(JSON.parse(JSON.stringify(sandbox.decodeUplink({ fPort: 10, bytes: [...bytes] }).data)), decoded);
  assert.throws(() => lora.decode(bytes.slice(0, 18)));
});
test('Los perfiles por parcela se aplican a RG3 marcado y los paquetes anteriores conservan su calibración', async () => {
  const layouts = Object.values(agro.FARMS).map(farm => farm.soilTypes.join());
  assert.equal(new Set(layouts).size, 4);
  const farm = 'tacna-este';
  const types = agro.FARMS[farm].soilTypes;
  const input = packet({ farm, soilLayout: 'parcela', valve: 2,
    raw: types.flatMap(type => Array(4).fill(agro.rawFor(agro.PROFILES[type].lower, type))) });
  const bytes = lora.encode(input);
  assert.equal(bytes.length, 46);
  const decoded = lora.decode(bytes);
  assert.equal(decoded.valve, 2);
  assert.equal(decoded.soilLayout, 'parcela');
  const sandbox = vm.createContext({});
  vm.runInContext(await fs.readFile(path.join(__dirname, '../integrations/decoder-chirpstack.js'), 'utf8'), sandbox);
  assert.deepEqual(JSON.parse(JSON.stringify(sandbox.decodeUplink({ fPort: 10, bytes: [...bytes] }).data)), decoded);
  const accept = value => telemetry.accept({}, { ...value, farm, boot: input.boot, seq: 1 }, 'lorawan', time, model.CONFIG).packet;
  assert.deepEqual(accept(decoded).sectors.map(sector => sector.type), types);
  const legacy = lora.decode(lora.encode({ ...input, soilLayout: undefined }));
  assert.deepEqual(accept(legacy).sectors.map(sector => sector.type), agro.TYPES);
});
test('LoRaWAN conserva tiempo de adquisición y RF; un uplink viejo no se convierte en actual', () => {
  const event = { deviceInfo: { devEui: 'a840410000000003' }, devAddr: '01020304', fPort: 10, fCnt: 4,
    data: Buffer.from(lora.encode(packet())).toString('base64'),
    rxInfo: [{ gatewayId: '70b3d57ed006fc00', rssi: -112, snr: 2 }],
    txInfo: { frequency: 915200000, modulation: { lora: { spreadingFactor: 12, bandwidth: 125000 } } } };
  const parsed = lora.uplink(event, time + 1000);
  assert.equal(parsed.sampledAt, time); assert.equal(parsed.rf.rssi, -112);
  assert.equal(parsed.boot, 'lora-01020304');
  const store = {};
  assert.ok(telemetry.accept(store, parsed, 'lorawan', time + 1000, model.CONFIG).packet);
  assert.equal(telemetry.accept({}, parsed, 'lorawan', time + 90000, model.CONFIG).status, 409);
  const next = { ...parsed, seq: 8, sampledAt: time + 30000, rf: { ...parsed.rf, fcnt: 7 } };
  telemetry.accept(store, next, 'lorawan', time + 30000, model.CONFIG);
  assert.equal(store['tacna-este'].rfMissing, 2);
  assert.equal(telemetry.summary(store, time + 30000).find(s => s.id === 'tacna-este').pdr, 50);
});
test('El corte de Packet Tracer vence a 8,5 s y deja el diagnóstico sin ampliar su vigencia', () => {
  const store = {};
  telemetry.accept(store, packet({ farm: 'tacna-norte' }), 'packet-tracer', time, model.CONFIG);
  assert.equal(telemetry.summary(store, time + 8499)[1].online, true);
  assert.equal(telemetry.summary(store, time + 8500)[1].online, false);
  telemetry.accept(store, packet({ farm: 'tacna-norte', seq: 2 }), 'packet-tracer', time + 10000, model.CONFIG);
  assert.match(telemetry.summary(store, time + 10000)[1].diagnostic.error, /vencida/);
});
test('La cola SQL sobrevive al reinicio y reintenta la transacción sin perder el registro', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rg-sql-'));
  let failing = true; const statements = [];
  const pool = { async connect() { if (failing) throw new Error('SQL desconectado'); return { async query(q) { statements.push(q); }, release() {} }; }, async end() {} };
  let service = create({ root, pool, interval: 60000 });
  const accepted = telemetry.accept({}, packet(), 'wokwi', time, model.CONFIG).packet;
  await service.record('tacna-centro', accepted); await service.flush();
  assert.equal(service.status().pending, 1); assert.equal(service.status().connected, false);
  await service.close(); failing = false;
  service = create({ root, pool, interval: 60000 }); await service.flush();
  assert.equal(service.status().pending, 0); assert.equal(service.status().saved, 1);
  assert.equal(statements.filter(q => q.includes('INSERT INTO fact_lecturas_suelo')).length, 16);
  assert.ok(statements.includes('COMMIT'));
  await service.close();
});
test('E4 usa las bandas agronómicas de la captura v3 para ambas estrategias', () => {
  const result = model.experiment({ soil: [11, 17, 25, 34], soilTypes: agro.TYPES, flow: 12, pressure: 1.8 });
  assert.equal(result.length, 2); assert.equal(result[0].daily.length, 7);
  assert.ok(result[0].band > 0); assert.ok(result[0].liters > 0);
  assert.notEqual(result[0].liters, model.experiment()[0].liters);
});

for (let index=0;index<4;index++) test('El riego v3 de S'+(index+1)+' termina en su umbral superior con perillas quietas',()=>{
  const state=model.create();const store={};let seq=0;
  const values=agro.TYPES.flatMap((t,i)=>Array(4).fill(agro.rawFor(agro.PROFILES[t][i===index?'lower':'upper']-(i===index?1:0),t)));
  function supply(valve) {const now=time+(++seq)*700;const accepted=telemetry.accept(store,packet({raw:values,seq,sampledAt:now,valve}),'wokwi',now,model.CONFIG);model.setSupply(state,true,accepted.packet);}
  supply(0);model.dispatch(state,'start');assert.equal(state.active,index);
  for(let n=0;n<80&&state.active===index;n++){supply(index+1);model.dispatch(state,'tick');}
  assert.equal(state.active,null);assert.ok(state.sectors[index].moisture>=agro.PROFILES[agro.TYPES[index]].upper);
});
test('Packet Tracer declara el diseño de suelo de Norte y Sur', async () => {
  const script = await fs.readFile(path.join(__dirname, '../packet-tracer/parcela.js'), 'utf8');
  for (const farm of ['tacna-norte', 'tacna-sur']) {
    let handler, sample;
    const sandbox = vm.createContext({ profile: { farm, flow: 12, pressure: 1.8, temperature: 24, humidity: 55 },
      Serial: { println() {} }, HTTPServer: { route: (_, callback) => { handler = callback; }, start: () => true } });
    vm.runInContext(script + '\nsetup();', sandbox);
    handler('/telemetria', { setContentType() {}, send: text => { sample = JSON.parse(text); } });
    const accepted = telemetry.accept({}, sample, 'packet-tracer', sample.sampledAt, model.CONFIG);
    assert.deepEqual(sample.soilTypes, agro.FARMS[farm].soilTypes);
    assert.deepEqual(accepted.packet.sectors.map(sector => sector.type), sample.soilTypes);
    assert.equal(accepted.packet.raw.length, 16);
  }
});
test('La pasarela distingue el tiempo de ida y vuelta virtual del POST a Node-RED', async () => {
  let now = time;
  const requests = [], posts = [];
  class Clock extends Date { constructor() { super(now); } }
  const sandbox = vm.createContext({ Date: Clock, Serial: { println() {} }, delay() {},
    HTTPClient: class { open(url) { requests.push({ url, client: this }); } },
    RealHTTPClient: class {
      post(url, body) { posts.push({ url, client: this, body: JSON.parse(decodeURIComponent(body.slice(5))) }); }
    } });
  const script = await fs.readFile(path.join(__dirname, '../packet-tracer/pasarela.js'), 'utf8');
  vm.runInContext(script + '\nsetup();loop();', sandbox);
  now += 60;
  requests[0].client.onDone(200, { seq: 1 });
  const forward = posts.find(item => !item.url.endsWith('/diagnostico'));
  now += 29;
  forward.client.onDone(200, '');
  const firstDiagnostic = posts.find(item => item.url.endsWith('/diagnostico'));
  firstDiagnostic.client.onDone(200, '');
  now += 1100;
  vm.runInContext('loop()', sandbox);
  const latest = posts.at(-1).body;
  assert.equal(latest.virtualMsNorte, 60);
  assert.equal(latest.postMsNorte, 29);
  assert.equal(latest.virtualMsSur, null);
});
test('La pasarela libera un HTTP virtual bloqueado y continúa consultando la otra parcela',async()=>{
  let now=time;const requests=[];
  class Clock extends Date {constructor(){super(now);}}
  const sandbox=vm.createContext({Date:Clock,Serial:{println(){}},delay(){},HTTPClient:class{
    open(url){requests.push({url,client:this});if(url.includes('20.10'))this.onDone(0,'');}stop(){}
  },RealHTTPClient:class{postWithHeader(){this.onDone(200,'');}}});
  vm.runInContext(await fs.readFile(path.join(__dirname,'../packet-tracer/pasarela.js'),'utf8')+'\nsetup();loop();',sandbox);
  now+=2500;vm.runInContext('loop()',sandbox);
  assert.equal(requests.filter(r=>r.url.includes('10.40.10.10')).length,1);
  now+=5000;vm.runInContext('loop()',sandbox);
  assert.equal(requests.filter(r=>r.url.includes('10.40.10.10')).length,2);
  assert.equal(requests.filter(r=>r.url.includes('10.40.20.10')).length,3);
});
test('Los eventos del controlador usan la misma cola SQL sin generar lecturas de suelo ficticias',async()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'rg-events-'));const statements=[];
  const pool={async connect(){return {async query(q){statements.push(q);},release(){}};},async end(){}};
  const service=create({root,pool,interval:60000});
  await service.recordEvents('tacna-centro','controller-test',[{id:1,title:'Válvula S1 cerrada',detail:'Caudal bajo',minute:380,kind:'alarm'}]);
  await service.flush();assert.equal(service.status().pending,0);
  assert.equal(statements.filter(q=>q.includes('INSERT INTO fact_eventos_alertas')).length,1);
  assert.equal(statements.filter(q=>q.includes('INSERT INTO fact_lecturas_suelo')).length,0);
  await service.close();
});

test('Power BI conserva un enlace seguro y rechaza publicar o guardar destinos externos', async () => {
  const { create: createReport } = require('../app/powerbi');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rg-powerbi-'));
  const old = 'aaaaaaaa-0000-1111-2222-bbbbbbbbbbbb';
  const current = 'bbbbbbbb-0000-1111-2222-aaaaaaaaaaaa';
  const fallback = 'https://app.powerbi.com/reportEmbed?reportId=' + old;
  const settings = createReport({ root, fallback });
  try {
    assert.match(await settings.read(), new RegExp(old));
    await assert.rejects(settings.link('https://example.org/reportEmbed?reportId=' + current), RangeError);
    await assert.rejects(settings.link('https://app.powerbi.com/view?r=' + current), RangeError);
    const linked = await settings.link('https://app.powerbi.com/reportEmbed?reportId=' + current
      + '&ctid=' + old + '&pageName=red&extra=' + old);
    assert.match(linked, /autoAuth=true/);
    assert.match(linked, new RegExp('ctid=' + old));
    assert.doesNotMatch(linked, /extra=/);
    assert.equal(await createReport({ root, fallback }).read(), linked);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('LoRaWAN.uplink adjunta rawHex y describeFrame desglosa los 46 bytes incluyendo averías', () => {
  const input = packet({
    sampledAt: time,
    valve: 2,
    soilLayout: 'parcela',
    air: { temperature: -2.5, humidity: 64.5 },
    raw: raw().map((v, i) => (i === 5 ? null : v))
  });
  const event = {
    deviceInfo: { devEui: 'a840410000000001' },
    devAddr: '26011abc',
    fPort: 10,
    fCnt: 7,
    data: Buffer.from(lora.encode(input)).toString('base64'),
    rxInfo: [{ gatewayId: '70b3d57ed006fc00', rssi: -88, snr: 5.5 }],
    txInfo: { frequency: 915200000, modulation: { lora: { spreadingFactor: 7, bandwidth: 125000 } } }
  };
  const parsed = lora.uplink(event, time + 500);
  assert.equal(parsed.rf.fPort, 10);
  assert.equal(parsed.rf.devAddr, '26011abc');
  assert.equal(parsed.rf.rawHex.length, 92);
  const segments = lora.describeFrame(parsed.rf.rawHex);
  assert.equal(segments.length, 8);
  assert.equal(segments[0].bytes, '03');
  assert.match(segments[1].detail, /S2/);
  assert.match(segments[2].detail, /-2\.50/);
  const adc = segments.find(s => s.key === 'adc');
  assert.equal(adc.probes.length, 16);
  assert.equal(adc.probes[5].fault, true);
  assert.equal(adc.probes[5].hex, 'FFFF');
  assert.equal(lora.describeFrame('bad'), null);
});

test('El controlador Node-RED acumula hasta 12 tramas LoRaWAN recientes sin duplicarlas', async () => {
  const source = await fs.readFile(path.join(__dirname, 'controlador-node-red.js'), 'utf8');
  const fn = new Function('msg', 'context', 'global', 'node', source);
  const mem = new Map([
    ['modelo', model],
    ['telemetria', telemetry],
    ['central', {}],
    ['estado', model.create()],
    ['bus', { boot: Date.now(), source: 'wokwi', packet: null, packets: 0, connected: false, frame: 0, ticks: 0, actions: 0, action: null }]
  ]);
  const context = { get: k => mem.get(k), set: (k, v) => mem.set(k, v) };
  const global = { get: () => null };
  const node = { status() {}, error(e) { throw new Error(e); } };
  const baseSec = Math.floor(Date.now() / 1000) - 20;
  for (let i = 0; i < 14; i++) {
    const sampledAt = (baseSec + i) * 1000;
    const payload = lora.uplink({
      deviceInfo: { devEui: 'a840410000000003' },
      devAddr: '01020304',
      fPort: 10,
      fCnt: i,
      data: Buffer.from(lora.encode(packet({ sampledAt }))).toString('base64'),
      rxInfo: [{ gatewayId: '70b3d57ed006fc00', rssi: -105, snr: -4 }],
      txInfo: { frequency: lora.AU915_CHANNELS[i % 8] * 1e6, modulation: { lora: { spreadingFactor: 12, bandwidth: 125000 } } }
    }, sampledAt + 200);
    fn({ topic: 'lorawan', payload }, context, global, node);
  }
  const [, reply] = fn({ topic: 'estado-http', payload: {} }, context, global, node);
  const frames = reply.payload.state.loraFrames;
  assert.equal(frames.length, 12);
  assert.equal(frames[0].rf.fcnt, 13);
  assert.equal(frames[11].rf.fcnt, 2);
  assert.equal(frames[0].rf.rawHex.length, 92);
});

test('E4 con referencias FAO/MIDAGRI y ETc SENAMHI cuantifica ahorro realista y pérdidas evitadas', () => {
  const soilTypes = agro.FARMS['tacna-norte'].soilTypes;
  const soil = soilTypes.map(t => (agro.PROFILES[t].lower + agro.PROFILES[t].upper) / 2);
  for (const crop of Object.keys(model.CROPS)) {
    const grav = model.experiment({ soil, soilTypes, flow: 12, pressure: 1.8, baseline: 'gravedad_peru', crop });
    const gCmp = model.compare(grav);
    assert.equal(grav[0].baseline, 'gravedad_peru');
    assert.equal(grav[0].crop, crop);
    assert.ok(gCmp.savedPct > 45);
    assert.ok(grav[1].excessLiters > grav[0].excessLiters);
    assert.ok(gCmp.excessAvoided > 0);
    assert.ok(gCmp.savedM3HaYear > 0);
    assert.ok(gCmp.bandGain > 0);

    const sup = model.experiment({ soil, soilTypes, flow: 12, pressure: 1.8, baseline: 'superficie_fao', crop });
    assert.ok(model.compare(sup).savedPct > 35);
  }
});

test('E4 con aspersión fija FAO logra ahorro > 20 % y calibrado conserva compatibilidad base', () => {
  const soilTypes = agro.FARMS['tacna-sur'].soilTypes;
  const soil = soilTypes.map(t => (agro.PROFILES[t].lower + agro.PROFILES[t].upper) / 2);
  const sprRes = model.experiment({ soil, soilTypes, flow: 12, pressure: 1.8, baseline: 'aspersion_temporizador', crop: 'oregano_caplina' });
  const sprCmp = model.compare(sprRes);
  assert.ok(sprCmp.savedPct > 20);
  const baseRes = model.experiment();
  assert.deepEqual(baseRes.map(r => r.liters), [3864, 4032]);
  assert.equal(baseRes[0].baseline, 'calibrado');
});

test('mosquittoHash genera formato PBKDF2-SHA512 ($7$) compatible con Mosquitto 2', () => {
  const line = mosquittoHash('nodered', 'clave-prueba-si882');
  const [user, hash] = line.split(':');
  assert.equal(user, 'nodered');
  const parts = hash.split('$');
  assert.equal(parts.length, 5);
  assert.equal(parts[1], '7');
  assert.equal(parts[2], '20000');
  assert.equal(Buffer.from(parts[3], 'base64').length, 12);
  assert.equal(Buffer.from(parts[4], 'base64').length, 64);
});

test('red-sonda analiza tablas del kernel Linux y mide handshake TCP real', async () => {
  const arp = redSonda.parseProcArp('IP address HW type Flags HW address Mask Device\n10.40.0.35 0x1 0x2 02:42:0a:28:00:23 * eth1\n');
  assert.deepEqual(arp, [{ ip: '10.40.0.35', hwType: '0x1', flags: '0x2', mac: '02:42:0a:28:00:23', device: 'eth1' }]);

  const routes = redSonda.parseProcRoute('Iface Destination Gateway Flags RefCnt Use Metric Mask MTU Window IRTT\neth0 0000280A 00000000 0001 0 0 0 F0FFFFFF 0 0 0\n');
  assert.equal(routes[0].destination, '10.40.0.0');
  assert.equal(routes[0].mask, '255.255.255.240');

  const sockets = redSonda.parseProcSockets('sl local_address rem_address st\n0: 2400280A:0758 00000000:0000 0A\n1: 2400280A:A100 2300280A:075B 01\n', 'tcp');
  assert.deepEqual(sockets.listenPorts, [1880]);
  assert.equal(sockets.establishedCount, 1);

  const server = net.createServer(sock => sock.end());
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const okRes = await redSonda.tcpProbe('127.0.0.1', port, 1000);
    assert.equal(okRes.ok, true);
    assert.ok(okRes.latencyMs >= 0);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
  const failRes = await redSonda.tcpProbe('127.0.0.1', port, 500);
  assert.equal(failRes.ok, false);
});

test('La cola SQL persiste sondas de línea base en fact_linea_base_red', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rg-sql-net-'));
  const statements = [];
  const pool = { async connect() { return { async query(q) { statements.push(q); }, release() {} }; }, async end() {} };
  const service = create({ root, pool, interval: 60000 });
  await service.recordBaseline(time, [
    { service: 'Mosquitto MQTT', zone: 'Core', proto: 'TCP', port: 1883, ip: '10.40.0.35', ok: true, latencyMs: 1.5, detail: 'OK' }
  ]);
  await service.flush();
  assert.equal(service.status().pending, 0);
  assert.equal(statements.filter(q => q.includes('INSERT INTO fact_linea_base_red')).length, 1);
  assert.ok(statements.includes('COMMIT'));
  await service.close();
});

test('computeEui64 y normalizeIpv6 derivan correctamente Link-Local fe80:: desde MAC', () => {
  const res = redSonda.computeEui64('7a:3f:82:5e:7f:a5');
  assert.equal(res.firstByteBefore, '7a');
  assert.equal(res.firstByteAfter, '78');
  assert.equal(res.canonicalLla, 'fe80::783f:82ff:fe5e:7fa5');
  assert.equal(redSonda.normalizeIpv6('FE80:0000:0000:0000:783f:82ff:fe5e:7fa5%eth0'), 'fe80::783f:82ff:fe5e:7fa5');
});

test('auditMqttAaa valida protocolo binario MQTT v5.0 sin exponer contraseñas', async () => {
  const readStr = (buf, pos) => {
    const len = buf.readUInt16BE(pos);
    return { value: buf.subarray(pos + 2, pos + 2 + len).toString('utf8'), next: pos + 2 + len };
  };
  const secret = 'secret-test-si882';
  const server = net.createServer(sock => {
    let buf = Buffer.alloc(0);
    sock.on('data', chunk => {
      buf = Buffer.concat([buf, chunk]);
      while (true) {
        const pkt = redSonda.parseMqtt5Packet(buf);
        if (!pkt) break;
        buf = buf.subarray(pkt.totalLength);
        if (pkt.packetType === 1) {
          const proto = readStr(pkt.body, 0);
          const flags = pkt.body[proto.next + 1];
          const props = redSonda.decodeMqttVarInt(pkt.body, proto.next + 4);
          let pos = proto.next + 4 + props.bytesRead + props.value;
          pos = readStr(pkt.body, pos).next; // clientId
          let user = null;
          let pass = null;
          if (flags & 0x80) { const r = readStr(pkt.body, pos); user = r.value; pos = r.next; }
          if (flags & 0x40) { const r = readStr(pkt.body, pos); pass = r.value; pos = r.next; }
          const rc = !user || !pass ? 0x87 : (user === 'nodered' && pass === secret ? 0x00 : 0x86);
          sock.write(Buffer.from([0x20, 0x03, 0x00, rc, 0x00]));
        } else if (pkt.packetType === 3) {
          const topic = readStr(pkt.body, 0);
          const pidHi = pkt.body[topic.next];
          const pidLo = pkt.body[topic.next + 1];
          sock.write(Buffer.from([0x40, 0x04, pidHi, pidLo, 0x87, 0x00]));
        } else if (pkt.packetType === 8) {
          const pidHi = pkt.body[0];
          const pidLo = pkt.body[1];
          const props = redSonda.decodeMqttVarInt(pkt.body, 2);
          const topic = readStr(pkt.body, 2 + props.bytesRead + props.value).value;
          const rc = topic.startsWith('application/') ? 0x01 : 0x87;
          sock.write(Buffer.from([0x90, 0x04, pidHi, pidLo, 0x00, rc]));
        } else if (pkt.packetType === 14) {
          sock.end();
        }
      }
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const result = await redSonda.auditMqttAaa({
      host: '127.0.0.1', port, username: 'nodered', password: secret, timeoutMs: 2000
    });
    assert.equal(result.allPassed, true);
    assert.equal(result.steps.length, 4);
    assert.equal(result.steps[0].reasonCode, 0x87);
    assert.equal(result.steps[1].reasonCode, 0x86);
    assert.equal(result.steps[2].reasonCode, 0x87);
    assert.equal(result.steps[3].passed, true);
    assert.equal(result.steps[3].reasonCode, 0x87);
    assert.equal(JSON.stringify(result).includes(secret), false);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('queryDns valida allowlist y baselineHistory consulta resumen SQL', async () => {
  await assert.rejects(() => redSonda.queryDns({ dnsServer: '127.0.0.1', host: 'evil.example' }), RangeError);
  await assert.rejects(() => redSonda.queryDns({ dnsServer: '127.0.0.1', host: 'db', record: 'AXFR' }), RangeError);
  const sonda = redSonda.create({ dnsServer: null, interval: 0 });
  await assert.rejects(() => sonda.runTest('desconocido'), RangeError);
  sonda.close();

  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rg-sql-hist-'));
  const pool = {
    async connect() {
      return {
        async query(sql) {
          if (sql.includes('GROUP BY')) return { rows: [{ servicio: 'Mosquitto', muestras: 4, exitosas: 4, avg_ms: 12.5, min_ms: 10, max_ms: 15 }] };
          if (sql.includes('ORDER BY ts DESC')) return { rows: [{ ts: new Date().toISOString(), servicio: 'Mosquitto', alcanzable: true, latencia_ms: 12.5 }] };
          if (sql.includes('fact_linea_base_red) AS linea_base')) return { rows: [{ linea_base: 14, lorawan: 6, suelo: 96, hidraulica: 6, eventos: 2 }] };
          if (sql.includes('timescaledb_information.hypertables')) return { rows: [{ hypertable_name: 'fact_linea_base_red', num_chunks: 1 }] };
          return { rows: [] };
        },
        release() {}
      };
    },
    async end() {}
  };
  const service = create({ root, pool, interval: 60000 });
  const hist = await service.baselineHistory(15);
  assert.equal(hist.connected, true);
  assert.equal(hist.totals.linea_base, 14);
  assert.equal(hist.summary[0].muestras, 4);
  assert.equal(hist.hypertables[0].num_chunks, 1);
  await service.close();
});

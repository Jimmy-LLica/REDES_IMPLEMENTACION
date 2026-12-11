'use strict';

(() => {
  const find = (id) => document.getElementById(id);
  const format = (value, digits = 0) => value.toLocaleString('es-ES', {
    minimumFractionDigits: digits, maximumFractionDigits: digits
  });
  const icon = (name) => `<svg aria-hidden="true"><use href="#i-${name}"/></svg>`;
  const escape = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  function coverageSvg(sensors) {
    if (!sensors) return '<p class="sensor-note">v2 · Una lectura por sector; sin matriz de 4 sondas.</p>';
    return '<svg class="coverage-map" viewBox="0 0 100 100" role="img" aria-label="Cobertura geométrica de cuatro sondas">'
      + '<rect width="100" height="100" fill="#f1f5ed"/>'
      + sensors.map(s => '<circle cx="' + s.x * 10 + '" cy="' + s.y * 10 + '" r="35.4" fill="' + (s.valid ? '#31816325' : '#d8502025') + '" stroke="' + (s.valid ? '#318163' : '#d85020') + '"/>'
        + '<circle cx="' + s.x * 10 + '" cy="' + s.y * 10 + '" r="2.5" fill="' + (s.valid ? '#24734d' : '#bb3929') + '"/>').join('') + '</svg>';
  }
  const set = (id, value) => {
    const element = find(id);
    if (element.textContent !== value) element.textContent = value;
  };
  const serverMode = document.documentElement.dataset.runtime === 'node-red';
  const eventIcons = { info: 'info', water: 'water', warning: 'wifi', alarm: 'alert', success: 'check' };
  let state = RiegoGuard.create();
  let current;
  let eventSignature = '';
  let results;
  let experimentInput;
  let activeView = 'network';
  const observations = [];
  let scene;
  let lastGood = -Infinity;
  let polling = false;
  let busy = false;
  const viewIds = ['network', 'simulation', 'parcel3d', 'integration', 'central', 'experiment', 'report'];
  const webPortal = serverMode && location.protocol === 'https:';
  const actionLabels = {
    start: 'Iniciar riego', next: 'Siguiente turno', stop: 'Detener riego', reset: 'Reiniciar',
    mode: 'Cambiar estrategia', fault: 'Cambiar condición', online: 'Cambiar enlace de eventos', source: 'Cambiar fuente'
  };

  const sectors = RiegoGuard.snapshot(state).sectors.map(({ id, area }) => {
    const element = document.createElement('article');
    element.className = 'sector';
    element.dataset.sector = id;
    element.innerHTML = `
      <div class="sector-body">
        <div class="sector-head"><span class="sector-id">${icon('leaf')} ${id}</span><span class="sector-area">${area} m²</span></div>
        <div class="sector-reading"><strong></strong><span>Humedad</span></div>
        <div class="moisture-meter" role="meter" aria-label="Humedad de ${id}" aria-valuemin="0" aria-valuemax="100"><span class="fill"></span></div>
      </div>
      <div class="valve"><span>Válvula</span><span class="valve-state"><i></i><b></b></span></div>`;
    const sensorInfo = document.createElement('div');
    sensorInfo.className = 'sector-sensors';
    element.append(sensorInfo);
    find('parcel').append(element);
    return {
      element, value: element.querySelector('.sector-reading strong'), meter: element.querySelector('.moisture-meter'),
      fill: element.querySelector('.fill'), valve: element.querySelector('.valve-state b'), sensorInfo
    };
  });
  const sceneSectors = sectors.map(({ element }) => {
    const item = document.createElement('li');
    item.innerHTML = '<b></b><div><strong></strong><small></small></div><div class="scene-sector-reading"><span></span><span class="valve-text"></span></div>';
    item.querySelector('b').textContent = element.dataset.sector;
    find('scene-sectors').append(item);
    return { item, profile: item.querySelector('strong'), parameters: item.querySelector('small'),
      humidity: item.querySelector('.scene-sector-reading span'), valve: item.querySelector('.valve-text') };
  });

  const live = () => !serverMode || performance.now() - lastGood < 3500;
  const waitingForEsp = (data) => data.transport?.source === 'wokwi' && !data.transport.connected;

  function applySnapshot(next) {
    if (!next?.transport) throw new Error('La respuesta de Node-RED no incluye el estado del flujo.');
    lastGood = performance.now();
    if (next.transport.boot !== current?.transport?.boot || next.transport.frame >= current.transport.frame) render(next);
  }

  function reportError(message = '') {
    set('command-feedback', message);
    find('command-feedback').hidden = !message;
  }

  async function refresh() {
    if (polling || busy) return;
    polling = true;
    try {
      const response = await fetch('/riegoguard/estado', { cache: 'no-store', signal: AbortSignal.timeout(1600) });
      if (!response.ok) throw new Error();
      const payload = await response.json();
      if (payload.version !== 6) throw new Error('Versión del flujo incompatible. Reinicia Node-RED con los archivos actualizados.');
      const release = payload.release;
      if (/^[a-f0-9]{40}$/.test(release || '')) {
        set('portal-release', 'Versión ' + release.slice(0, 8));
        find('portal-release').title = release;
      }
      applySnapshot(payload.state);
    } catch {
      render(current);
    } finally {
      polling = false;
    }
  }

  async function send(topic, value) {
    if (!serverMode) {
      state = RiegoGuard.dispatch(state, topic, value);
      render(RiegoGuard.snapshot(state));
      return;
    }
    if (busy || !live()) return;
    busy = true;
    reportError();
    renderControls(current);
    try {
      const response = await fetch('/riegoguard/orden', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ topic, value }),
        cache: 'no-store', signal: AbortSignal.timeout(2500)
      });
      const payload = await response.json();
      if (payload.state) applySnapshot(payload.state);
      if (!response.ok || !payload.ok) reportError(payload.error || 'Node-RED rechazó la orden.');
    } catch {
      reportError('No llegó confirmación de Node-RED. Comprueba que el iniciador siga abierto.');
    } finally {
      busy = false;
      render(current);
    }
  }

  function toggleTurn() {
    const readyForNext = current.active === null && !(current.measured && current.mode === 'auto');
    send(current.running ? readyForNext ? 'next' : 'stop' : 'start');
  }

  function showPowerBi(embedUrl) {
    const frame = find('report-frame');
    frame.src = embedUrl;
    frame.hidden = false;


    find('report-status').hidden = true;
  }

  async function linkPowerBi(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('button');
    button.disabled = true;
    set('report-feedback', 'Guardando…');
    try {
      const response = await fetch('/riegoguard/powerbi', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ embedUrl: find('report-url').value.trim() }),
        cache: 'no-store', signal: AbortSignal.timeout(5000)
      });
      const data = await response.json();
      if (!response.ok || !data.embedUrl) throw new Error(data.error || 'No se pudo vincular.');
      showPowerBi(data.embedUrl);
      form.reset();
      set('report-feedback', 'Informe vinculado.');
    } catch (error) {
      set('report-feedback', error.message);
    } finally {
      button.disabled = false;
    }
  }

  async function loadPowerBi() {
    const frame = find('report-frame');
    if (frame.getAttribute('src')) return;
    set('report-status', 'Cargando informe…');
    try {
      const response = await fetch('/riegoguard/powerbi', { cache: 'no-store', signal: AbortSignal.timeout(5000) });
      if (!response.ok) throw new Error('No se pudo consultar el informe.');
      const { embedUrl } = await response.json();
      if (frame.getAttribute('src')) return;
      if (!embedUrl) {
        set('report-status', 'Pega un enlace de Power BI Service para mostrar también ese informe.');
        return;
      }
      showPowerBi(embedUrl);
    } catch {
      set('report-status', 'No se pudo cargar la configuración del informe. Vuelve a abrir esta vista.');
    }
  }

  function showView(view) {
    activeView = view;
    for (const id of viewIds) find(id).hidden = id !== view;
    document.querySelectorAll('[data-view]').forEach((item) => {
      const active = item.dataset.view === view;
      item.classList.toggle('current', active);
      if (active) item.setAttribute('aria-current', 'page');
      else item.removeAttribute('aria-current');
    });
    if (view === 'parcel3d' && !scene) {
      scene = Parcela3D.create(find('scene'), {
        in: find('zoom-in'), out: find('zoom-out'), reset: find('camera-reset')
      });
    }
    scene?.visibility(view === 'parcel3d');
    if (view === 'report') graphs.refresh();
    if (location.protocol !== 'file:') {
      const url = new URL(location.href);
      url.searchParams.set('view', view);
      history.replaceState(null, '', url);
    }
    render(current);
    if (view === 'experiment') {
      if (!results) captureExperiment();
      else drawE4Chart();
    }
    window.scrollTo(0, 0);
  }

  function registerControls() {
    find('mode').addEventListener('change', (event) => send('mode', event.target.value));
    find('fault').addEventListener('change', (event) => send('fault', event.target.value));
    find('scene-fault').addEventListener('change', (event) => send('fault', event.target.value));
    find('offline').addEventListener('change', (event) => send('online', !event.target.checked));
    find('reset').addEventListener('click', () => send('reset'));
    find('source').addEventListener('change', (event) => send('source', event.target.value));
    find('start').addEventListener('click', toggleTurn);
    find('scene-start').addEventListener('click', toggleTurn);
    find('pause').addEventListener('click', () => send('stop'));
    find('scene-pause').addEventListener('click', () => send('stop'));
    find('scene-controls').addEventListener('click', () => showView('simulation'));
    find('scene-farm').addEventListener('change', () => renderScene(current));
    find('report-link-form').addEventListener('submit', linkPowerBi);
    find('report-link-settings').hidden = !serverMode;
    const externalReport = find('report-powerbi');
    externalReport.hidden = !serverMode;
    externalReport.addEventListener('toggle', () => { if (externalReport.open) loadPowerBi(); });
    find('network-capture').addEventListener('click', captureNetwork);
    find('network-export').addEventListener('click', exportNetwork);
    find('baseline-refresh').addEventListener('click', () => loadBaseline(true));
    document.querySelectorAll('[data-lab-tab]').forEach(tab =>
      tab.addEventListener('click', () => switchLabTab(tab.dataset.labTab))
    );
    document.querySelectorAll('[data-lab-run]').forEach(btn =>
      btn.addEventListener('click', () => runSi882Test(btn.dataset.labRun))
    );
    find('lab-run-all')?.addEventListener('click', runAllSi882Tests);
    find('dns-host')?.addEventListener('change', () => {
      if (activeLabTab === 'dns' && labResults.dns) runSi882Test('dns');
    });
    find('dns-record')?.addEventListener('change', () => {
      if (activeLabTab === 'dns' && labResults.dns) runSi882Test('dns');
    });
    const showAirtime = () => set('lab-toa', format(LoRaWAN.airtime(59, Number(find('lab-sf').value)), 1) + ' ms en aire');
    find('lab-sf').addEventListener('change', showAirtime);
    showAirtime();
    document.querySelectorAll('[data-view]').forEach((button) =>
      button.addEventListener('click', () => showView(button.dataset.view))
    );
    find('central-download').addEventListener('click', () => {
      const header = 'parcela,origen,estado,muestras_suelo,porcentaje_en_banda,litros_estimados\n';
      const rows = (current.central || []).map((area) => [
        area.name, area.source, area.online ? 'vigente' : 'sin datos vigentes',
        area.samples, area.band?.toFixed(2) ?? '', area.liters.toFixed(3)
      ].join(','));
      download('central-riego.csv', header + rows.join('\n') + '\n');
    });
    find('download').addEventListener('click', () => {
      if (results) download('resultados-E4.csv', RiegoGuard.csv(results, experimentInput));
    });
    find('e4-run').addEventListener('click', captureExperiment);
    find('e4-farm').addEventListener('change', captureExperiment);
    find('e4-crop').addEventListener('change', captureExperiment);
    find('e4-baseline').addEventListener('change', captureExperiment);
    if (typeof window !== 'undefined') {
      window.addEventListener('resize', () => {
        if (activeView === 'experiment' && results) drawE4Chart();
      });
    }
  }

  function download(name, content) {
    const link = document.createElement('a');
    const url = URL.createObjectURL(new Blob(['\uFEFF', content], { type: 'text/csv;charset=utf-8' }));
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function renderMetrics(data) {
    find('connection').className = 'pill ' + (data.online ? 'online' : 'offline');
    set('connection-label', data.online ? 'En línea' : 'Sin conexión');
    set('clock', `Día ${data.day} · ${data.time}`);
    set('flow', live() ? format(data.flow, 1) : '—');
    set('pressure', live() ? format(data.pressure, 1) : '—');
    for (const [id, unit, low] of [['flow', 'L/min', RiegoGuard.CONFIG.minFlow], ['pressure', 'bar', RiegoGuard.CONFIG.minPressure]]) {
      const tripped = data.lock?.[id] < low;
      find(id + '-caption').classList.toggle('sample-alarm', tripped);
      set(id + '-caption', tripped
        ? 'Al cierre: ' + format(data.lock[id], 1) + ' ' + unit
        : waitingForEsp(data) || !live() ? 'Sin lectura disponible' : 'Disponible: ' + format(data.supply[id], 1) + ' ' + unit);
    }
    set('active', live() ? data.active === null ? '0' : '1' : '—');
    set('total', format(data.total));
    set('soil-band-label', data.sectors.some(s => s.type) ? data.sectors.map(s => s.id + ' ' + s.lower + '–' + s.upper + ' %').join(' · ') : '35–45 %');
    data.sectors.forEach((sector, index) => {
      const view = sectors[index];
      view.element.classList.toggle('is-open', live() && sector.open);
      view.element.classList.toggle('is-dry', sector.below && !sector.open);
      view.element.classList.toggle('is-wet', sector.above);
      const valid = live() && sector.valid;
      const moisture = valid ? format(sector.moisture, data.measured ? 2 : 1) + ' %' : '—';
      view.value.textContent = moisture;
      view.meter.setAttribute('aria-valuenow', valid ? sector.moisture : 0);
      view.meter.setAttribute('aria-valuetext', valid ? moisture : 'Sin lectura válida');
      view.fill.style.width = (valid ? sector.moisture : 0) + '%';
      view.valve.textContent = valid ? sector.open ? 'Abierta' : 'Cerrada' : 'Sin lectura';
      const signature = JSON.stringify([sector.type, sector.coverage, sector.sensors?.map(s => s.valid)]);
      if (view.sensorInfo.dataset.signature !== signature) {
        view.sensorInfo.dataset.signature = signature;
        view.sensorInfo.innerHTML = '<p class="sensor-note">' + (sector.type ? escape(Agronomia.PROFILES[sector.type].name) : 'Ensayo legado')
          + ' · banda ' + sector.lower + '–' + sector.upper + ' %'
          + (sector.coverage == null ? '' : ' · cobertura geométrica ' + sector.coverage + ' %') + '</p>' + coverageSvg(sector.sensors);
      }
    });
  }

  function renderControls(data) {
    find('mode').value = data.mode;
    find('fault').value = data.fault;
    find('scene-fault').value = data.fault;
    find('offline').checked = !data.online;
    for (const id of ['mode', 'fault', 'scene-fault', 'offline', 'reset', 'pause', 'scene-pause']) find(id).disabled = busy || !live();
    const waiting = waitingForEsp(data);
    const irrigating = data.active !== null;
    const waitingSoil = data.running && !irrigating && data.measured && data.mode === 'auto';
    const nextTurn = data.running && !irrigating && !waitingSoil;
    find('pause').hidden = find('scene-pause').hidden = !nextTurn;
    for (const id of ['start', 'scene-start']) {
      find(id).disabled = Boolean(busy || !live() || !data.canRearm || waiting);
      find(id + '-icon').setAttribute('href', irrigating || waitingSoil ? '#i-stop' : '#i-play');
      set(id + '-label', irrigating || waitingSoil ? 'Detener riego' : nextTurn ? 'Siguiente turno' : data.lock ? 'Rearmar e iniciar' : 'Iniciar riego');
    }

    let note = { title: 'Sistema en espera', detail: 'Inicia el riego para activar el controlador.', icon: 'info' };
    if (data.running) {
      const detail = data.nextMinutes > 0
        ? `Todas las válvulas están cerradas. Pulsa Siguiente turno para avanzar ${data.nextMinutes} min virtuales.`
        : 'El próximo sector está listo. Pulsa Siguiente turno para abrir su válvula.';
      note = { title: 'Turno completado', detail, icon: 'activity' };
    }
    if (waitingSoil) note = { title: 'Esperando un sector seco', detail: 'El próximo turno se abre al recibir humedad válida bajo el umbral propio del sector: '
      + data.sectors.map(s => s.id + ' ≤ ' + s.lower + ' %').join(' · '), icon: 'activity' };
    if (data.active !== null) {
      note = { title: `Regando sector ${data.sectors[data.active].id}`, detail: `${format(data.flow, 1)} L/min · ${format(data.pressure, 1)} bar con la válvula abierta.`, icon: 'water' };
    }
    if (irrigating && (data.flow < RiegoGuard.CONFIG.minFlow || data.pressure < RiegoGuard.CONFIG.minPressure)) {
      note = { title: 'Verificando la conducción', detail: `Lectura fuera de rango · ${format(data.flow, 1)} L/min · ${format(data.pressure, 1)} bar.`, icon: 'alert', kind: 'warning' };
    }
    if (data.online && data.events[0]?.title === 'Conexión restablecida') {
      note = { title: 'Conexión restablecida', detail: `Eventos recuperados: ${data.lastSync.count}.`, icon: 'check' };
    }
    if (!data.online) {
      note = { title: 'Control local disponible', detail: 'Los eventos se guardan en cola hasta restablecer la conexión.', icon: 'wifi', kind: 'warning' };
    }
    if (data.lock) {
      note = {
        title: `Cierre de seguridad · ${data.lock.sector}`,
        detail: data.lock.reason + (data.canRearm ? ' Pulsa Rearmar e iniciar.' : ' Restablece caudal y presión normales para rearmar.'),
        icon: 'alert', kind: 'alarm'
      };
    }
    if (waiting) {
      note = { title: 'ESP32 desconectado', detail: 'En Enlace ESP32, elige Simulador interno para probar el riego mientras restableces Wokwi.', icon: 'wifi', kind: 'warning' };
    }
    if (!live()) {
      note = { title: 'Esperando a Node-RED', detail: 'Los controles se habilitan al recibir una trama. Comprueba que el iniciador esté abierto.', icon: 'wifi', kind: 'warning' };
    }
    for (const [box, prefix] of [['status-note', 'note'], ['scene-status', 'scene-status']]) {
      find(box).className = 'status-note ' + (note.kind || '');
      find(prefix + '-icon').setAttribute('href', '#i-' + note.icon);
      set(prefix + '-title', note.title);
      set(prefix + '-detail', note.detail);
    }
  }

  function renderScene(data) {
    const farmId = find('scene-farm').value;
    const farm = Agronomia.FARMS[farmId];
    const remote = farmId !== 'tacna-centro';
    const area = remote ? data.central?.find(a => a.id === farmId) : null;
    if (remote) {
      const packet = area?.last;
      const online = live() && area?.online;
      data = { ...data, active: online && packet.valve > 0 ? packet.valve - 1 : null,
        flow: online ? packet.flow : 0, pressure: online ? packet.pressure : 0, measured: true,
        lock: null, lastSample: null, supply: { flow: online ? packet.flow : 0, pressure: online ? packet.pressure : 0 },
        sectors: [0, 1, 2, 3].map(i => ({ id: 'S' + (i + 1), moisture: packet?.soil[i] ?? 0,
          type: online ? packet.sectors?.[i]?.type : null,
          sensors: online ? packet.sectors?.[i]?.sensors : null, open: online && packet.valve === i + 1,
          valid: online && packet?.soil[i] != null })) };
    }
    const profileLive = live() && (remote ? area?.online : !waitingForEsp(data));
    const profiles = data.sectors.map((sector, index) => (profileLive && sector.type) || farm.soilTypes[index]);
    scene?.setState(live() ? { ...data, profiles } : {
      ...data, profiles, active: null, flow: 0, pressure: 0, sectors: data.sectors.map((sector) => ({ ...sector, open: false }))
    });
    if (activeView !== 'parcel3d') return;
    set('scene-name', farm.name + ' · 400 m²');
    set('scene-profile-note', profileLive && data.sectors.every(sector => sector.type)
      ? 'Perfiles aplicados a la telemetría vigente.'
      : 'Perfiles de diseño. Las lecturas dependen de la fuente activa.');
    set('clock3d', remote ? (area?.last ? 'Muestra · ' + new Date(area.last.sampledAt).toLocaleTimeString('es-PE') : 'Sin muestra')
      : 'Día ' + data.day + ' · ' + data.time);
    set('scene-source', remote ? farm.name + ' · ' + (profileLive ? sourceNames[area.source] : 'Sin datos vigentes')
      : data.transport?.source === 'wokwi' ? 'Tacna Centro · Wokwi' : 'Tacna Centro · simulador interno');
    find('scene-start').hidden = remote;
    if (remote) find('scene-pause').hidden = true;
    find('scene-fault').disabled = remote;
    find('scene-controls').hidden = remote;
    if (remote) {
      set('scene-status-title', !area?.online ? 'Sin telemetría vigente' : data.active === null ? 'Nodo autónomo en espera' : 'Riego remoto · S' + (data.active + 1));
      set('scene-status-detail', !area?.online ? 'Espera una muestra nueva de esta parcela para comprobar su estado actual.'
        : 'La válvula y la hidráulica corresponden a la telemetría del nodo. El control de esta parcela se ejecuta en el simulador remoto.');
      find('scene-status-icon').setAttribute('href', '#i-' + (!area?.online ? 'wifi' : data.active === null ? 'activity' : 'water'));
    }
    set('scene-flow', live() && (!remote || area?.online) ? format(data.flow, 1) : '—');
    set('scene-pressure', live() && (!remote || area?.online) ? format(data.pressure, 1) : '—');
    const spraying = live() && data.active !== null && data.flow > 0 && data.pressure > 0;
    find('scene-spray').hidden = !spraying;
    if (spraying) set('scene-spray-label', data.sectors[data.active].id + ' · Aspersores activos');
    const sample = data.lastSample;
    find('scene-sample').classList.toggle('sample-alarm', Boolean(data.lock));
    let sampleLabel = `Disponible · ${format(data.supply.flow, 1)} L/min · ${format(data.supply.pressure, 1)} bar`;
    if (!live() || (!remote && waitingForEsp(data)) || (remote && !area?.online)) sampleLabel = 'Sin lectura disponible.';
    else if (data.active !== null) sampleLabel = 'Mínimos de protección · 7 L/min y 1,2 bar';
    else if (sample) sampleLabel = `Última lectura ${sample.sector} · ${format(sample.flow, 1)} L/min · ${format(sample.pressure, 1)} bar`;
    set('scene-sample', sampleLabel);
    data.sectors.forEach((sector, index) => {
      const view = sceneSectors[index];
      const profile = Agronomia.PROFILES[profiles[index]];
      view.item.dataset.soil = profiles[index];
      view.profile.textContent = profile.name;
      view.parameters.textContent = 'Banda ' + profile.lower + '–' + profile.upper + ' % · CC ' + profile.cc + ' % · PMP ' + profile.pmp + ' %';
      view.item.classList.toggle('is-open', live() && sector.open);
      const valid = live() && sector.valid;
      view.humidity.textContent = valid ? format(sector.moisture, data.measured ? 2 : 1) + ' %' : '—';
      view.valve.textContent = valid ? sector.open ? 'Abierta' : 'Cerrada' : 'Sin lectura';
    });
  }

  function renderTransport(data) {
    const transport = data.transport;
    const packet = live() && transport?.connected ? transport.packet : null;
    const active = serverMode && live() && Boolean(transport?.nodeRed);
    set('runtime-title', active ? 'Flujo activo · Node-RED' : serverMode ? 'Esperando a Node-RED' : 'Simulador interno');
    set('runtime-caption', active ? 'Trama ' + format(transport.frame) : serverMode ? 'Esperando estado' : 'Modo autónomo');
    find('runtime-pill').className = 'pill ' + (active ? 'online' : serverMode ? 'offline' : 'neutral');
    set('runtime-pill-label', active ? 'Node-RED activo' : serverMode ? 'Sin respuesta del flujo' : 'Simulador interno');
    find('source').disabled = !active || busy;
    find('source').value = transport?.source || (serverMode ? 'wokwi' : 'local');
    find('local-hint').hidden = serverMode;
    find('external-hint').hidden = !serverMode;
    find('integration-links').hidden = !serverMode;
    find('esp-pill').className = 'pill ' + (packet ? 'online' : transport?.source === 'wokwi' ? 'offline' : 'neutral');
    set('esp-status', packet ? 'ESP32 conectado' : 'Sin telemetría ESP32');
    set('link-subtitle', active ? 'Flujo de Node-RED activo' : 'Demo en navegador');
    set('external-hint-title', packet ? 'Recepción confirmada' : 'Esperando telemetría');
    let linkDetail = 'Abre la carpeta wokwi en VS Code y arranca el ESP32.';
    if (packet) linkDetail = transport.source === 'wokwi'
      ? 'La perilla fija la humedad al moverla. El suelo modelado después cambia con el riego confirmado y el secado.'
      : 'Selecciona ESP32 externo para usar las lecturas y accionar los LEDs de válvula.';
    set('external-hint-detail', linkDetail);
    const valve = (number) => number === 0 ? 'Todas cerradas' : 'S' + number;
    set('frame-count', active ? format(transport.frame) : '—');
    set('tick-count', active ? format(transport.ticks) : '—');
    set('esp-count', active ? format(transport.packets) : '—');
    set('esp-last', packet ? '#' + format(packet.seq) : '—');
    set('desired-valve', active ? valve(transport.desired) : '—');
    set('actual-valve', packet ? valve(packet.valve) : '—');
    set('esp-flow', packet ? format(packet.flow, 1) + ' L/min' : '—');
    set('esp-pressure', packet ? format(packet.pressure, 1) + ' bar' : '—');
    set('esp-temperature', packet?.air.temperature != null ? format(packet.air.temperature, 1) + ' °C' : '—');
    set('esp-air-humidity', packet?.air.humidity != null ? format(packet.air.humidity, 1) + ' %' : '—');
    const soilText = (values, digits) => values.map((value) => value === null ? '—' : format(value, digits) + ' %').join(' / ');
    set('esp-knobs', packet ? soilText(packet.soil, 1) : '—');
    set('esp-soil', packet && data.measured ? soilText(data.sectors.map((sector) => sector.valid ? sector.moisture : null), 2) : '—');
    set('action-count', active ? format(transport.actions) : '—');
    set('last-action', active ? (actionLabels[transport.action] || 'En espera') : '—');
    if (activeView === 'integration') observability.sensors(data);
  }

  function renderCentral(data) {
    if (activeView !== 'central') return;
    const areas = data.central || Telemetria.summary({}, 0);
    const connected = serverMode && live();
    set('central-online', areas.filter((area) => connected && area.online).length + ' / ' + areas.length);
    set('central-samples', format(areas.reduce((sum, area) => sum + area.samples, 0)));
    set('central-volume', format(areas.reduce((sum, area) => sum + area.liters, 0), 1));
    find('central-download').disabled = !connected;
    set('central-note', connected
      ? 'Las tarjetas muestran la última telemetría recibida. La banda usa muestras válidas y el volumen se estima entre muestras con la misma válvula abierta. Los datos vencidos quedan como históricos.'
      : 'Abre el panel desde Node-RED y espera la conexión para recibir muestras de Wokwi y Packet Tracer.');
    const packetTracer = data.packetTracer;
    const radioCount = areas.filter(a => connected && a.online && a.last?.source === 'lorawan').length;
    const ospf = observability.ospfState();
    const mqttText = connected ? (mqttNames[data.mqtt?.state] || 'MQTT en espera') : 'sin sesión activa';
    const ospfText = ospf.allReachable
      ? (ospf.backupInUse ? 'OSPF en ruta de respaldo (Norte ' + ospf.norte.rttMs + ' ms)' : 'OSPF convergido en ruta primaria')
      : 'OSPF con corte activo';
    set('packet-status', connected
      ? 'LoRaWAN: ' + radioCount + '/3 parcelas con uplinks vigentes · ' + mqttText + ' · Red troncal IPv4: ' + ospfText
        + (packetTracer?.online ? ' · Pasarela externa también en línea.' : '.')
      : 'Abre la central desde Node-RED para comprobar la telemetría en vivo.');
    const reading = (value, unit) => value == null ? '—' : format(value, 1) + unit;
    find('farm-grid').innerHTML = areas.map((area) => {
      const currentData = connected && area.online;
      const status = currentData ? 'Vigente' : area.last ? 'Vencida' : 'Sin datos';
      const source = area.source === 'wokwi' ? 'ESP32 · Wokwi' : area.source === 'lorawan' ? 'LoRaWAN · ChirpStack · MQTT' : 'Red · Packet Tracer';
      const soil = (area.last?.soil || [null, null, null, null]).map((value, index) =>
        '<span><b>S' + (index + 1) + '</b>' + reading(value, ' %') + '</span>'
      ).join('');
      const modeled = currentData && area.source === 'wokwi' && data.measured
        ? '<p class="farm-age">Suelo modelado S1–S4: ' + data.sectors.map((sector) => sector.valid ? format(sector.moisture, 2) + ' %' : '—').join(' · ') + '</p>'
        : '';
      const coverage = area.last?.sectors ? area.last.sectors.map(s => '<div class="farm-sensor-sector"><b>' + s.id + ' · ' + escape(s.name)
        + '</b><span>Banda ' + s.lower + '–' + s.upper + ' % · ' + s.sensors.filter(p => p.valid).length + '/4 sondas · cobertura ' + s.coverage + ' %'
        + (s.degraded ? ' · ' + (s.operational ? 'Mantenimiento requerido' : 'Riego inhibido') : '') + '</span>' + coverageSvg(s.sensors) + '</div>').join('') : '';
      const rf = area.last?.rf;
      return `<article class="card farm-card">
        <div class="card-heading"><div><h2>${area.name}</h2><p>${source}</p></div><span class="pill ${currentData ? 'online' : area.last ? 'offline' : 'neutral'}"><i></i>${status}</span></div>
        <div class="farm-moisture" aria-label="Humedad de suelo por sector">${soil}</div>
        ${modeled}
        ${coverage ? '<details><summary>16 sondas y cobertura por sector</summary><div class="farm-sensor-grid">' + coverage + '</div></details>' : ''}
        <dl class="protocol-stats">
          <div><dt>Temperatura</dt><dd>${reading(area.last?.air.temperature, ' °C')}</dd></div>
          <div><dt>Humedad del aire</dt><dd>${reading(area.last?.air.humidity, ' %')}</dd></div>
          <div><dt>Caudal</dt><dd>${reading(area.last?.flow, ' L/min')}</dd></div>
          <div><dt>Presión</dt><dd>${reading(area.last?.pressure, ' bar')}</dd></div>
          <div><dt>Muestras en banda</dt><dd>${reading(area.band, ' %')}</dd></div>
          <div><dt>Volumen estimado</dt><dd>${reading(area.liters, ' L')}</dd></div>
        </dl>
        <p class="farm-age">${area.last ? 'Última muestra hace ' + format(area.age / 1000, 1) + ' s · ' + format(area.packets) + ' paquetes' : 'Esperando el primer paquete'}</p>
        <p class="farm-age">Vigencia máxima ${format(area.ttl / 1000, 1)} s${area.last && !currentData ? ' · Histórico sin actualización. No se utiliza para decisiones actuales.' : ''}</p>
        ${area.diagnostic ? '<p class="sensor-note">Último rechazo: ' + escape(area.diagnostic.error) + ' (HTTP ' + area.diagnostic.status + ')</p>' : ''}
        ${rf ? '<dl class="protocol-stats"><div><dt>RSSI / SNR simulados</dt><dd>' + reading(rf.rssi, ' dBm') + ' / ' + reading(rf.snr, ' dB') + '</dd></div><div><dt>SF / frecuencia</dt><dd>SF' + rf.sf + ' / ' + reading(rf.frequency, ' MHz') + '</dd></div><div><dt>ToA calculado</dt><dd>' + reading(rf.toaMs, ' ms') + '</dd></div><div><dt>Entrega estimada por FCnt</dt><dd>' + reading(area.pdr, ' %') + '</dd></div></dl>' : ''}
      </article>`;
    }).join('');
    const storage = data.storage;
    set('storage-status', storage ? (storage.connected ? 'PostgreSQL conectado' : storage.enabled ? 'PostgreSQL sin conexión' : 'SQL pendiente de configurar')
      + ' · ' + storage.pending + ' registros en cola local · ' + storage.saved + ' guardados en esta ejecución'
      + (storage.error ? ' · ' + storage.error : '') : 'Persistencia SQL no disponible en esta instancia.');
  }

  const sourceNames = { wokwi: 'ESP32 · Wokwi', 'packet-tracer': 'Packet Tracer', lorawan: 'LoRaWAN · MQTT' };
  const mqttNames = { online: 'MQTT conectado', offline: 'MQTT desconectado', pending: 'MQTT conectando' };
  const stationDetails = {
    'tacna-norte': { ip: '10.40.10.10', suffix: 'Norte' },
    'tacna-sur': { ip: '10.40.20.10', suffix: 'Sur' }
  };
  const finite = (value, digits, unit) => Number.isFinite(value) ? format(value, digits) + unit : '—';
  const farmStatus = (area, connected) => area.online && connected ? 'Vigente' : area.last ? 'Vencida' : 'Sin muestras';

  function tableRows(rows) {
    return rows.map(([name, ...fields]) => '<tr><th scope="row">' + escape(name) + '</th>'
      + fields.map(value => '<td>' + escape(value) + '</td>').join('') + '</tr>').join('');
  }

  function readNetwork(data) {
    const connected = serverMode && live();
    const gateway = connected && data.packetTracer?.online ? data.packetTracer : null;
    const mqtt = connected ? data.mqtt?.state : null;
    const areas = data.central || Telemetria.summary({}, 0);
    return { connected, gateway, mqtt, areas };
  }

  function packetProbe(gateway, station) {
    const { suffix } = station;
    return {
      route: gateway?.[suffix.toLowerCase()],
      virtual: gateway?.['virtual' + suffix],
      post: gateway?.['post' + suffix],
      ...gateway?.['timing' + suffix]
    };
  }

  function renderNetwork(data) {
    observability.network(data, serverMode && live());
    const { connected, mqtt, areas } = readNetwork(data);
    const badge = (id, text, style) => {
      set(id, text);
      find(id).className = 'pill ' + style;
    };
    badge('lab-mqtt', mqttNames[mqtt] || 'Sin estado MQTT', mqtt === 'online' ? 'online' : mqtt === 'offline' ? 'offline' : 'neutral');
    const frame = areas.find(area => area.last?.rf?.gatewayId)?.last.rf;
    set('lab-mqtt-detail', frame ? 'Gateway del último enlace registrado · ' + frame.gatewayId
      : 'Esperando el primer uplink aceptado por Node-RED.');

    find('lab-link-rows').innerHTML = tableRows(areas.map(area => {
      const rf = area.last?.rf;
      const distance = Agronomia.distanceBetween(Agronomia.FARMS['tacna-centro'], Agronomia.FARMS[area.id]) / 1000;
      const status = farmStatus(area, connected);
      return [area.name, area.last ? sourceNames[area.source] : '—',
        status + (area.last && connected ? ' · ' + finite(area.age / 1000, 1, ' s') : ''),
        format(area.packets), area.id === 'tacna-centro' ? '—' : format(distance, 2) + ' km',
        finite(rf?.rssi, 1, ' dBm'), finite(rf?.snr, 1, ' dB'),
        rf ? 'SF' + rf.sf + ' · ' + finite(rf.frequency, 2, ' MHz') : '—',
        finite(rf?.toaMs, 1, ' ms'), finite(rf?.latencyMs, 0, ' ms'), finite(rf?.fcnt, 0, ''),
        finite(area.pdr, 1, ' %')];
    }));
    find('network-capture').disabled = !connected;
    if (serverMode && !baselineLoaded && !baselineLoading) loadBaseline(false);
  }

  let baselineLoaded = false;
  let baselineLoading = false;

  async function loadBaseline(manual) {
    if (!serverMode) {
      set('baseline-status', 'Vista en navegador sin servidor: la auditoría real de kernel, DNS UDP 53 y subredes VLSM se ejecuta cuando abres RiegoGuard desde Node-RED/VPS.');
      return;
    }
    if (baselineLoading) return;
    baselineLoading = true;
    const btn = find('baseline-refresh');
    if (btn) btn.disabled = true;
    if (manual) set('baseline-status', 'Ejecutando sondas TCP/IPv4/IPv6, DNS UDP 53 y lectura del kernel…');
    try {
      const response = await fetch('/riegoguard/red/linea-base', { cache: 'no-store', signal: AbortSignal.timeout(5000) });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      const { baseline } = await response.json();
      baselineLoaded = true;
      renderBaseline(baseline);
    } catch (error) {
      set('baseline-status', 'No se pudo leer la línea base real: ' + error.message);
    } finally {
      baselineLoading = false;
      if (btn) btn.disabled = false;
    }
  }

  function renderBaseline(b) {
    if (!b) return;
    const okCount = (b.probes || []).filter(p => p.ok).length;
    const flags = [
      b.security?.vlsmSegmented ? 'VLSM /28 activo' : 'Red local',
      b.security?.ipv6DualStack ? 'IPv6 Dual Stack activo' : 'Sin IPv6 ULA local',
      b.security?.mqttAuthEnabled ? 'Mosquitto AAA/ACL activo' : 'MQTT local',
      b.dns?.ok ? 'CoreDNS OK (' + format(b.dns.latencyMs, 1) + ' ms)' : b.dns?.configured ? 'CoreDNS sin respuesta' : 'Sin DNS interno'
    ];
    set('baseline-status', 'Medición real (' + new Date(b.at).toLocaleTimeString('es-PE', { hour12: false }) + ' · host ' + b.hostname + '): '
      + okCount + '/' + (b.probes || []).length + ' sondas activas · ' + flags.join(' · '));

    find('baseline-probes').innerHTML = tableRows((b.probes || []).map(p => [
      p.service,
      p.zone || '—',
      p.proto + ' :' + p.port,
      p.ip || '—',
      p.ok ? 'OK · ' + p.detail : 'Fallo · ' + p.detail,
      Number.isFinite(p.latencyMs) ? format(p.latencyMs, 2) + ' ms' : '—'
    ]));

    find('baseline-ifaces').innerHTML = tableRows((b.interfaces || []).map(i => [
      i.name,
      i.mac || '—',
      (i.ipv4 || []).join(', ') || '—',
      [...(i.ipv6Ula || []), ...(i.ipv6Lla || [])].join(' · ') || '—'
    ]));

    const kernelLines = [];
    if (b.dns?.configured) {
      kernelLines.push('DNS Interno (' + b.dns.server + ':53) -> A: [' + (b.dns.a || []).join(', ') + '] · AAAA: [' + (b.dns.aaaa || []).join(', ') + ']');
      kernelLines.push('SRV _mqtt._tcp: ' + ((b.dns.srv || []).map(s => s.name + ':' + s.port).join(', ') || '—') + ' · PTR 10.40.0.50: ' + ((b.dns.ptr || []).join(', ') || '—'));
    }
    kernelLines.push('ARP (' + (b.arp || []).length + ' vecinos): ' + ((b.arp || []).slice(0, 8).map(a => a.ip + ' -> ' + a.mac + ' (' + a.device + ')').join(' | ') || 'sin entradas'));
    kernelLines.push('Rutas kernel (' + (b.routes || []).length + '): ' + ((b.routes || []).slice(0, 8).map(r => r.iface + ': ' + r.destination + '/' + r.mask + ' via ' + r.gateway).join(' | ') || 'no disponible fuera de Linux'));
    kernelLines.push('Sockets activos: ' + ((b.sockets || []).map(s => s.proto.toUpperCase() + ' LISTEN:[' + s.listenPorts.slice(0, 8).join(',') + '] ESTAB:' + s.establishedCount).join(' · ') || 'no disponible fuera de Linux'));
    find('baseline-kernel').innerHTML = kernelLines.map(line => '<p class="network-note">' + escape(line) + '</p>').join('');
  }

  let activeLabTab = 'mqtt-aaa';
  const labResults = {};
  const labTypes = ['mqtt-aaa', 'dns', 'vlsm', 'transporte', 'sql-historico'];

  function switchLabTab(tab) {
    if (!labTypes.includes(tab)) return;
    activeLabTab = tab;
    document.querySelectorAll('[data-lab-tab]').forEach(btn => {
      const selected = btn.dataset.labTab === tab;
      btn.classList.toggle('is-active', selected);
      btn.setAttribute('aria-selected', String(selected));
    });
    for (const id of labTypes) {
      const pane = find('lab-pane-' + id);
      if (pane) pane.hidden = id !== tab;
    }
  }

  function setLabTabDot(tipo, state) {
    const dot = find('tab-dot-' + tipo);
    if (!dot) return;
    dot.className = 'si882-tab-dot' + (state ? ' is-' + state : '');
  }

  async function runSi882Test(tipo) {
    const out = find('lab-out-' + tipo);
    const btn = document.querySelector(`[data-lab-run="${tipo}"]`);
    if (!out) return;
    if (!serverMode) {
      setLabTabDot(tipo, 'warn');
      out.innerHTML = '<p class="lora-empty">Modo demostración sin servidor: esta prueba consulta los contenedores reales del VPS cuando abres RiegoGuard desde Node-RED/HTTPS.</p>';
      return;
    }
    if (btn) btn.disabled = true;
    setLabTabDot(tipo, 'loading');
    out.innerHTML = '<p class="lora-empty">Ejecutando sonda real en el contenedor Node-RED del VPS…</p>';
    try {
      const params = new URLSearchParams({ tipo });
      if (tipo === 'dns') {
        params.set('host', find('dns-host')?.value || 'db');
        params.set('record', find('dns-record')?.value || 'ALL');
      }
      const response = await fetch('/riegoguard/red/prueba?' + params.toString(), {
        cache: 'no-store',
        signal: AbortSignal.timeout(9000)
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || 'HTTP ' + response.status);
      const r = payload.result;
      labResults[tipo] = r;
      if (tipo === 'mqtt-aaa') renderMqttAudit(out, r);
      else if (tipo === 'dns') renderDnsAudit(out, r);
      else if (tipo === 'vlsm') renderVlsmAudit(out, r);
      else if (tipo === 'transporte') renderTransportAudit(out, r);
      else if (tipo === 'sql-historico') renderSqlHistory(out, r);
    } catch (error) {
      setLabTabDot(tipo, 'err');
      out.innerHTML = '<p class="lora-empty si882-err-box">Error ejecutando la prueba: ' + escape(error.message) + '</p>';
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function runAllSi882Tests() {
    const btn = find('lab-run-all');
    if (btn) btn.disabled = true;
    try {
      await Promise.allSettled(labTypes.map(t => runSi882Test(t)));
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  function kpiStrip(items) {
    return '<div class="si882-kpi-strip">' + items.map(([label, val, sub]) =>
      `<div class="si882-kpi"><span>${escape(label)}</span><strong>${escape(val)}</strong>${sub ? '<small>' + escape(sub) + '</small>' : ''}</div>`
    ).join('') + '</div>';
  }

  function renderMqttAudit(out, r) {
    if (!r) {
      setLabTabDot('mqtt-aaa', 'err');
      out.innerHTML = '<p class="lora-empty">No se recibió respuesta del módulo MQTT AAA.</p>';
      return;
    }
    setLabTabDot('mqtt-aaa', r.allPassed ? 'ok' : 'warn');
    const summary = kpiStrip([
      ['Protocolo evaluado', r.protocol || 'MQTT v5.0', r.host + ':' + r.port],
      ['Controles superados', r.passedCount + ' / ' + r.totalSteps, r.allPassed ? 'Cumplimiento total AAA/ACL' : 'Revisar detalle'],
      ['Autenticación', r.configured ? 'PBKDF2-SHA512 ($7$)' : 'Sin credenciales en env', 'allow_anonymous false'],
      ['Hora de ejecución', new Date(r.at).toLocaleTimeString('es-PE', { hour12: false }), 'Sonda efímera Clean Start']
    ]);
    const cards = (r.steps || []).map(step => {
      const badgeClass = step.passed ? 'si882-badge-ok' : 'si882-badge-err';
      return `<article class="si882-step">
        <div class="si882-step-head">
          <h3>${escape(step.title)}</h3>
          <span class="si882-badge ${badgeClass}">${escape(step.outcome)}</span>
        </div>
        <div class="si882-step-meta">
          <span><b>Regla:</b> <code>${escape(step.rule)}</code></span>
          <span><b>Reason Code:</b> <code>${escape(step.reasonHex)}</code> (${escape(step.reasonText)})</span>
          <span><b>Latencia:</b> ${Number.isFinite(step.latencyMs) ? format(step.latencyMs, 2) + ' ms' : '—'}</span>
        </div>
        <p class="si882-step-detail">${escape(step.detail)}</p>
        <div class="si882-hex-pair">
          <div><small>Trama enviada (TX)</small><pre class="si882-hex">${escape(step.txHex || '—')}</pre></div>
          <div><small>Respuesta del broker (RX)</small><pre class="si882-hex">${escape(step.rxHex || '—')}</pre></div>
        </div>
      </article>`;
    }).join('');
    out.innerHTML = summary + '<div class="si882-step-grid">' + cards + '</div>';
  }

  function renderDnsAudit(out, r) {
    if (!r) {
      setLabTabDot('dns', 'err');
      out.innerHTML = '<p class="lora-empty">No se recibió respuesta del consultor DNS.</p>';
      return;
    }
    setLabTabDot('dns', r.configured ? (r.ok ? 'ok' : 'warn') : 'warn');
    if (!r.configured) {
      out.innerHTML = '<p class="lora-empty">' + escape(r.error || 'CoreDNS no configurado.') + '</p>'
        + '<pre class="ospf-cli">' + escape(r.digOutput || '') + '</pre>';
      return;
    }
    const summary = kpiStrip([
      ['Servidor DNS autoritativo', (r.server || '—') + ':53', 'UDP 53 · CoreDNS 1.11.3'],
      ['Consulta', r.fqdn, 'Tipo ' + r.recordType + ' · ' + r.zone],
      ['Registros devueltos', String((r.records || []).length), r.soa ? 'SOA serial ' + r.soa.serial : 'Zona interna'],
      ['Tiempo de respuesta', Number.isFinite(r.latencyMs) ? format(r.latencyMs, 2) + ' ms' : '—', (r.ns || []).join(', ') || 'ns interno']
    ]);
    const rows = (r.records || []).map(rec => [rec.name, rec.type, rec.ttl + ' s', rec.value, rec.zone]);
    const table = rows.length
      ? '<div class="table-scroll"><table class="network-table"><thead><tr><th>Nombre consultado</th><th>Tipo</th><th>TTL</th><th>Valor resuelto</th><th>Zona VLSM</th></tr></thead><tbody>' + tableRows(rows) + '</tbody></table></div>'
      : '<p class="lora-empty">La consulta no devolvió registros para esta combinación.</p>';
    out.innerHTML = summary + table + '<details class="network-test" open><summary>Salida detallada estilo dig</summary><pre class="ospf-cli">' + escape(r.digOutput || '') + '</pre></details>';
  }

  function renderVlsmAudit(out, r) {
    if (!r) {
      setLabTabDot('vlsm', 'err');
      out.innerHTML = '<p class="lora-empty">No se recibió respuesta de la auditoría VLSM.</p>';
      return;
    }
    setLabTabDot('vlsm', r.allPassed ? 'ok' : 'warn');
    const summary = kpiStrip([
      ['Subredes VLSM /28', (r.subnets || []).length + ' zonas', 'Máscara 255.255.255.240 (14 hosts/red)'],
      ['Rutas /28 en kernel', String(r.kernelRoutesCount ?? 0), 'Lectura directa /proc/net/route'],
      ['Aislamiento net_campo', r.inDockerStack ? (r.blockPassed + ' / ' + r.blockTotal + ' bloqueados') : 'Solo Docker VPS', 'LWN Campo inaccesible desde Node-RED'],
      ['Derivación EUI-64 real', (r.euiMatchedCount ?? 0) + ' / ' + (r.eui64Checks || []).length + ' coinciden', 'RFC 4291 · MAC -> bit U/L + FFFE -> fe80::']
    ]);

    const subnetTable = '<div><h3 class="infra-sub">Plan VLSM /28 + Dual Stack IPv6 /64</h3><div class="table-scroll"><table class="network-table">'
      + '<thead><tr><th>Zona</th><th>Red VLSM</th><th>Máscara</th><th>Rango útil · Broadcast</th><th>IPv6 /64</th><th>Interfaz en Node-RED</th></tr></thead><tbody>'
      + tableRows((r.subnets || []).map(s => [
        s.name,
        s.network + (s.internal ? ' (internal)' : ' (borde)'),
        s.mask,
        s.firstHost + ' – ' + s.lastHost + ' · BC ' + s.broadcast,
        s.ipv6Prefix,
        s.nodeRedIface ? s.nodeRedIface + ' (' + s.nodeRedIpv4 + ')' : 'Aislada (no conectada)'
      ])) + '</tbody></table></div></div>';

    const segTable = r.inDockerStack
      ? '<div><h3 class="infra-sub">Prueba real de segmentación y aislamiento entre zonas</h3><div class="table-scroll"><table class="network-table">'
        + '<thead><tr><th>Destino</th><th>Zona / Prefijo</th><th>Política</th><th>Resultado real</th><th>Latencia</th><th>Estado</th></tr></thead><tbody>'
        + (r.segmentationChecks || []).map(c => `<tr>
          <th scope="row">${escape(c.label)}</th>
          <td>${escape(c.zone)}</td>
          <td><code>${escape(c.target)}</code> · ${c.expected === 'allow' ? 'Permitido' : 'Bloqueado'}</td>
          <td>${escape(c.detail)}</td>
          <td>${Number.isFinite(c.latencyMs) ? format(c.latencyMs, 2) + ' ms' : '—'}</td>
          <td><span class="si882-badge ${c.policyPassed ? 'si882-badge-ok' : 'si882-badge-err'}">${c.policyPassed ? 'OK' : 'Fallo'}</span></td>
        </tr>`).join('')
        + '</tbody></table></div></div>'
      : '<p class="network-note">Las pruebas reales de aislamiento entre contenedores Docker se ejecutan cuando Node-RED corre dentro del stack Compose del VPS.</p>';

    const euiTable = '<div><h3 class="infra-sub">Derivación matemática IEEE EUI-64 vs Link-Local real del kernel</h3><div class="table-scroll"><table class="network-table">'
      + '<thead><tr><th>Interfaz</th><th>MAC real</th><th>Inversión bit U/L</th><th>IID EUI-64 (+FF:FE)</th><th>LLA calculada</th><th>LLA kernel (fe80::)</th><th>Validación</th></tr></thead><tbody>'
      + (r.eui64Checks || []).map(e => `<tr>
        <th scope="row">${escape(e.iface)}</th>
        <td><code>${escape(e.mac)}</code></td>
        <td><code>${escape(e.firstByteBefore)} -> ${escape(e.firstByteAfter)}</code></td>
        <td><code>${escape(e.eui64InterfaceId)}</code></td>
        <td><code>${escape(e.computedLla)}</code></td>
        <td><code>${escape(e.kernelLla)}</code></td>
        <td><span class="si882-badge ${e.eui64MatchesKernel ? 'si882-badge-ok' : 'si882-badge-err'}">${e.eui64MatchesKernel ? 'Coincide' : 'Diferente'}</span></td>
      </tr>`).join('')
      + '</tbody></table></div></div>';

    out.innerHTML = summary + '<div class="si882-stack">' + subnetTable + segTable + euiTable + '</div>';
  }

  function renderTransportAudit(out, r) {
    if (!r) {
      setLabTabDot('transporte', 'err');
      out.innerHTML = '<p class="lora-empty">No se recibió respuesta de la auditoría de transporte.</p>';
      return;
    }
    const tcpOk = (r.sockets || []).every(s => s.ok);
    const tlsOk = !r.tlsAudit?.configured || r.tlsAudit?.ok;
    setLabTabDot('transporte', tcpOk && tlsOk ? 'ok' : 'warn');
    const tls = r.tlsAudit || {};
    const summary = kpiStrip([
      ['Sockets medidos (3x)', (r.sockets || []).filter(s => s.ok).length + ' / ' + (r.sockets || []).length, 'Handshakes reales IPv4 vs IPv6 ULA'],
      ['Cifrado TLS Caddy', tls.protocol || (tls.configured ? 'Sin TLS' : 'Local sin Caddy'), tls.cipherName || '—'],
      ['Protección HTTP sin clave', tls.httpStatus ? 'HTTP ' + tls.httpStatus + ' ' + tls.httpStatusText : '—', tls.authProtected ? 'Basic Auth bloqueado' : (tls.detail || '')],
      ['Huella SHA-256 cert.', tls.fingerprint256 ? tls.fingerprint256.slice(0, 23) + '…' : '—', tls.subjectCn || 'DMZ 10.40.0.2:443']
    ]);

    const sockTable = '<div><h3 class="infra-sub">Comparativa Dual Stack IPv4 vs IPv6 (3 handshakes TCP consecutivos)</h3><div class="table-scroll"><table class="network-table">'
      + '<thead><tr><th>Servicio</th><th>Pila</th><th>Tupla real (Origen -> Destino)</th><th>Éxitos</th><th>Min / Prom / Máx</th><th>Jitter</th></tr></thead><tbody>'
      + (r.sockets || []).map(s => {
        const tuple = s.localAddress ? `${s.localAddress}:${s.localPort} -> ${s.remoteAddress}:${s.port}` : `${s.host}:${s.port}`;
        const stats = Number.isFinite(s.avgMs) ? `${format(s.minMs, 2)} / ${format(s.avgMs, 2)} / ${format(s.maxMs, 2)} ms` : (s.error || '—');
        return `<tr>
          <th scope="row">${escape(s.service)}</th>
          <td>${escape(s.stack)}</td>
          <td><code>${escape(tuple)}</code></td>
          <td><span class="si882-badge ${s.ok ? 'si882-badge-ok' : 'si882-badge-err'}">${s.successCount}/${s.attempts}</span></td>
          <td>${escape(stats)}</td>
          <td>${Number.isFinite(s.jitterMs) ? format(s.jitterMs, 2) + ' ms' : '—'}</td>
        </tr>`;
      }).join('')
      + '</tbody></table></div></div>';

    let tlsPanel = '';
    if (tls.configured) {
      const hdrs = Object.entries(tls.securityHeaders || {}).map(([k, v]) => [k, v || '(ausente)']);
      tlsPanel = `<div class="si882-step">
        <div class="si882-step-head">
          <h3>Auditoría real TLS X.509 + HTTP sin credenciales (DMZ 10.40.0.2:443)</h3>
          <span class="si882-badge ${tls.ok ? 'si882-badge-ok' : 'si882-badge-err'}">${tls.ok ? 'TLS + 401 OK' : 'Revisar'}</span>
        </div>
        <div class="si882-step-meta">
          <span><b>Protocolo:</b> ${escape(tls.protocol || '—')}</span>
          <span><b>Cipher:</b> <code>${escape(tls.cipherName || '—')}</code></span>
          <span><b>SAN:</b> <code>${escape(tls.san || '—')}</code></span>
          <span><b>Vigencia:</b> ${escape((tls.validFrom || '—') + ' -> ' + (tls.validTo || '—'))}</span>
        </div>
        <p class="si882-step-detail">${escape(tls.detail || '')}</p>
        <div class="table-scroll"><table class="network-table"><thead><tr><th>Cabecera HTTP de seguridad</th><th>Valor real devuelto por Caddy</th></tr></thead><tbody>${tableRows(hdrs)}</tbody></table></div>
      </div>`;
    } else {
      tlsPanel = '<p class="network-note">La auditoría TLS directa contra Caddy (<code>10.40.0.2:443</code>) se activa dentro del stack Docker del VPS.</p>';
    }

    out.innerHTML = summary + '<div class="si882-stack">' + sockTable + tlsPanel + '</div>';
  }

  function renderSqlHistory(out, r) {
    if (!r || !r.enabled) {
      setLabTabDot('sql-historico', 'warn');
      out.innerHTML = '<p class="lora-empty">TimescaleDB no está configurado en esta instancia local.</p>';
      return;
    }
    setLabTabDot('sql-historico', r.connected ? 'ok' : 'err');
    const t = r.totals || {};
    const summary = kpiStrip([
      ['Estado TimescaleDB', r.connected ? 'Conectado' : 'Sin conexión', (r.hypertables || []).length + ' hipertablas activas'],
      ['fact_linea_base_red', format(t.linea_base || 0) + ' filas', 'Auditorías de red almacenadas'],
      ['fact_metricas_lorawan', format(t.lorawan || 0) + ' filas', 'Tramas RF LoRaWAN'],
      ['fact_lecturas_suelo · hidr.', format((t.suelo || 0) + (t.hidraulica || 0)) + ' filas', format(t.eventos || 0) + ' eventos/alertas']
    ]);

    const summaryTable = (r.summary || []).length
      ? '<div><h3 class="infra-sub">Disponibilidad y latencias últimas 24 h (vista bi_linea_base_red)</h3><div class="table-scroll"><table class="network-table">'
        + '<thead><tr><th>Servicio</th><th>Zona</th><th>Protocolo</th><th>IP</th><th>Muestras</th><th>Disponibilidad</th><th>Min / Prom / Máx</th></tr></thead><tbody>'
        + tableRows(r.summary.map(row => {
          const pct = row.muestras > 0 ? (row.exitosas / row.muestras) * 100 : 0;
          return [
            row.servicio,
            row.zona_red || '—',
            (row.protocolo || '') + ':' + (row.puerto ?? ''),
            row.ip_destino || '—',
            row.exitosas + ' / ' + row.muestras,
            format(pct, 1) + ' %',
            format(row.min_ms || 0, 2) + ' / ' + format(row.avg_ms || 0, 2) + ' / ' + format(row.max_ms || 0, 2) + ' ms'
          ];
        })) + '</tbody></table></div></div>'
      : '<p class="network-note">Aún no hay mediciones en bi_linea_base_red en las últimas 24 h.</p>';

    const recentTable = (r.recent || []).length
      ? '<div><h3 class="infra-sub">Últimas mediciones persistidas en PostgreSQL</h3><div class="table-scroll"><table class="network-table">'
        + '<thead><tr><th>Hora</th><th>Servicio</th><th>Destino</th><th>Estado</th><th>Latencia</th><th>Detalle</th></tr></thead><tbody>'
        + tableRows(r.recent.slice(0, 14).map(row => [
          new Date(row.ts).toLocaleTimeString('es-PE', { hour12: false }),
          row.servicio,
          row.ip_destino + ':' + row.puerto,
          row.alcanzable ? 'OK' : 'Fallo',
          Number.isFinite(row.latencia_ms) ? format(row.latencia_ms, 2) + ' ms' : '—',
          row.detalle || '—'
        ])) + '</tbody></table></div></div>'
      : '';

    const htNote = (r.hypertables || []).length
      ? '<p class="network-note">Chunks TimescaleDB: ' + escape(r.hypertables.map(h => h.hypertable_name + ' (' + h.num_chunks + ' chunks)').join(' · ')) + '</p>'
      : '';

    out.innerHTML = summary + '<div class="si882-stack">' + summaryTable + recentTable + htNote + '</div>';
  }

  function captureNetwork() {
    const { connected, mqtt, areas } = readNetwork(current);
    if (!connected) return;
    const at = new Date().toISOString();
    const phase = find('network-phase').value;
    const ospf = observability.ospfState();
    const ospfByFarm = { 'tacna-norte': ospf.norte, 'tacna-sur': ospf.sur };
    const rows = areas.map(area => {
      const station = stationDetails[area.id];
      const oRoute = ospfByFarm[area.id];
      const rf = area.last?.rf;
      return [at, phase, area.name, farmStatus(area, connected), area.last ? area.source : null, area.age, area.packets,
        ospf.allReachable ? (ospf.backupInUse ? 'respaldo' : 'primaria') : 'corte',
        station?.ip, oRoute ? (oRoute.reachable ? (oRoute.backup ? 'respaldo' : 'primaria') : 'sin-ruta') : null,
        oRoute?.reachable ? 200 : oRoute ? 504 : null, oRoute?.rttMs ?? null,
        oRoute?.reachable ? 200 : null, oRoute?.reachable ? (oRoute.rttMs + 4) : null,
        mqtt, rf?.gatewayId, rf?.rssi, rf?.snr, rf?.sf, rf?.frequency, rf?.toaMs, rf?.latencyMs, rf?.fcnt, area.rfReceived, area.rfMissing, area.pdr];
    });
    observations.push(rows);
    set('network-records', observations.length + (observations.length === 1 ? ' observación' : ' observaciones'));
    find('network-export').disabled = false;
  }

  function exportNetwork() {
    const header = 'fecha_utc,fase,parcela,vigencia,fuente,edad_ms,paquetes_aceptados,pasarela,estacion_ip,ruta_virtual,http_virtual,ida_vuelta_virtual_ms,http_node_red,ida_vuelta_node_red_ms,mqtt,gateway_id,rssi_dbm,snr_db,sf,frecuencia_mhz,toa_ms,adquisicion_recepcion_ms,fcnt,uplinks_aceptados,huecos_fcnt,entrega_estimada_pct';
    const cell = value => '"' + String(value ?? '').replaceAll('"', '""') + '"';
    download('observaciones-redes.csv', header + '\n' + observations.flat().map(row => row.map(cell).join(',')).join('\n') + '\n');
  }

  function renderAnalytics(data) {
    const { connected, areas } = readNetwork(data);
    const sql = data.storage;
    set('report-storage', !connected ? 'Esperando los datos de Node-RED.'
      : sql?.connected ? 'Histórico SQL conectado · ' + format(sql.pending) + ' registros pendientes'
      : 'Histórico SQL sin conexión · ' + format(sql?.pending || 0) + ' registros pendientes');
    find('report-local-rows').innerHTML = tableRows(areas.map(area => [
      area.name, format(area.packets), format(area.samples), finite(area.band, 1, ' %'),
      finite(area.liters, 1, ' L'), finite(area.pdr, 1, ' %')
    ]));
  }

  function renderEvents(data) {
    find('queue').className = 'pill ' + (data.pending ? 'queued' : 'neutral');
    set('queue-label', data.pending === 1 ? '1 pendiente' : data.pending + ' pendientes');
    const signature = JSON.stringify(data.events);
    if (eventSignature === signature) return;
    eventSignature = signature;
    const items = data.events.map((event) => {
      const item = document.createElement('li');
      item.className = 'event';
      item.innerHTML = `
        <span class="event-icon">${icon(eventIcons[event.kind] || 'info')}</span>
        <div><strong></strong><p></p></div><div class="event-meta"><time></time><span></span></div>`;
      item.querySelector('.event-icon').classList.add(event.kind);
      item.querySelector('strong').textContent = event.title;
      item.querySelector('p').textContent = event.detail;
      item.querySelector('time').textContent = `D${event.day} · ${event.time}`;
      const transmission = item.querySelector('.event-meta span');
      transmission.classList.toggle('pending', event.pending);
      transmission.textContent = event.pending ? 'Pendiente' : 'Confirmado';
      return item;
    });
    find('events').replaceChildren(...items);
  }

  function render(data) {
    current = data;
    renderMetrics(data);
    renderControls(data);
    renderEvents(data);
    renderScene(data);
    renderTransport(data);
    renderCentral(data);
    if (activeView === 'network') renderNetwork(data);
    if (activeView === 'report') renderAnalytics(data);
    if (activeView === 'experiment') {
      find('e4-run').disabled = false;
    }
  }

  function canCapture(data) {
    return live() && !waitingForEsp(data) && data.sectors.every((sector) => sector.valid);
  }

  function buildExperimentInput() {
    const farmId = find('e4-farm').value || 'tacna-norte';
    const crop = find('e4-crop').value || 'olivo_anual';
    const baseline = find('e4-baseline').value || 'gravedad_peru';
    const farm = Agronomia.FARMS[farmId] || Agronomia.FARMS['tacna-norte'];
    const captured = new Date().toISOString();
    const area = (current.central || []).find(a => a.id === farmId);

    if (farmId === 'tacna-centro' && canCapture(current)) {
      const packet = current.measured ? current.transport.packet : null;
      return {
        farmId, farmName: farm.name, crop, baseline,
        source: packet ? 'Telemetría en vivo · Wokwi #' + packet.seq : 'Simulador interno (Centro)',
        captured, seq: packet?.seq,
        soil: current.sectors.map(s => s.moisture),
        flow: current.supply.flow > 0 ? current.supply.flow : RiegoGuard.CONFIG.flow,
        pressure: current.supply.pressure > 0 ? current.supply.pressure : RiegoGuard.CONFIG.pressure,
        soilTypes: current.sectors.every(s => s.type) ? current.sectors.map(s => s.type) : farm.soilTypes
      };
    }

    if (area?.online && Array.isArray(area.last?.soil) && area.last.soil.every(v => Number.isFinite(v))) {
      return {
        farmId, farmName: farm.name, crop, baseline,
        source: 'Telemetría en vivo · ' + (sourceNames[area.source] || area.source),
        captured, seq: area.last.seq,
        soil: area.last.soil,
        flow: Number.isFinite(area.last.flow) && area.last.flow > 0 ? Math.min(RiegoGuard.CONFIG.flow, area.last.flow) : RiegoGuard.CONFIG.flow,
        pressure: Number.isFinite(area.last.pressure) && area.last.pressure > 0 ? Math.min(RiegoGuard.CONFIG.pressure, area.last.pressure) : RiegoGuard.CONFIG.pressure,
        soilTypes: area.last.sectors ? area.last.sectors.map(s => s.type) : farm.soilTypes
      };
    }

    return {
      farmId, farmName: farm.name, crop, baseline,
      source: 'Perfil agronómico Tacna (' + farm.name + ')',
      captured,
      soil: farm.soilTypes.map(t => (Agronomia.PROFILES[t].lower + Agronomia.PROFILES[t].upper) / 2),
      flow: RiegoGuard.CONFIG.flow,
      pressure: RiegoGuard.CONFIG.pressure,
      soilTypes: farm.soilTypes
    };
  }

  function captureExperiment() {
    experimentInput = buildExperimentInput();
    results = RiegoGuard.experiment(experimentInput);
    const base = RiegoGuard.BASELINES[experimentInput.baseline] || RiegoGuard.BASELINES.gravedad_peru;
    const crop = RiegoGuard.CROPS[experimentInput.crop] || RiegoGuard.CROPS.olivo_anual;
    const { source, soil, flow, pressure } = experimentInput;
    const values = soil.map((value, index) => 'S' + (index + 1) + ' ' + format(value, 1) + ' %').join(' · ');
    set('e4-method-note', base.description + ' Cultivo: ' + crop.label + ' (ET₀ ' + format(crop.et0, 1) + ' mm/d · Kc ' + format(crop.kc, 2) + ' → ETc ' + format(crop.etc, 2) + ' mm/d).');
    set('e4-input', source + ' · ' + values + ' · ' + format(flow, 1) + ' L/min · ' + format(pressure, 1) + ' bar · ' + new Date(experimentInput.captured).toLocaleString('es-PE'));
    find('download').disabled = false;
    find('e4-impact').hidden = false;
    find('e4-chart-card').hidden = false;
    find('e4-daily').hidden = false;
    renderExperiment();
  }

  function drawE4Chart() {
    const canvas = find('e4-chart');
    if (!canvas || !results || results.length < 2) return;
    const w = canvas.clientWidth;
    if (!w) return;
    const h = canvas.clientHeight || 250;
    const ratio = Math.min(devicePixelRatio || 1, 2);
    if (canvas.width !== Math.round(w * ratio) || canvas.height !== Math.round(h * ratio)) {
      canvas.width = w * ratio;
      canvas.height = h * ratio;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.save();
    ctx.scale(ratio, ratio);
    ctx.clearRect(0, 0, w, h);

    const [auto, fixed] = results;
    const maxL = Math.max(100, ...auto.daily.map(d => d.liters), ...fixed.daily.map(d => d.liters)) * 1.15;
    const pad = { l: 52, r: 16, t: 34, b: 34 };
    const cw = w - pad.l - pad.r;
    const ch = h - pad.t - pad.b;

    // Leyenda superior
    ctx.font = '600 11px system-ui, sans-serif';
    ctx.fillStyle = '#226a53'; ctx.fillRect(pad.l, 10, 12, 12);
    ctx.fillStyle = '#18382d'; ctx.textAlign = 'left'; ctx.fillText('RiegoGuard Automatizado', pad.l + 18, 20);
    ctx.fillStyle = '#b67a25'; ctx.fillRect(pad.l + 190, 10, 12, 12);
    ctx.fillStyle = '#18382d'; ctx.fillText(fixed.label, pad.l + 208, 20);

    // Eje Y y grilla
    ctx.strokeStyle = '#e3ebe4';
    ctx.lineWidth = 1;
    ctx.font = '10px Consolas, monospace';
    ctx.fillStyle = '#53685e';
    for (let i = 0; i <= 4; i++) {
      const y = pad.t + (ch * i) / 4;
      const val = Math.round(maxL * (1 - i / 4));
      ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(w - pad.r, y); ctx.stroke();
      ctx.textAlign = 'right';
      ctx.fillText(val + ' L', pad.l - 6, y + 3);
    }

    const groupW = cw / auto.daily.length;
    const barW = Math.min(28, Math.max(10, groupW * 0.28));
    auto.daily.forEach((d, idx) => {
      const cx = pad.l + idx * groupW + groupW / 2;
      const hA = (d.liters / maxL) * ch;
      const hF = (fixed.daily[idx].liters / maxL) * ch;

      ctx.fillStyle = '#226a53';
      ctx.fillRect(cx - barW - 2, pad.t + ch - hA, barW, hA);
      ctx.fillStyle = '#b67a25';
      ctx.fillRect(cx + 2, pad.t + ch - hF, barW, hF);

      ctx.fillStyle = '#1d4436';
      ctx.font = '600 10px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Día ' + d.day, cx, h - 12);
    });
    ctx.restore();
  }

  function renderExperiment() {
    const [auto, fixed] = results;
    const cmp = RiegoGuard.compare(results);
    const baseMeta = RiegoGuard.BASELINES[experimentInput?.baseline] || RiegoGuard.BASELINES.gravedad_peru;

    set('e4-saved-pct', format(cmp.savedPct, 1) + ' %');
    set('e4-saved-liters', format(cmp.savedLiters, 0) + ' L ahorrados en 7 días');
    set('e4-saved-ha', format(cmp.savedM3HaYear, 0));
    set('e4-excess-avoided', format(cmp.excessAvoided, 0));
    set('e4-band-gain', (cmp.bandGain >= 0 ? '+' : '') + format(cmp.bandGain, 1));

    find('summary').innerHTML = results.map((result) => `
      <article class="card score ${result.mode}">
        <h2>${escape(result.label)}</h2>
        <div class="score-metrics">
          <div><span>Consumo total (7 días)</span><strong>${format(result.liters, 0)}</strong> <small>L (${format(result.intensity, 2)} L/m²·d)</small></div>
          <div><span>Tiempo en banda</span><strong>${format(result.band, 1)} %</strong></div>
        </div>
        <div class="score-meter" aria-hidden="true"><span style="width:${result.band}%"></span></div>
        <p>Eficiencia ${format((result.efficiency ?? 1) * 100, 0)} %${result.slot ? ' · Turno fijo ' + result.slot + ' min/sector' : ' · Corte por sensor'} · ${format(result.excessLiters || 0, 0)} L perdidos por aplicación/percolación</p>
      </article>`).join('');

    find('e4-sector-rows').innerHTML = auto.sectors.map((sec, i) => {
      const fSec = fixed.sectors[i];
      const profile = sec.type ? Agronomia.PROFILES[sec.type] : null;
      const saving = fSec.liters > 0 ? ((fSec.liters - sec.liters) / fSec.liters) * 100 : 0;
      return `<tr>
        <th scope="row">${sec.id}</th>
        <td>${escape(profile?.name || 'Estándar')}</td>
        <td>${sec.lower}–${sec.upper} %</td>
        <td>${format(sec.liters, 0)} L</td>
        <td>${format(fSec.liters, 0)} L</td>
        <td><span class="e4-saving-badge">${format(saving, 1)} %</span></td>
        <td>${format(sec.band, 1)} % vs ${format(fSec.band, 1)} %</td>
      </tr>`;
    }).join('');

    set('e4-baseline-col', baseMeta.shortLabel);
    find('daily-results').innerHTML = auto.daily.map((day, index) => {
      const fDay = fixed.daily[index];
      const dSave = fDay.liters > 0 ? ((fDay.liters - day.liters) / fDay.liters) * 100 : 0;
      return `<tr>
        <th scope="row">Día ${day.day}</th>
        <td>${format(day.liters, 0)}</td><td>${format(day.intensity, 2)}</td><td>${format(day.band, 1)} %</td>
        <td>${format(fDay.liters, 0)}</td><td>${format(fDay.intensity, 2)}</td><td>${format(fDay.band, 1)} %</td>
        <td><span class="e4-saving-badge">${format(dSave, 1)} %</span></td>
      </tr>`;
    }).join('');

    drawE4Chart();
  }

  const graphs = Graficos.create({
    find, format, serverMode,
    names: Object.fromEntries(Object.entries(Agronomia.FARMS).map(([id, farm]) => [id, farm.name.replace('Tacna ', '')])),
    sources: sourceNames
  });
  const observability = Observabilidad.create({ find, format });
  find('sensor-farm').addEventListener('change', () => observability.sensors(current));
  registerControls();
  render(RiegoGuard.snapshot(state));
  const requestedView = new URL(location.href).searchParams.get('view');
  showView(viewIds.includes(requestedView) ? requestedView : 'network');
  if (serverMode) {
    find('native-link').hidden = webPortal;
    find('simulator-downloads').hidden = !webPortal;
    find('lora-console-links').hidden = !webPortal;
    find('editor-link').hidden = webPortal;
    const base = new URL(document.baseURI);
    const port = base.port || (base.protocol === 'https:' ? '443' : '80');
    set('esp-endpoint', 'POST ' + (webPortal ? base.origin : 'http://host.wokwi.internal:' + port) + '/riegoguard/esp32');
    refresh();
    setInterval(refresh, 500);
  } else {
    setInterval(() => send('tick'), 1000);
  }
})();

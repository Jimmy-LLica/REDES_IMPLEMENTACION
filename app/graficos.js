'use strict';

const Graficos = (() => {
  const colors = ['#226a53', '#255f92', '#a55828', '#714086'];
  const timeFormat = new Intl.DateTimeFormat('es-PE', {
    timeZone: 'America/Lima', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false
  });
  const metrics = { rssi: 'dBm', snr: 'dB', latency: 'ms', traffic: 'paquetes' };

  function create({ find, format, serverMode, names, sources }) {
    let history;
    let request = 0;
    let controller;
    const canvas = find('analytics-series');
    const slider = find('analytics-point');
    const timerLabel = value => timeFormat.format(value);
    const labels = { ...names, ...sources };
    const chartIds = ['traffic', 'pdr', 'sf', 'toa', 'water', 'band', 'soil'];

    function element(tag, className, text) {
      const node = document.createElement(tag);
      node.className = className;
      if (text) node.textContent = text;
      return node;
    }

    function bars(id, groups, unit, max) {
      const box = find('analytics-' + id);
      const present = groups.filter(group => group.values.some(entry => Number.isFinite(entry.value)));
      if (!present.length) {
        box.replaceChildren(element('p', 'analytics-empty', 'Sin muestras para este filtro.'));
        return;
      }
      const values = present.flatMap(group => group.values.map(entry => entry.value)).filter(Number.isFinite);
      const scale = max || Math.max(1, ...values);
      box.replaceChildren(...present.map(group => {
        const row = element('div', 'analytics-bar-group');
        row.append(element('b', 'analytics-bar-label', group.label));
        for (const [index, entry] of group.values.entries()) {
          if (!Number.isFinite(entry.value)) continue;
          const line = element('div', 'analytics-bar-row');
          const fill = element('span', 'analytics-bar-track');
          const bar = element('span', 'analytics-bar-fill');
          bar.style.width = Math.max(0, Math.min(100, (100 * entry.value) / scale)) + '%';
          bar.style.backgroundColor = colors[index % colors.length];
          fill.append(bar);
          fill.setAttribute('aria-hidden', 'true');
          const count = format(entry.value, unit === ' L/m²' ? 3 : Number.isInteger(entry.value) ? 0 : 1) + unit;
          line.append(fill, element('span', 'analytics-bar-value', (entry.label ? entry.label + ' · ' : '') + count));
          row.append(line);
        }
        if (group.note) row.append(element('small', 'analytics-bar-note', group.note));
        return row;
      }));
    }

    function showBars() {
      if (!history) {
        chartIds.forEach(id => bars(id, [], ''));
        return;
      }
      const totals = new Map();
      history.traffic.forEach(({ source, count }) => totals.set(source, (totals.get(source) || 0) + count));
      const one = (label, value) => ({ label, values: [{ value }] });
      bars('traffic', [...totals.entries()].map(([source, count]) => one(labels[source] || source, count)), '');
      bars('pdr', history.radioFarms.map(({ farm, received, missing }) => ({
        ...one(names[farm], received * 100 / (received + missing)),
        note: format(received) + ' recibidos · ' + format(missing) + ' huecos'
      })), ' %', 100);
      bars('sf', history.spreading.map(({ sf, count }) => one('SF' + sf, count)), '');
      bars('toa', history.spreading.map(({ sf, airtime }) => one('SF' + sf, airtime)), ' ms');
      bars('water', history.irrigation.map(({ farm, liters }) => ({
        ...one(names[farm], liters / 400), note: format(liters, 1) + ' L en el periodo'
      })), ' L/m²');
      bars('band', history.soil.map(({ farm, valid, failed, band }) => ({
        label: names[farm], values: [{ label: 'En banda', value: band },
          { label: 'Sondas válidas', value: valid + failed ? valid * 100 / (valid + failed) : null }]
      })), ' %', 100);
      bars('soil', history.soil.map(({ farm, calibrated, uncalibrated }) => ({
        label: names[farm], values: [{ label: 'Índice ADC', value: uncalibrated },
          { label: 'VWC', value: calibrated }]
      })), ' / 100', 100);
    }

    function plot() {
      const type = find('analytics-metric').value;
      const unit = metrics[type];
      const groups = new Map();
      const rows = type === 'traffic' ? history?.traffic : history?.radio;
      for (const row of rows || []) {
        const key = type === 'traffic' ? row.source : row.farm;
        const value = type === 'traffic' ? row.count : row[type];
        if (!Number.isFinite(value)) continue;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push({ at: Date.parse(row.bucket), value });
      }
      canvas.hidden = groups.size === 0;
      find('analytics-series-empty').hidden = groups.size > 0;
      find('analytics-scrubber').hidden = groups.size === 0;
      if (!groups.size) {
        find('analytics-series-empty').textContent = 'Sin muestras de esta métrica en el periodo y parcela seleccionados.';
        return;
      }

      const all = [...groups.values()].flat();
      const times = [...new Set(all.map(point => point.at))].sort((a, b) => a - b);
      const index = Math.min(Number(slider.value), times.length - 1);
      slider.max = String(times.length - 1);
      slider.value = String(index);
      slider.disabled = times.length < 2;
      const selected = times[index];
      const values = [...groups].map(([key, points], i) => {
        const point = points.find(item => item.at === selected);
        return element('span', 'analytics-series-value', (labels[key] || key) + ' · '
          + (point ? format(point.value, 1) + ' ' + unit : 'sin muestra'));
      });
      values.forEach((value, index) => { value.style.borderColor = colors[index % colors.length]; });
      find('analytics-chart-values').replaceChildren(element('b', '', timerLabel(selected) + ' (Perú)'), ...values);

      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      if (width < 100 || height < 70) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = width * dpr;
      canvas.height = height * dpr;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.scale(dpr, dpr);
      ctx.font = '11px system-ui';
      const left = 58, right = width - 14, top = 18, bottom = height - 30;
      const earliest = new Date(history.from).getTime();
      const latest = new Date(history.to).getTime();
      const x = at => left + ((Math.max(at, earliest) - earliest) / (latest - earliest || 1)) * (right - left);
      const measured = all.map(point => point.value);
      const min = Math.floor(Math.min(...measured) - 1);
      const max = Math.ceil(Math.max(...measured) + 1);
      const y = value => bottom - (value - min) / (max - min) * (bottom - top);
      ctx.fillStyle = '#364f47';
      ctx.strokeStyle = '#dce6e0';
      ctx.textAlign = 'right';
      for (let i = 0; i <= 4; i++) {
        const value = min + (max - min) * i / 4;
        const yy = y(value);
        ctx.beginPath();
        ctx.moveTo(left, yy);
        ctx.lineTo(right, yy);
        ctx.stroke();
        ctx.fillText(format(value, 1), left - 8, yy + 4);
      }
      ctx.textAlign = 'left';
      ctx.fillText(timerLabel(earliest), left, bottom + 18);
      ctx.textAlign = 'right';
      ctx.fillText(timerLabel(latest), right, bottom + 18);
      ctx.strokeStyle = '#9aaea5';
      ctx.beginPath();
      ctx.moveTo(x(selected), top);
      ctx.lineTo(x(selected), bottom);
      ctx.stroke();

      [...groups.values()].forEach((points, i) => {
        ctx.strokeStyle = ctx.fillStyle = colors[i % colors.length];
        ctx.lineWidth = 2;
        ctx.beginPath();
        let last;
        for (const point of points) {
          if (last && point.at - last.at <= history.stepMs * 1.05) ctx.lineTo(x(point.at), y(point.value));
          else ctx.moveTo(x(point.at), y(point.value));
          last = point;
        }
        ctx.stroke();
        for (const point of points) {
          ctx.beginPath();
          ctx.arc(x(point.at), y(point.value), point.at === selected ? 4 : 2.5, 0, Math.PI * 2);
          ctx.fill();
        }
      });
    }

    async function refresh() {
      const id = ++request;
      controller?.abort();
      const status = find('analytics-status');
      history = null;
      showBars();
      plot();
      if (!serverMode) {
        status.textContent = 'Abre el panel desde Node-RED para consultar PostgreSQL.';
        return;
      }
      controller = new AbortController();
      status.textContent = 'Consultando el histórico de PostgreSQL…';
      const query = new URLSearchParams({ hours: find('analytics-hours').value, farm: find('analytics-farm').value });
      try {
        const response = await fetch('/riegoguard/analitica?' + query, {
          cache: 'no-store', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(9000)])
        });
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || 'No se pudo leer el histórico.');
        if (id !== request) return;
        history = body.history;
        if (history) {
          slider.max = '200';
          slider.value = '200';
          status.textContent = history.traffic.length
            ? 'Datos guardados en PostgreSQL · hasta ' + timerLabel(new Date(history.to)) + ' (Perú).'
            : 'No hay paquetes guardados para el periodo y parcela seleccionados.';
        } else status.textContent = 'PostgreSQL todavía no está configurado en esta instancia.';
      } catch (error) {
        if (id !== request) return;
        status.textContent = error.name === 'TimeoutError' ? 'El histórico tardó demasiado. Pulsa Actualizar.' : error.message;
      }
      showBars();
      plot();
    }

    find('analytics-hours').addEventListener('change', refresh);
    find('analytics-farm').addEventListener('change', refresh);
    find('analytics-refresh').addEventListener('click', refresh);
    find('analytics-metric').addEventListener('change', plot);
    slider.addEventListener('input', plot);
    new ResizeObserver(plot).observe(canvas);
    return { refresh };
  }

  return { create };
})();

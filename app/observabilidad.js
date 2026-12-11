'use strict';

const Observabilidad = (() => {
  function create({ find, format }) {
    function cell(tag, value, cls) {
      const node = document.createElement(tag);
      if (cls) node.className = cls;
      node.textContent = value;
      return node;
    }

    function sensors(data) {
      const farm = find('sensor-farm').value;
      const area = data.central?.find(item => item.id === farm);
      const packet = area?.last;
      const sectors = packet?.sectors;
      const valid = sectors?.reduce((count, sector) => count + sector.sensors.filter(s => s.valid).length, 0);
      find('sensor-health').textContent = !packet ? 'Esperando el primer paquete de esta parcela.'
        : (area.online ? 'Telemetría vigente' : 'Última telemetría vencida') + ' · '
          + (valid == null ? 'Formato legado sin matriz ADC' : valid + '/16 sondas válidas')
          + ' · paquete #' + packet.seq + ' · edad ' + format(area.age / 1000, 1) + ' s';
      const rows = [];
      for (let i = 0; i < 4; i++) {
        const type = sectors?.[i]?.type || Agronomia.FARMS[farm].soilTypes[i];
        const profile = Agronomia.PROFILES[type];
        for (let j = 0; j < 4; j++) {
          const sensor = sectors?.[i]?.sensors[j];
          const row = document.createElement('tr');
          row.append(cell('th', 'S' + (i + 1) + '-H' + (j + 1)), cell('td', profile.name),
            cell('td', sensor?.raw ?? '—'), cell('td', sensor?.valid ? format(sensor.moisture, 2) + ' %' : '—'),
            cell('td', profile.lower + '–' + profile.upper + ' %'),
            cell('td', !sensor ? 'Sin lectura' : !area.online ? 'Histórica' : sensor.valid ? 'Operativa' : 'Averiada'));
          rows.push(row);
        }
      }
      find('sensor-rows').replaceChildren(...rows);
    }

    let mode = 'topology';
    let latestData = null;
    let latestConnected = false;
    let selectedFrameId = null;
    let lastInspectorSignature = '';
    let lastSpectrumSignature = '';
    let rafId = 0;
    const seenKeys = new Map();
    const pulses = [];
    const ospf = {
      links: { tn: true, ts: true, ns: true, lanN: true },
      cli: 'R-TACNA# show ip ospf neighbor\n10.40.10.1  FULL/DR   Gi0/0 (R-NORTE · costo 10)\n10.40.20.1  FULL/DR   Gi0/1 (R-SUR   · costo 10)',
      pulses: [],
      hitSegments: []
    };
    const reducedMotion = () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    function resolveHex(frame) {
      if (frame.rf?.rawHex) return frame.rf.rawHex;
      if (Array.isArray(frame.raw) && frame.raw.length === 16 && typeof LoRaWAN?.encode === 'function') {
        try {
          return LoRaWAN.toHex(LoRaWAN.encode({
            valve: frame.valve || 0,
            soilLayout: frame.soilTypes ? 'parcela' : undefined,
            air: frame.air || { temperature: 24, humidity: 55 },
            flow: frame.flow || 0,
            pressure: frame.pressure || 0,
            sampledAt: frame.sampledAt || 0,
            raw: frame.raw
          }));
        } catch {}
      }
      return null;
    }

    function collectFrames(data) {
      const buffered = Array.isArray(data?.loraFrames) ? data.loraFrames : [];
      if (buffered.length) return buffered;
      const fallback = [];
      for (const area of data?.central || []) {
        const last = area.last;
        if (!last?.rf) continue;
        fallback.push({
          id: last.rf.devEui + ':' + last.boot + ':' + last.rf.fcnt,
          at: last.at,
          sampledAt: last.sampledAt,
          farm: area.id,
          seq: last.seq,
          valve: last.valve,
          flow: last.flow,
          pressure: last.pressure,
          air: last.air,
          soil: last.soil,
          soilTypes: last.sectors ? last.sectors.map(s => s.type) : null,
          validProbes: last.sectors ? last.sectors.reduce((acc, s) => acc + s.sensors.filter(p => p.valid).length, 0) : null,
          raw: last.raw,
          rf: last.rf
        });
      }
      return fallback.sort((a, b) => (b.at || 0) - (a.at || 0));
    }

    function hopDurations(pulse) {
      if (pulse.kind === 'lorawan') {
        const rfMs = Math.max(950, Math.min(3400, 850 + (pulse.rf?.toaMs || 150) * 1.1));
        return [rfMs, 520, 480, 450, 450];
      }
      return [420, 420, 400];
    }

    function pulseTotalMs(pulse) {
      return pulse.durations.reduce((sum, d) => sum + d, 0);
    }

    function spawnPulse(kind, farmId, detail = {}) {
      if (reducedMotion()) return;
      const pulse = {
        id: farmId + '-' + performance.now(),
        kind,
        farmId,
        farmName: Agronomia.FARMS[farmId]?.name || farmId,
        rf: detail.rf || null,
        seq: detail.seq || null,
        started: performance.now(),
        durations: []
      };
      pulse.durations = hopDurations(pulse);
      pulses.push(pulse);
      while (pulses.length > 8) pulses.shift();
      ensureAnimation();
    }

    function replayFrame(frame) {
      if (!frame) return;
      spawnPulse('lorawan', frame.farm, { rf: frame.rf, seq: frame.seq });
    }

    function detectNewPackets(data, connected) {
      if (!connected) return;
      for (const area of data.central || []) {
        const last = area.last;
        if (!last || !area.online) continue;
        const key = last.boot + ':' + last.seq + ':' + (last.rf?.fcnt ?? '');
        const prev = seenKeys.get(area.id);
        seenKeys.set(area.id, key);
        if (prev && prev !== key) {
          spawnPulse(last.source || area.source, area.id, { rf: last.rf, seq: last.seq });
        }
      }
      if (data.transport?.connected && data.transport?.packet) {
        const p = data.transport.packet;
        const key = p.boot + ':' + p.seq;
        const prev = seenKeys.get('wokwi-bus');
        seenKeys.set('wokwi-bus', key);
        if (prev && prev !== key && !seenKeys.has('tacna-centro')) {
          spawnPulse('wokwi', 'tacna-centro', { seq: p.seq });
        }
      }
    }

    function ensureAnimation() {
      if (rafId || typeof requestAnimationFrame !== 'function') return;
      const tick = (now) => {
        rafId = 0;
        for (let i = pulses.length - 1; i >= 0; i--) {
          if (now - pulses[i].started >= pulseTotalMs(pulses[i])) pulses.splice(i, 1);
        }
        for (let i = ospf.pulses.length - 1; i >= 0; i--) {
          if (now - ospf.pulses[i].started >= ospf.pulses[i].durationMs) ospf.pulses.splice(i, 1);
        }
        drawCanvas(now);
        if ((pulses.length || ospf.pulses.length) && !reducedMotion()) {
          const canvas = find('network-map');
          if (canvas && canvas.clientWidth > 0) rafId = requestAnimationFrame(tick);
        }
      };
      rafId = requestAnimationFrame(tick);
    }

    function roundRect(ctx, x, y, w, h, r) {
      ctx.beginPath();
      ctx.moveTo(x + r, y);
      ctx.arcTo(x + w, y, x + w, y + h, r);
      ctx.arcTo(x + w, y + h, x, y + h, r);
      ctx.arcTo(x, y + h, x, y, r);
      ctx.arcTo(x, y, x + w, y, r);
      ctx.closePath();
    }

    function drawIcon(ctx, type, cx, cy, color) {
      ctx.save();
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.lineWidth = 1.6;
      if (type === 'antenna') {
        ctx.beginPath(); ctx.moveTo(cx, cy + 7); ctx.lineTo(cx, cy - 3); ctx.stroke();
        ctx.beginPath(); ctx.arc(cx, cy - 4, 2.2, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.arc(cx, cy - 4, 5.5, -Math.PI * 0.8, -Math.PI * 0.2); ctx.stroke();
      } else if (type === 'gateway') {
        ctx.beginPath(); ctx.moveTo(cx - 5, cy + 7); ctx.lineTo(cx, cy - 5); ctx.lineTo(cx + 5, cy + 7); ctx.stroke();
        ctx.beginPath(); ctx.arc(cx, cy - 5, 2.2, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.arc(cx, cy - 5, 6, -Math.PI * 0.85, -Math.PI * 0.15); ctx.stroke();
        ctx.beginPath(); ctx.arc(cx, cy - 5, 9.5, -Math.PI * 0.85, -Math.PI * 0.15); ctx.stroke();
      } else if (type === 'server') {
        ctx.strokeRect(cx - 7, cy - 6, 14, 5);
        ctx.strokeRect(cx - 7, cy + 1, 14, 5);
        ctx.fillRect(cx - 4.5, cy - 4, 2, 1.5);
        ctx.fillRect(cx - 4.5, cy + 3, 2, 1.5);
      } else if (type === 'broker') {
        ctx.beginPath(); ctx.arc(cx, cy, 4, 0, Math.PI * 2); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(cx - 8, cy); ctx.lineTo(cx - 4, cy);
        ctx.moveTo(cx + 4, cy); ctx.lineTo(cx + 8, cy);
        ctx.moveTo(cx, cy - 7); ctx.lineTo(cx, cy - 4); ctx.stroke();
      } else if (type === 'db') {
        ctx.beginPath(); ctx.ellipse(cx, cy - 4, 6.5, 2.5, 0, 0, Math.PI * 2); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(cx - 6.5, cy - 4); ctx.lineTo(cx - 6.5, cy + 4);
        ctx.ellipse(cx, cy + 4, 6.5, 2.5, 0, 0, Math.PI); ctx.lineTo(cx + 6.5, cy - 4); ctx.stroke();
      } else if (type === 'chip') {
        ctx.strokeRect(cx - 5.5, cy - 5.5, 11, 11);
        ctx.strokeRect(cx - 2.5, cy - 2.5, 5, 5);
      } else if (type === 'cube') {
        ctx.beginPath(); ctx.moveTo(cx, cy - 7); ctx.lineTo(cx + 6.5, cy - 3); ctx.lineTo(cx + 6.5, cy + 4);
        ctx.lineTo(cx, cy + 7.5); ctx.lineTo(cx - 6.5, cy + 4); ctx.lineTo(cx - 6.5, cy - 3); ctx.closePath(); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx, cy + 7.5); ctx.moveTo(cx, cy);
        ctx.lineTo(cx + 6.5, cy - 3); ctx.moveTo(cx, cy); ctx.lineTo(cx - 6.5, cy - 3); ctx.stroke();
      }
      ctx.restore();
    }

    function drawBox(ctx, node, activeGlow) {
      const x = node.x - node.w / 2, y = node.y - node.h / 2;
      if (activeGlow > 0) {
        ctx.save();
        ctx.shadowColor = node.accent || '#226a53';
        ctx.shadowBlur = 14 * activeGlow;
        roundRect(ctx, x - 2, y - 2, node.w + 4, node.h + 4, 10);
        ctx.fillStyle = 'rgba(34, 106, 83, ' + (0.12 * activeGlow).toFixed(2) + ')';
        ctx.fill();
        ctx.restore();
      }
      roundRect(ctx, x, y, node.w, node.h, 8);
      ctx.fillStyle = node.online ? '#ffffff' : '#f4f6f4';
      ctx.fill();
      ctx.lineWidth = node.online ? 1.8 : 1.1;
      ctx.strokeStyle = node.online ? (node.accent || '#226a53') : '#b6c4bc';
      ctx.stroke();

      drawIcon(ctx, node.icon, x + 15, node.y - 4, node.online ? (node.accent || '#226a53') : '#73857c');
      ctx.fillStyle = '#143328';
      ctx.font = '700 11px system-ui, sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText(node.title, x + 28, node.y - 3);
      ctx.fillStyle = '#4e685d';
      ctx.font = '10px system-ui, sans-serif';
      ctx.fillText(node.sub, x + 28, node.y + 11);

      ctx.fillStyle = node.online ? '#22875b' : '#96a59d';
      ctx.beginPath();
      ctx.arc(x + node.w - 9, y + 9, 3.3, 0, Math.PI * 2);
      ctx.fill();
    }

    function pointOnCurve(p0, p1, cp, t) {
      const mt = 1 - t;
      return {
        x: mt * mt * p0.x + 2 * mt * t * cp.x + t * t * p1.x,
        y: mt * mt * p0.y + 2 * mt * t * cp.y + t * t * p1.y
      };
    }

    function drawLink(ctx, from, to, cp, online, dashed, color) {
      ctx.save();
      ctx.strokeStyle = online ? (color || '#2b7a5e') : '#b5c3bb';
      ctx.lineWidth = online ? 2.1 : 1.25;
      if (dashed || !online) ctx.setLineDash([5, 5]);
      ctx.beginPath();
      ctx.moveTo(from.x, from.y);
      if (cp) ctx.quadraticCurveTo(cp.x, cp.y, to.x, to.y);
      else ctx.lineTo(to.x, to.y);
      ctx.stroke();
      ctx.restore();
    }

    function drawBadge(ctx, x, y, text, bg, fg, border) {
      ctx.save();
      ctx.font = '600 10px Consolas, "IBM Plex Mono", monospace';
      const w = ctx.measureText(text).width + 12;
      const h = 18;
      roundRect(ctx, x - w / 2, y - h / 2, w, h, 9);
      ctx.fillStyle = bg;
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = border;
      ctx.stroke();
      ctx.fillStyle = fg;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, x, y + 0.5);
      ctx.restore();
    }

    function drawPacketPill(ctx, x, y, text, accent) {
      ctx.save();
      ctx.shadowColor = 'rgba(21, 58, 46, 0.25)';
      ctx.shadowBlur = 6;
      drawBadge(ctx, x, y, text, accent || '#185b46', '#ffffff', '#0e3c2d');
      ctx.restore();
    }

    function drawRfWaves(ctx, x, y, progress, color) {
      for (let i = 0; i < 3; i++) {
        const phase = (progress * 1.4 - i * 0.26);
        if (phase <= 0 || phase >= 1) continue;
        const r = 10 + phase * 34;
        ctx.save();
        ctx.strokeStyle = color;
        ctx.globalAlpha = Math.max(0, (1 - phase) * 0.72);
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
    }

    function pulseHopState(pulse, now) {
      let elapsed = now - pulse.started;
      for (let i = 0; i < pulse.durations.length; i++) {
        const d = pulse.durations[i];
        if (elapsed <= d) return { hop: i, t: Math.max(0, Math.min(1, elapsed / d)) };
        elapsed -= d;
      }
      return null;
    }

    function drawTopology(ctx, w, h, data, connected, now) {
      const areas = data.central || [];
      const areaOf = id => areas.find(a => a.id === id);
      const isOnline = id => Boolean(connected && areaOf(id)?.online);
      const sqlOnline = Boolean(connected && data.storage?.connected);
      const mqttOnline = Boolean(connected && data.mqtt?.state === 'online');

      // Cuadrícula técnica sutil
      ctx.fillStyle = '#f3f7f3';
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = '#e5ede6';
      ctx.lineWidth = 1;
      for (let gx = 24; gx < w; gx += 32) {
        ctx.beginPath(); ctx.moveTo(gx, 0); ctx.lineTo(gx, h); ctx.stroke();
      }
      for (let gy = 24; gy < h; gy += 32) {
        ctx.beginPath(); ctx.moveTo(0, gy); ctx.lineTo(w, gy); ctx.stroke();
      }

      // Cabeceras de las 4 zonas
      const col = [w * 0.11, w * 0.37, w * 0.63, w * 0.89];
      const zones = [
        [col[0], '1 · NODOS EN CAMPO'],
        [col[1], '2 · RADIO AU915 & GATEWAY'],
        [col[2], '3 · CHIRPSTACK / MQTT'],
        [col[3], '4 · CONTROL & SQL']
      ];
      ctx.font = '700 10px system-ui, sans-serif';
      ctx.fillStyle = '#4c6b5f';
      ctx.textAlign = 'center';
      for (const [zx, title] of zones) ctx.fillText(title, zx, 20);
      ctx.strokeStyle = '#d8e5dc';
      ctx.setLineDash([3, 4]);
      for (const frac of [0.24, 0.50, 0.76]) {
        ctx.beginPath(); ctx.moveTo(w * frac, 10); ctx.lineTo(w * frac, h - 34); ctx.stroke();
      }
      ctx.setLineDash([]);

      const nw = Math.min(168, Math.max(114, w * 0.165));
      const nh = 44;
      const bodyH = h - 38;
      const yAt = frac => 28 + bodyH * frac;
      const nodes = {
        norte: { x: col[0], y: yAt(0.12), w: nw, h: nh, icon: 'antenna', title: 'Tacna Norte', sub: '2,22 km · SF7', online: isOnline('tacna-norte'), accent: '#226a53' },
        sur: { x: col[0], y: yAt(0.35), w: nw, h: nh, icon: 'antenna', title: 'Tacna Sur', sub: '3,34 km · SF9', online: isOnline('tacna-sur'), accent: '#226a53' },
        este: { x: col[0], y: yAt(0.58), w: nw, h: nh, icon: 'antenna', title: 'Tacna Este', sub: '4,23 km · SF12', online: isOnline('tacna-este'), accent: '#226a53' },
        centro: { x: col[0], y: yAt(0.83), w: nw, h: nh, icon: 'chip', title: 'Tacna Centro', sub: 'ESP32 Wokwi · Wi-Fi', online: isOnline('tacna-centro'), accent: '#176483' },
        gw: { x: col[1], y: yAt(0.32), w: nw, h: 48, icon: 'gateway', title: 'GW Tacna Centro', sub: 'Semtech UDP :1700', online: areas.some(a => connected && a.online && a.last?.source === 'lorawan'), accent: '#226a53' },
        caddy: { x: col[1], y: yAt(0.75), w: nw, h: 46, icon: 'server', title: 'Caddy HTTPS', sub: 'TLS :8443 · Auth', online: connected, accent: '#176483' },
        chirp: { x: col[2], y: yAt(0.24), w: nw, h: 46, icon: 'server', title: 'ChirpStack v4', sub: 'OTAA · AES-128 · AU915', online: areas.some(a => connected && a.online && a.last?.source === 'lorawan'), accent: '#226a53' },
        mqtt: { x: col[2], y: yAt(0.50), w: nw, h: 46, icon: 'broker', title: 'Mosquitto MQTT', sub: 'TCP :1883 · QoS 1', online: mqttOnline, accent: '#226a53' },
        nodered: { x: col[3], y: yAt(0.42), w: nw, h: 48, icon: 'broker', title: 'Node-RED', sub: 'Decoder RG3 + Control', online: connected, accent: '#1d5d48' },
        sql: { x: col[3], y: yAt(0.16), w: nw, h: 42, icon: 'db', title: 'TimescaleDB', sub: sqlOnline ? 'SQL conectado' : 'Cola en disco', online: sqlOnline, accent: '#176483' },
        panel: { x: col[3], y: yAt(0.76), w: nw, h: 42, icon: 'cube', title: 'Panel 3D & BI', sub: 'Vistas en tiempo real', online: connected, accent: '#226a53' }
      };

      for (const id of ['norte', 'sur', 'este']) {
        const a = areaOf('tacna-' + id);
        if (a?.last?.rf) {
          nodes[id].sub = format(Agronomia.distanceBetween(Agronomia.FARMS['tacna-centro'], Agronomia.FARMS['tacna-' + id]) / 1000, 2)
            + ' km · SF' + a.last.rf.sf;
        } else if (a?.last?.source === 'packet-tracer') {
          nodes[id].sub = 'Vía Cisco OSPF';
        }
      }

      const right = n => ({ x: n.x + n.w / 2, y: n.y });
      const left = n => ({ x: n.x - n.w / 2, y: n.y });
      const top = n => ({ x: n.x, y: n.y - n.h / 2 });
      const bottom = n => ({ x: n.x, y: n.y + n.h / 2 });

      const rfPaths = {
        'tacna-norte': { p0: right(nodes.norte), p1: left(nodes.gw), cp: { x: w * 0.24, y: nodes.norte.y } },
        'tacna-sur': { p0: right(nodes.sur), p1: left(nodes.gw), cp: { x: w * 0.24, y: nodes.sur.y } },
        'tacna-este': { p0: right(nodes.este), p1: left(nodes.gw), cp: { x: w * 0.24, y: nodes.este.y } }
      };

      // Enlaces RF LoRaWAN
      for (const [id, path] of Object.entries(rfPaths)) {
        const area = areaOf(id);
        const loraActive = Boolean(connected && area?.online && area.last?.source === 'lorawan');
        drawLink(ctx, path.p0, path.p1, path.cp, loraActive, !loraActive, '#226a53');
        if (area?.last?.rf) {
          const mid = pointOnCurve(path.p0, path.p1, path.cp, 0.45);
          drawBadge(ctx, mid.x, mid.y - 12, area.last.rf.rssi + ' dBm · ' + area.last.rf.snr.toFixed(1) + ' dB',
            loraActive ? '#e6f5ed' : '#eef2ef', loraActive ? '#174d3a' : '#657870', loraActive ? '#9fd0b9' : '#cfd9d3');
        }
      }

      // Enlace Wokwi Wi-Fi pasando por Caddy HTTPS :8443 hasta Node-RED
      const wokwiOnline = isOnline('tacna-centro');
      const wokwiPath = { p0: right(nodes.centro), p1: left(nodes.caddy), cp: { x: w * 0.24, y: yAt(0.81) } };
      const caddyToNr = { p0: right(nodes.caddy), p1: { x: nodes.nodered.x - nodes.nodered.w / 2, y: nodes.nodered.y + 12 }, cp: { x: w * 0.63, y: yAt(0.75) } };
      drawLink(ctx, wokwiPath.p0, wokwiPath.p1, wokwiPath.cp, wokwiOnline, !wokwiOnline, '#176483');
      drawLink(ctx, caddyToNr.p0, caddyToNr.p1, caddyToNr.cp, wokwiOnline, !wokwiOnline, '#176483');
      drawBadge(ctx, w * 0.56, yAt(0.72), 'HTTPS POST RG3', wokwiOnline ? '#e6f3f7' : '#eef2ef', wokwiOnline ? '#115069' : '#657870', wokwiOnline ? '#a9d5e3' : '#cfd9d3');

      // Enlaces backbone LoRaWAN: GW -> ChirpStack -> Mosquitto -> Node-RED -> SQL / Panel
      const gwOnline = nodes.gw.online;
      drawLink(ctx, right(nodes.gw), left(nodes.chirp), { x: w * 0.50, y: nodes.chirp.y + 8 }, gwOnline, !gwOnline, '#226a53');
      drawLink(ctx, bottom(nodes.chirp), top(nodes.mqtt), null, mqttOnline, !mqttOnline, '#226a53');
      drawLink(ctx, right(nodes.mqtt), left(nodes.nodered), { x: w * 0.76, y: nodes.mqtt.y }, mqttOnline, !mqttOnline, '#226a53');
      drawLink(ctx, top(nodes.nodered), bottom(nodes.sql), null, sqlOnline, !sqlOnline, '#176483');
      drawLink(ctx, bottom(nodes.nodered), top(nodes.panel), null, connected, !connected, '#226a53');

      // Calcular halos y animaciones activas
      const glows = {};
      let activeSummary = '';
      for (const pulse of pulses) {
        const st = pulseHopState(pulse, now);
        if (!st) continue;
        if (pulse.kind === 'lorawan') {
          const path = rfPaths[pulse.farmId];
          if (!path) continue;
          const shortKey = pulse.farmId.replace('tacna-', '');
          if (st.hop === 0) {
            glows[shortKey] = 1 - st.t * 0.6;
            glows.gw = st.t > 0.75 ? (st.t - 0.75) * 4 : 0;
            drawRfWaves(ctx, path.p0.x, path.p0.y, st.t, '#226a53');
            const pos = pointOnCurve(path.p0, path.p1, path.cp, st.t);
            const lbl = pulse.rf ? 'SF' + pulse.rf.sf + ' · ' + pulse.rf.rssi + ' dBm · 46B' : 'RG3 · 46B';
            drawPacketPill(ctx, pos.x, pos.y, lbl, '#226a53');
            activeSummary = 'En tránsito RF: ' + pulse.farmName + ' · SF' + (pulse.rf?.sf || '?') + ' · ' + (pulse.rf?.frequency || '?') + ' MHz · ToA ' + format(pulse.rf?.toaMs || 0, 0) + ' ms · FCnt #' + (pulse.rf?.fcnt ?? '?');
          } else if (st.hop === 1) {
            glows.gw = 0.8; glows.chirp = st.t;
            const pos = pointOnCurve(right(nodes.gw), left(nodes.chirp), { x: w * 0.50, y: nodes.chirp.y + 8 }, st.t);
            drawPacketPill(ctx, pos.x, pos.y, 'UDP :1700', '#1c5a46');
            activeSummary = 'GW Tacna ➔ ChirpStack v4 (Semtech UDP :1700 · ' + pulse.farmName + ')';
          } else if (st.hop === 2) {
            glows.chirp = 0.7; glows.mqtt = st.t;
            const p0 = bottom(nodes.chirp), p1 = top(nodes.mqtt);
            drawPacketPill(ctx, p0.x, p0.y + (p1.y - p0.y) * st.t, 'MQTT QoS1', '#1a6950');
            activeSummary = 'ChirpStack descifró AES-128 ➔ publicando MQTT (event/up · ' + pulse.farmName + ')';
          } else if (st.hop === 3) {
            glows.mqtt = 0.7; glows.nodered = st.t;
            const pos = pointOnCurve(right(nodes.mqtt), left(nodes.nodered), { x: w * 0.76, y: nodes.mqtt.y }, st.t);
            drawPacketPill(ctx, pos.x, pos.y, 'RG3 Decode', '#176483');
            activeSummary = 'Node-RED decodificando trama RG3 y calibrando 16 sondas (' + pulse.farmName + ')';
          } else if (st.hop === 4) {
            glows.nodered = 0.7; glows.sql = st.t; glows.panel = st.t;
            const t1 = top(nodes.nodered), b1 = bottom(nodes.sql);
            drawPacketPill(ctx, t1.x, t1.y + (b1.y - t1.y) * st.t, 'SQL Insert', '#176483');
            const b2 = bottom(nodes.nodered), t2 = top(nodes.panel);
            drawPacketPill(ctx, b2.x, b2.y + (t2.y - b2.y) * st.t, 'UI Update', '#226a53');
            activeSummary = 'Guardando serie temporal en TimescaleDB y actualizando Central / Panel 3D';
          }
        } else if (pulse.kind === 'wokwi') {
          if (st.hop === 0) {
            glows.centro = 1 - st.t * 0.5; glows.caddy = st.t;
            const pos = pointOnCurve(wokwiPath.p0, wokwiPath.p1, wokwiPath.cp, st.t);
            drawPacketPill(ctx, pos.x, pos.y, 'TLS #' + (pulse.seq || ''), '#176483');
            activeSummary = 'Tacna Centro (ESP32 Wokwi) ➔ Caddy TLS :8443';
          } else if (st.hop === 1) {
            glows.caddy = 0.7; glows.nodered = st.t;
            const pos = pointOnCurve(caddyToNr.p0, caddyToNr.p1, caddyToNr.cp, st.t);
            drawPacketPill(ctx, pos.x, pos.y, 'POST /esp32', '#176483');
            activeSummary = 'Caddy HTTPS autenticando X-RiegoGuard-Key ➔ Node-RED';
          } else {
            glows.nodered = 0.7; glows.sql = st.t; glows.panel = st.t;
            const t1 = top(nodes.nodered), b1 = bottom(nodes.sql);
            drawPacketPill(ctx, t1.x, t1.y + (b1.y - t1.y) * st.t, 'SQL Insert', '#176483');
          }
        }
      }

      for (const [key, node] of Object.entries(nodes)) {
        drawBox(ctx, node, glows[key] || 0);
      }

      // Barra de estado de animación al pie del canvas
      roundRect(ctx, 10, h - 30, w - 20, 22, 6);
      ctx.fillStyle = activeSummary ? '#e6f3ec' : '#ebf1ec';
      ctx.fill();
      ctx.strokeStyle = activeSummary ? '#b7dbc7' : '#d5e0d8';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = '#183f32';
      ctx.font = '600 11px system-ui, sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText(activeSummary || 'En escucha en tiempo real · Cada uplink anima la ruta RF → Gateway → ChirpStack → MQTT → Node-RED → SQL (o pulsa Reproducir última trama).', 20, h - 15);
    }

    function drawGeoCard(ctx, x, y, align, title, sub, online, border) {
      ctx.save();
      ctx.font = '700 11px system-ui, sans-serif';
      const w1 = ctx.measureText(title).width;
      ctx.font = '10px system-ui, sans-serif';
      const w2 = ctx.measureText(sub).width;
      const bw = Math.max(w1, w2) + 16;
      const bh = 32;
      const rx = align === 'right' ? x - bw : align === 'center' ? x - bw / 2 : x;
      const ry = y - bh / 2;
      roundRect(ctx, rx, ry, bw, bh, 6);
      ctx.fillStyle = online ? '#ffffffeb' : '#f7f9f7eb';
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = border || (online ? '#9fd0b9' : '#ccd7d0');
      ctx.stroke();
      ctx.fillStyle = '#143328';
      ctx.font = '700 11px system-ui, sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText(title, rx + 8, ry + 13);
      ctx.fillStyle = '#48665a';
      ctx.font = '10px system-ui, sans-serif';
      ctx.fillText(sub, rx + 8, ry + 25);
      ctx.restore();
    }

    function drawGeoMap(ctx, w, h, data, connected, now) {
      const areas = data.central || [];
      ctx.fillStyle = '#eef4ec';
      ctx.fillRect(0, 0, w, h);

      const gwFarm = Agronomia.FARMS['tacna-centro'];
      const pxPerKm = Math.max(44, Math.min((h - 135) / 6.0, (w - 260) / 7.2));
      const gwX = w * 0.40, gwY = h * 0.42;
      const toXY = farm => {
        const dyKm = (farm.lat - gwFarm.lat) * 110.574;
        const dxKm = (farm.lon - gwFarm.lon) * 111.32 * Math.cos(gwFarm.lat * Math.PI / 180);
        return { x: gwX + dxKm * pxPerKm, y: gwY - dyKm * pxPerKm };
      };

      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, w, h - 34);
      ctx.clip();

      // Grilla de latitud/longitud
      ctx.strokeStyle = '#dde7dc';
      ctx.lineWidth = 1;
      ctx.font = '10px Consolas, monospace';
      ctx.fillStyle = '#62796f';
      for (const lat of [-18.00, -18.02, -18.04]) {
        const pt = toXY({ lat, lon: gwFarm.lon });
        ctx.beginPath(); ctx.moveTo(0, pt.y); ctx.lineTo(w, pt.y); ctx.stroke();
        ctx.textAlign = 'left';
        ctx.fillText(Math.abs(lat).toFixed(2) + '°S', 8, pt.y - 4);
      }
      for (const lon of [-70.25, -70.23, -70.21]) {
        const pt = toXY({ lat: gwFarm.lat, lon });
        ctx.beginPath(); ctx.moveTo(pt.x, 0); ctx.lineTo(pt.x, h - 34); ctx.stroke();
        ctx.textAlign = 'left';
        ctx.fillText(Math.abs(lon).toFixed(2) + '°O', pt.x + 4, 14);
      }

      const gw = toXY(gwFarm);

      // Anillos de cobertura SF7 / SF9 / SF12 centrados en GW Tacna Centro
      const rings = [
        { km: 5.2, fill: 'rgba(182, 122, 37, 0.05)', stroke: '#b99352', tag: 'SF12', legend: 'SF12 · ≤ 5,2 km · SNR ≥ -20,0 dB' },
        { km: 3.6, fill: 'rgba(34, 106, 83, 0.07)', stroke: '#4d9277', tag: 'SF9', legend: 'SF9 · ≤ 3,6 km · SNR ≥ -12,5 dB' },
        { km: 2.3, fill: 'rgba(23, 100, 131, 0.09)', stroke: '#2e80a1', tag: 'SF7', legend: 'SF7 · ≤ 2,3 km · SNR ≥ -7,5 dB' }
      ];
      const tagAngle = 142 * Math.PI / 180;
      for (const ring of rings) {
        const rPx = ring.km * pxPerKm;
        ctx.save();
        ctx.beginPath(); ctx.arc(gw.x, gw.y, rPx, 0, Math.PI * 2);
        ctx.fillStyle = ring.fill; ctx.fill();
        ctx.setLineDash([5, 4]);
        ctx.strokeStyle = ring.stroke; ctx.lineWidth = 1.2; ctx.stroke();
        ctx.restore();
        const lx = gw.x + Math.cos(tagAngle) * rPx;
        const ly = gw.y + Math.sin(tagAngle) * rPx;
        drawBadge(ctx, lx, ly, ring.tag, '#ffffffde', '#26493c', ring.stroke);
      }

      // Enlaces y badges RF desplazados fuera de líneas y nodos
      const pts = {};
      for (const [id, farm] of Object.entries(Agronomia.FARMS)) {
        const pt = toXY(farm);
        pts[id] = pt;
        const area = areas.find(a => a.id === id);
        const online = Boolean(connected && area?.online);
        if (id !== 'tacna-centro') {
          drawLink(ctx, pt, gw, null, online, !online, '#226a53');
          const distKm = Agronomia.distanceBetween(gwFarm, farm) / 1000;
          const midX = (pt.x + gw.x) / 2, midY = (pt.y + gw.y) / 2;
          const rfText = area?.last?.rf ? 'SF' + area.last.rf.sf + ' · ' + area.last.rf.rssi + ' dBm' : format(distKm, 2) + ' km';
          const bx = id === 'tacna-este' ? midX : midX + 62;
          const by = id === 'tacna-este' ? midY - 22 : midY;
          drawBadge(ctx, bx, by, rfText, online ? '#e6f5ed' : '#eef2ef', '#174535', online ? '#9fd0b9' : '#cfd9d3');
        }
      }

      // Animaciones RF en mapa
      let activeSummary = '';
      for (const pulse of pulses) {
        const st = pulseHopState(pulse, now);
        if (!st || pulse.kind !== 'lorawan') continue;
        const pt = pts[pulse.farmId];
        if (!pt) continue;
        if (st.hop === 0) {
          drawRfWaves(ctx, pt.x, pt.y, st.t, '#226a53');
          const px = pt.x + (gw.x - pt.x) * st.t, py = pt.y + (gw.y - pt.y) * st.t;
          drawPacketPill(ctx, px, py, 'SF' + (pulse.rf?.sf || '?') + ' · 46B', '#226a53');
          activeSummary = 'Radioenlace activo: ' + pulse.farmName + ' ➔ Gateway Tacna Centro (' + (pulse.rf?.rssi ?? '?') + ' dBm)';
        } else {
          drawRfWaves(ctx, gw.x, gw.y, st.t, '#176483');
          activeSummary = 'Backhaul GW ➔ ChirpStack ➔ MQTT ➔ Node-RED (' + pulse.farmName + ')';
        }
      }

      // Puntos y tarjetas cardinales sin solapamiento
      for (const [id, farm] of Object.entries(Agronomia.FARMS)) {
        const pt = pts[id];
        const area = areas.find(a => a.id === id);
        const online = Boolean(connected && area?.online);
        ctx.save();
        ctx.fillStyle = id === 'tacna-centro' ? '#176483' : online ? '#226a53' : '#6f8279';
        ctx.beginPath(); ctx.arc(pt.x, pt.y, id === 'tacna-centro' ? 9 : 7, 0, Math.PI * 2); ctx.fill();
        ctx.lineWidth = 2; ctx.strokeStyle = '#ffffff'; ctx.stroke();
        ctx.restore();

        const distKm = Agronomia.distanceBetween(gwFarm, farm) / 1000;
        const title = id === 'tacna-centro' ? 'Tacna Centro (GW)' : farm.name;
        const sub = id === 'tacna-centro'
          ? '70b3d57e · ESP32'
          : format(distKm, 2) + ' km · ' + (area?.last?.source === 'lorawan' ? 'LoRaWAN' : area?.last?.source === 'packet-tracer' ? 'Packet Tracer' : 'Pendiente');
        const border = id === 'tacna-centro' ? '#95c4d6' : null;
        if (id === 'tacna-centro') drawGeoCard(ctx, pt.x - 16, pt.y, 'right', title, sub, online, border);
        else if (id === 'tacna-norte') drawGeoCard(ctx, pt.x, pt.y - 30, 'center', title, sub, online);
        else if (id === 'tacna-sur') drawGeoCard(ctx, pt.x, pt.y + 30, 'center', title, sub, online);
        else drawGeoCard(ctx, pt.x + 16, pt.y, 'left', title, sub, online);
      }

      // Leyenda limpia de anillos arriba a la izquierda
      roundRect(ctx, 14, 14, 214, 72, 7);
      ctx.fillStyle = '#ffffffeb';
      ctx.fill();
      ctx.strokeStyle = '#cadbd0';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.font = '700 10px system-ui, sans-serif';
      ctx.fillStyle = '#1b4235';
      ctx.textAlign = 'left';
      ctx.fillText('Anillos de sensibilidad RF', 24, 29);
      ctx.font = '10px system-ui, sans-serif';
      [...rings].reverse().forEach((ring, idx) => {
        const ly = 45 + idx * 16;
        ctx.fillStyle = ring.stroke;
        ctx.beginPath(); ctx.arc(28, ly - 3, 3.5, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#335247';
        ctx.fillText(ring.legend, 37, ly);
      });

      // Escala en km y norte
      const scaleX = w - 125, scaleY = h - 44;
      ctx.strokeStyle = '#1d4436'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(scaleX, scaleY); ctx.lineTo(scaleX + pxPerKm, scaleY);
      ctx.moveTo(scaleX, scaleY - 4); ctx.lineTo(scaleX, scaleY + 4);
      ctx.moveTo(scaleX + pxPerKm, scaleY - 4); ctx.lineTo(scaleX + pxPerKm, scaleY + 4);
      ctx.stroke();
      ctx.fillStyle = '#1d4436'; ctx.font = '700 10px system-ui, sans-serif'; ctx.textAlign = 'center';
      ctx.fillText('1 km', scaleX + pxPerKm / 2, scaleY - 6);
      ctx.fillText('N ▲', w - 28, 22);

      ctx.restore();

      roundRect(ctx, 10, h - 30, w - 20, 22, 6);
      ctx.fillStyle = activeSummary ? '#e6f3ec' : '#ebf1ec';
      ctx.fill();
      ctx.strokeStyle = '#d5e0d8'; ctx.lineWidth = 1; ctx.stroke();
      ctx.fillStyle = '#183f32'; ctx.font = '600 11px system-ui, sans-serif'; ctx.textAlign = 'left';
      ctx.fillText(activeSummary || 'Mapa de coordenadas Tacna · Anillos SF7 / SF9 / SF12 referenciales alrededor del Gateway Tacna Centro.', 20, h - 15);
    }

    function solveOspf() {
      const L = ospf.links;
      let norte = { reachable: false, backup: false, hops: [], pathKeys: [], cost: null, rttMs: null, nextHop: 'Sin ruta' };
      if (!L.lanN) {
        norte.reason = 'LAN Norte desconectada';
      } else if (L.tn) {
        norte = { reachable: true, backup: false, hops: ['central', 'rTacna', 'rNorte', 'pcNorte'], pathKeys: ['tn', 'lanN'], cost: 11, rttMs: 12, nextHop: 'Gi0/0 → R-NORTE' };
      } else if (L.ts && L.ns) {
        norte = { reachable: true, backup: true, hops: ['central', 'rTacna', 'rSur', 'rNorte', 'pcNorte'], pathKeys: ['ts', 'ns', 'lanN'], cost: 31, rttMs: 28, nextHop: 'Gi0/1 → R-SUR → R-NORTE (respaldo)' };
      } else {
        norte.reason = 'Subred aislada';
      }

      let sur = { reachable: false, backup: false, hops: [], pathKeys: [], cost: null, rttMs: null, nextHop: 'Sin ruta' };
      if (L.ts) {
        sur = { reachable: true, backup: false, hops: ['central', 'rTacna', 'rSur', 'pcSur'], pathKeys: ['ts', 'lanS'], cost: 11, rttMs: 14, nextHop: 'Gi0/1 → R-SUR' };
      } else if (L.tn && L.ns) {
        sur = { reachable: true, backup: true, hops: ['central', 'rTacna', 'rNorte', 'rSur', 'pcSur'], pathKeys: ['tn', 'ns', 'lanS'], cost: 31, rttMs: 30, nextHop: 'Gi0/0 → R-NORTE → R-SUR (respaldo)' };
      } else {
        sur.reason = 'Subred aislada';
      }

      const backupInUse = (norte.reachable && norte.backup) || (sur.reachable && sur.backup);
      const allReachable = norte.reachable && sur.reachable;
      return { links: { ...L }, norte, sur, backupInUse, allReachable };
    }

    function distToSegment(px, py, x1, y1, x2, y2) {
      const dx = x2 - x1, dy = y2 - y1;
      const len2 = dx * dx + dy * dy;
      if (!len2) return Math.hypot(px - x1, py - y1);
      const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / len2));
      return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
    }

    function drawRouterNode(ctx, node, activeGlow) {
      const r = 21;
      ctx.save();
      if (activeGlow > 0) {
        ctx.shadowColor = node.accent || '#226a53';
        ctx.shadowBlur = 14 * activeGlow;
      }
      ctx.beginPath();
      ctx.arc(node.x, node.y, r, 0, Math.PI * 2);
      ctx.fillStyle = node.online ? '#1b5a47' : '#73857c';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();

      // Cruz de router en blanco
      ctx.strokeStyle = '#e5f5ec';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(node.x - 10, node.y); ctx.lineTo(node.x + 10, node.y);
      ctx.moveTo(node.x, node.y - 10); ctx.lineTo(node.x, node.y + 10);
      ctx.stroke();
      ctx.restore();

      // Etiqueta inferior
      drawBadge(ctx, node.x, node.y + r + 14, node.title + ' · ' + node.sub, '#ffffffeb', '#143328', node.online ? '#9fd0b9' : '#ccd7d0');
    }

    function drawOspfTopology(ctx, w, h, now) {
      const state = solveOspf();
      ospf.hitSegments = [];

      ctx.fillStyle = '#f3f7f3';
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = '#e5ede6';
      ctx.lineWidth = 1;
      for (let gx = 24; gx < w; gx += 32) {
        ctx.beginPath(); ctx.moveTo(gx, 0); ctx.lineTo(gx, h); ctx.stroke();
      }
      for (let gy = 24; gy < h; gy += 32) {
        ctx.beginPath(); ctx.moveTo(0, gy); ctx.lineTo(w, gy); ctx.stroke();
      }

      // Fondos de subred /24
      const zones = [
        { x: 14, y: 12, zw: w * 0.27, zh: (h - 52) * 0.48, title: 'LAN NORTE · 10.40.10.0/24', fill: '#e8f3ec', border: '#c4dccd' },
        { x: 14, y: 18 + (h - 52) * 0.50, zw: w * 0.27, zh: (h - 52) * 0.48, title: 'LAN SUR · 10.40.20.0/24', fill: '#e8f3ec', border: '#c4dccd' },
        { x: w * 0.30, y: 12, zw: w * 0.38, zh: h - 50, title: 'NÚCLEO OSPF ÁREA 0 · ENLACES PUNTO A PUNTO', fill: '#f6faf6', border: '#d2e2d7' },
        { x: w * 0.70, y: 12, zw: w * 0.285, zh: h - 50, title: 'LAN CENTRAL / VPS · 10.40.30.0/24', fill: '#e9f2f6', border: '#c4dbe4' }
      ];
      for (const z of zones) {
        roundRect(ctx, z.x, z.y, z.zw, z.zh, 9);
        ctx.fillStyle = z.fill;
        ctx.fill();
        ctx.strokeStyle = z.border;
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.fillStyle = '#33594a';
        ctx.font = '700 10px system-ui, sans-serif';
        ctx.textAlign = 'left';
        ctx.fillText(z.title, z.x + 10, z.y + 18);
      }

      const bodyH = h - 50;
      const yAt = f => 20 + bodyH * f;
      const nw = Math.min(168, Math.max(122, w * 0.19));
      const nodes = {
        pcNorte: { x: w * 0.145, y: yAt(0.28), w: nw, h: 46, icon: 'antenna', title: 'Estación Norte', sub: '10.40.10.10 · HTTP', online: ospf.links.lanN, accent: '#226a53' },
        pcSur: { x: w * 0.145, y: yAt(0.76), w: nw, h: 46, icon: 'antenna', title: 'Estación Sur', sub: '10.40.20.10 · HTTP', online: true, accent: '#226a53' },
        rNorte: { x: w * 0.39, y: yAt(0.28), title: 'R-NORTE', sub: '10.40.10.1', online: ospf.links.tn || (ospf.links.ts && ospf.links.ns), accent: '#226a53' },
        rSur: { x: w * 0.39, y: yAt(0.76), title: 'R-SUR', sub: '10.40.20.1', online: ospf.links.ts || (ospf.links.tn && ospf.links.ns), accent: '#226a53' },
        rTacna: { x: w * 0.60, y: yAt(0.52), title: 'R-TACNA', sub: '10.40.30.1', online: true, accent: '#176483' },
        central: { x: w * 0.84, y: yAt(0.52), w: nw, h: 48, icon: 'server', title: 'Caddy / Pasarela', sub: '10.40.30.10 :8443', online: true, accent: '#176483' },
        nodered: { x: w * 0.84, y: yAt(0.25), w: nw, h: 42, icon: 'broker', title: 'Node-RED', sub: '10.40.30.20 :1880', online: true, accent: '#1d5d48' },
        sql: { x: w * 0.84, y: yAt(0.79), w: nw, h: 42, icon: 'db', title: 'TimescaleDB', sub: '10.40.30.30 :5432', online: true, accent: '#176483' }
      };

      const activeLinks = new Set([...state.norte.pathKeys, ...state.sur.pathKeys]);
      const segments = [
        { key: 'lanN', toggleable: true, p0: { x: nodes.pcNorte.x + nw / 2, y: nodes.pcNorte.y }, p1: { x: nodes.rNorte.x - 22, y: nodes.rNorte.y }, label: 'Fa0/0 · C:1', up: ospf.links.lanN },
        { key: 'lanS', toggleable: false, p0: { x: nodes.pcSur.x + nw / 2, y: nodes.pcSur.y }, p1: { x: nodes.rSur.x - 22, y: nodes.rSur.y }, label: 'Fa0/0 · C:1', up: true },
        { key: 'tn', toggleable: true, p0: { x: nodes.rNorte.x + 18, y: nodes.rNorte.y + 10 }, p1: { x: nodes.rTacna.x - 18, y: nodes.rTacna.y - 10 }, label: 'Gi0/0 · C:10', up: ospf.links.tn },
        { key: 'ts', toggleable: true, p0: { x: nodes.rSur.x + 18, y: nodes.rSur.y - 10 }, p1: { x: nodes.rTacna.x - 18, y: nodes.rTacna.y + 10 }, label: 'Gi0/1 · C:10', up: ospf.links.ts },
        { key: 'ns', toggleable: true, p0: { x: nodes.rNorte.x, y: nodes.rNorte.y + 22 }, p1: { x: nodes.rSur.x, y: nodes.rSur.y - 22 }, label: 'Gi0/2 · C:20 (Respaldo)', up: ospf.links.ns },
        { key: 'lanC', toggleable: false, p0: { x: nodes.rTacna.x + 22, y: nodes.rTacna.y }, p1: { x: nodes.central.x - nw / 2, y: nodes.central.y }, label: '10.40.30.0/24', up: true }
      ];

      // Enlaces internos en LAN Central
      drawLink(ctx, { x: nodes.central.x, y: nodes.central.y - 24 }, { x: nodes.nodered.x, y: nodes.nodered.y + 21 }, null, true, false, '#176483');
      drawLink(ctx, { x: nodes.central.x, y: nodes.central.y + 24 }, { x: nodes.sql.x, y: nodes.sql.y - 21 }, null, true, false, '#176483');

      for (const seg of segments) {
        const isBackupEdge = seg.key === 'ns' && state.backupInUse && seg.up;
        const isBackupRoute = state.backupInUse && activeLinks.has(seg.key) && (
          (state.norte.backup && state.norte.pathKeys.includes(seg.key)) ||
          (state.sur.backup && state.sur.pathKeys.includes(seg.key))
        );
        let color = '#226a53';
        let dashed = false;
        let width = 2.4;
        if (!seg.up) {
          color = '#b24334';
          dashed = true;
          width = 2;
        } else if (isBackupEdge || (isBackupRoute && seg.key === 'ns')) {
          color = '#b67a25';
          width = 3;
        } else if (seg.key === 'ns') {
          color = '#7b9489';
          dashed = true;
          width = 1.7;
        } else if (activeLinks.has(seg.key)) {
          color = isBackupRoute ? '#b67a25' : '#226a53';
          width = 2.8;
        }

        ctx.save();
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        if (dashed) ctx.setLineDash([6, 5]);
        ctx.beginPath();
        ctx.moveTo(seg.p0.x, seg.p0.y);
        ctx.lineTo(seg.p1.x, seg.p1.y);
        ctx.stroke();
        ctx.restore();

        const mx = (seg.p0.x + seg.p1.x) / 2;
        const my = (seg.p0.y + seg.p1.y) / 2 + (seg.key === 'ns' ? 0 : seg.key === 'tn' ? -13 : seg.key === 'ts' ? 14 : -14);
        if (!seg.up) {
          drawBadge(ctx, mx, my, '✕ DOWN · ' + seg.label.split(' · ')[0], '#fce9e3', '#962f22', '#e8b3aa');
        } else if (seg.key === 'ns' && state.backupInUse) {
          drawBadge(ctx, mx, my, '★ RESPALDO ACTIVO · C:20', '#fff2db', '#885310', '#e8c88c');
        } else {
          drawBadge(ctx, mx, my, seg.label, '#ffffffeb', '#26493c', '#c8dbd0');
        }

        if (seg.toggleable) ospf.hitSegments.push({ key: seg.key, p0: seg.p0, p1: seg.p1 });
      }

      // Animaciones ICMP / Traceroute / HTTP
      const glows = {};
      let activeSummary = '';
      for (const pulse of ospf.pulses) {
        const elapsed = now - pulse.started;
        const total = pulse.durationMs;
        if (elapsed < 0 || elapsed >= total) continue;
        const hops = pulse.hops;
        if (hops.length < 2) continue;
        const segCount = hops.length - 1;
        const prog = (elapsed / total) * segCount;
        const idx = Math.min(segCount - 1, Math.floor(prog));
        const t = prog - idx;
        const a = nodes[hops[idx]];
        const b = nodes[hops[idx + 1]];
        if (!a || !b) continue;
        glows[hops[idx]] = 0.8;
        glows[hops[idx + 1]] = 0.8;
        drawPacketPill(ctx, a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, pulse.label, pulse.color);
        activeSummary = pulse.summary;
      }

      drawBox(ctx, nodes.pcNorte, glows.pcNorte || 0);
      drawBox(ctx, nodes.pcSur, glows.pcSur || 0);
      drawBox(ctx, nodes.central, glows.central || 0);
      drawBox(ctx, nodes.nodered, glows.nodered || 0);
      drawBox(ctx, nodes.sql, glows.sql || 0);
      drawRouterNode(ctx, nodes.rNorte, glows.rNorte || 0);
      drawRouterNode(ctx, nodes.rSur, glows.rSur || 0);
      drawRouterNode(ctx, nodes.rTacna, glows.rTacna || 0);

      roundRect(ctx, 10, h - 30, w - 20, 22, 6);
      ctx.fillStyle = activeSummary ? '#e6f3ec' : state.backupInUse ? '#fff2db' : !state.allReachable ? '#fce9e3' : '#ebf1ec';
      ctx.fill();
      ctx.strokeStyle = '#d5e0d8';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = '#183f32';
      ctx.font = '600 11px system-ui, sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText(
        activeSummary || 'Simulador OSPF interactivo · Haz clic en un enlace punto a punto (Gi0/0, Gi0/1, Gi0/2) o usa los interruptores para probar conmutación.',
        20, h - 15
      );
    }

    function renderOspfPanel() {
      const stateEl = find('ospf-state');
      const rowsEl = find('ospf-route-rows');
      const cliEl = find('ospf-cli');
      if (!stateEl || !rowsEl || !cliEl) return;
      const st = solveOspf();

      if (!st.allReachable) {
        stateEl.textContent = 'Subred aislada · Corte activo';
        stateEl.className = 'pill offline';
      } else if (st.backupInUse) {
        stateEl.textContent = 'OSPF conmutado · Respaldo';
        stateEl.className = 'pill queued';
      } else {
        stateEl.textContent = 'OSPF convergido · Primaria';
        stateEl.className = 'pill online';
      }

      const defs = [
        ['10.40.10.0/24 (Norte)', st.norte],
        ['10.40.20.0/24 (Sur)', st.sur]
      ];
      rowsEl.replaceChildren(...defs.map(([subnet, r]) => {
        const tr = document.createElement('tr');
        tr.append(
          cell('th', subnet),
          cell('td', r.reachable ? r.nextHop : r.reason),
          cell('td', r.reachable ? String(r.cost) : '∞'),
          cell('td', r.reachable ? r.rttMs + ' ms' : 'Timeout')
        );
        return tr;
      }));

      cliEl.textContent = ospf.cli;
      const mapIds = { tn: 'ospf-link-tn', ts: 'ospf-link-ts', ns: 'ospf-link-ns', lanN: 'ospf-link-lan-n' };
      for (const [k, id] of Object.entries(mapIds)) {
        const el = find(id);
        if (el) el.checked = ospf.links[k];
      }
    }

    function switchToOspfMode() {
      if (mode === 'ospf') return;
      mode = 'ospf';
      if (typeof document !== 'undefined') {
        document.querySelectorAll('[data-map-mode]').forEach(item => {
          const active = item.dataset.mapMode === 'ospf';
          item.classList.toggle('is-active', active);
          item.setAttribute('aria-pressed', active ? 'true' : 'false');
        });
      }
    }

    function spawnOspfPulse(hops, label, color, summary, durationMs = 1500) {
      if (!reducedMotion() && hops.length >= 2) {
        ospf.pulses.push({ hops, label, color, summary, started: performance.now(), durationMs });
        while (ospf.pulses.length > 6) ospf.pulses.shift();
        ensureAnimation();
      }
    }

    function triggerOspfAction(action) {
      switchToOspfMode();
      const st = solveOspf();
      if (action === 'reset') {
        ospf.links = { tn: true, ts: true, ns: true, lanN: true };
        const fresh = solveOspf();
        ospf.cli = 'R-TACNA# no shutdown (todos los enlaces restaurados)\nOSPF FULL/DR en Gi0/0 (Norte, costo 10) y Gi0/1 (Sur, costo 10)\nConvergencia primaria activa: Norte ' + fresh.norte.rttMs + ' ms · Sur ' + fresh.sur.rttMs + ' ms.';
        renderOspfPanel();
        drawCanvas();
        return;
      }

      if (action === 'ping') {
        if (st.norte.reachable) {
          const rev = [...st.norte.hops, ...[...st.norte.hops].slice(0, -1).reverse()];
          spawnOspfPulse(rev, 'ICMP', '#176483', 'Ping ICMP 10.40.30.10 ⇄ 10.40.10.10 · RTT ' + st.norte.rttMs + ' ms (' + (st.norte.backup ? 'vía respaldo R-SUR' : 'ruta primaria') + ')', 1650);
          ospf.cli = 'PC-CENTRAL> ping 10.40.10.10\nRespuesta desde 10.40.10.10: bytes=32 tiempo=' + st.norte.rttMs + 'ms TTL=' + (64 - (st.norte.hops.length - 1)) + '\nPaquetes: enviados = 4, recibidos = 4, perdidos = 0 (0% perdidos)';
        } else {
          ospf.cli = 'PC-CENTRAL> ping 10.40.10.10\nTiempo de espera agotado para esta solicitud (100% perdidos: ' + st.norte.reason + ').';
        }
      } else if (action === 'trace') {
        if (st.norte.reachable) {
          spawnOspfPulse(st.norte.hops, 'TRACE', '#226a53', 'Traceroute hacia 10.40.10.10: ' + st.norte.hops.length + ' saltos (costo OSPF ' + st.norte.cost + ')', 1550);
          const hopIp = {
            central: '10.40.30.10 [Pasarela]',
            rTacna: '10.40.30.1  [R-TACNA]',
            rSur: '10.40.23.2  [R-SUR · Respaldo]',
            rNorte: '10.40.12.1  [R-NORTE]',
            pcNorte: '10.40.10.10 [Estación Norte]'
          };
          ospf.cli = 'PC-CENTRAL> tracert 10.40.10.10\n' + st.norte.hops.slice(1).map((h, i) => '  ' + (i + 1) + '   ' + Math.round(st.norte.rttMs * (i + 1) / (st.norte.hops.length - 1)) + ' ms   ' + hopIp[h]).join('\n');
        } else {
          ospf.cli = 'PC-CENTRAL> tracert 10.40.10.10\n  1   1 ms   10.40.30.1 [R-TACNA] -> Destino inaccesible.';
        }
      } else if (action === 'http') {
        const lines = [];
        if (st.norte.reachable) {
          spawnOspfPulse([...st.norte.hops].reverse(), 'HTTP 200', '#226a53', 'POST HTTP /riegoguard/red desde Norte y Sur hacia 10.40.30.10', 1600);
          lines.push('Norte (10.40.10.10) -> POST HTTPS 200 OK · RTT ' + (st.norte.rttMs + 4) + ' ms');
        } else {
          lines.push('Norte (10.40.10.10) -> ERR_HOST_UNREACHABLE (' + st.norte.reason + ')');
        }
        if (st.sur.reachable) {
          spawnOspfPulse([...st.sur.hops].reverse(), 'HTTP 200', '#1d5d48', 'POST HTTP /riegoguard/red desde Sur (' + (st.sur.backup ? 'vía R-NORTE' : 'directo') + ')', 1600);
          lines.push('Sur   (10.40.20.10) -> POST HTTPS 200 OK · RTT ' + (st.sur.rttMs + 4) + ' ms');
        } else {
          lines.push('Sur   (10.40.20.10) -> ERR_HOST_UNREACHABLE (' + st.sur.reason + ')');
        }
        ospf.cli = 'PASARELA> ciclo telemetría HTTP\n' + lines.join('\n');
      }
      renderOspfPanel();
      drawCanvas();
    }

    function drawCanvas(now = performance.now()) {
      const canvas = find('network-map');
      if (!canvas) return;
      const width = canvas.clientWidth;
      if (!width) return;
      const height = canvas.clientHeight || 460;
      const ratio = Math.min(devicePixelRatio || 1, 2);
      if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
        canvas.width = width * ratio;
        canvas.height = height * ratio;
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.save();
      ctx.scale(ratio, ratio);
      const data = latestData || { central: [] };
      if (mode === 'geo') drawGeoMap(ctx, width, height, data, latestConnected, now);
      else if (mode === 'ospf') drawOspfTopology(ctx, width, height, now);
      else drawTopology(ctx, width, height, data, latestConnected, now);
      ctx.restore();
    }

    function renderSpectrum(frames) {
      const container = find('lora-spectrum');
      if (!container || typeof LoRaWAN?.AU915_CHANNELS === 'undefined') return;
      const latestFreq = frames[0]?.rf?.frequency;
      const counts = LoRaWAN.AU915_CHANNELS.map(freq => {
        const hits = frames.filter(f => Number.isFinite(f.rf?.frequency) && Math.abs(f.rf.frequency - freq) < 0.05);
        return { freq, count: hits.length, lastSf: hits[0]?.rf?.sf || null, active: Number.isFinite(latestFreq) && Math.abs(latestFreq - freq) < 0.05 };
      });
      const maxCount = Math.max(1, ...counts.map(c => c.count));
      const sig = JSON.stringify(counts);
      if (sig === lastSpectrumSignature) return;
      lastSpectrumSignature = sig;

      const nodes = counts.map((ch, idx) => {
        const box = document.createElement('div');
        box.className = 'spectrum-ch' + (ch.active ? ' is-active' : '');
        const head = cell('span', 'Ch ' + idx + ' · ' + format(ch.freq, 1), 'spectrum-freq');
        const track = document.createElement('div');
        track.className = 'spectrum-bar-track';
        const bar = document.createElement('span');
        bar.className = 'spectrum-bar';
        bar.style.height = ch.count ? Math.max(22, Math.round((ch.count / maxCount) * 100)) + '%' : '10%';
        track.appendChild(bar);
        const meta = cell('span', ch.count ? ch.count + (ch.count === 1 ? ' trama' : ' tramas') + ' · SF' + ch.lastSf : '0 tramas', 'spectrum-meta');
        box.append(head, track, meta);
        return box;
      });
      container.replaceChildren(...nodes);
    }

    function layerCard(title, pairs, extraNode) {
      const card = document.createElement('div');
      card.className = 'lora-layer-card';
      card.appendChild(cell('h3', title));
      const dl = document.createElement('dl');
      dl.className = 'layer-kv';
      for (const [label, value] of pairs) {
        const wrap = document.createElement('div');
        wrap.append(cell('dt', label), cell('dd', value));
        dl.appendChild(wrap);
      }
      card.appendChild(dl);
      if (extraNode) card.appendChild(extraNode);
      return card;
    }

    function renderFrameDetail(frame) {
      const container = find('lora-frame-detail');
      if (!container) return;
      if (!frame) {
        container.replaceChildren(cell('div', 'Esperando el primer uplink LoRaWAN aceptado por ChirpStack → MQTT → Node-RED. Cuando ingrese una trama aparecerán aquí sus capas PHY, MAC y los 46 bytes binarios RG3.', 'lora-empty'));
        return;
      }
      const rf = frame.rf || {};
      const farm = Agronomia.FARMS[frame.farm];
      const distKm = farm ? Agronomia.distanceBetween(Agronomia.FARMS['tacna-centro'], farm) / 1000 : null;
      const minSnr = Number.isFinite(rf.sf) && typeof LoRaWAN?.sensitivity === 'function' ? LoRaWAN.sensitivity(rf.sf) : null;
      const margin = Number.isFinite(rf.snr) && Number.isFinite(minSnr) ? rf.snr - minSnr : null;

      let snrBar = null;
      if (margin !== null) {
        snrBar = document.createElement('div');
        snrBar.className = 'snr-margin-wrap';
        const pct = Math.max(6, Math.min(100, Math.round((margin / 25) * 100)));
        snrBar.appendChild(cell('span', 'Margen sobre sensibilidad SF' + rf.sf + ' (' + format(minSnr, 1) + ' dB): ' + (margin >= 0 ? '+' : '') + format(margin, 1) + ' dB'));
        const track = document.createElement('div');
        track.className = 'snr-margin-track';
        const fill = document.createElement('div');
        fill.className = 'snr-margin-fill' + (margin < 3 ? ' is-tight' : '');
        fill.style.width = pct + '%';
        track.appendChild(fill);
        snrBar.appendChild(track);
      }

      const phy = layerCard('Capa Física (PHY · AU915)', [
        ['Frecuencia / BW', (Number.isFinite(rf.frequency) ? format(rf.frequency, 1) + ' MHz' : '—') + ' / ' + (rf.bandwidth ? rf.bandwidth / 1000 + ' kHz' : '125 kHz')],
        ['Spreading Factor', rf.sf ? 'SF' + rf.sf : '—'],
        ['RSSI / SNR', (Number.isFinite(rf.rssi) ? format(rf.rssi, 1) + ' dBm' : '—') + ' / ' + (Number.isFinite(rf.snr) ? format(rf.snr, 1) + ' dB' : '—')],
        ['Time-on-Air', Number.isFinite(rf.toaMs) ? format(rf.toaMs, 1) + ' ms' : '—'],
        ['Distancia GW', distKm !== null ? format(distKm, 2) + ' km' : '—'],
        ['Tamaño PHY', (rf.payloadBytes || 46) + ' B app (+13 B LoRa)']
      ], snrBar);

      const mac = layerCard('Capa MAC (LoRaWAN 1.0.3 OTAA)', [
        ['DevEUI', rf.devEui || '—'],
        ['DevAddr', rf.devAddr || 'Sesión OTAA'],
        ['GatewayID', rf.gatewayId || '—'],
        ['FPort / FCnt', 'FPort ' + (rf.fPort || 10) + ' · FCnt #' + (rf.fcnt ?? '—')],
        ['Huecos FCnt', String(rf.missing ?? 0)],
        ['Latencia total', Number.isFinite(rf.latencyMs) ? format(rf.latencyMs, 0) + ' ms' : '—']
      ]);

      const payloadBox = document.createElement('div');
      payloadBox.className = 'lora-layer-card';
      payloadBox.appendChild(cell('h3', 'Payload binario RG3 · 46 bytes (Hexadecimal)'));
      const hex = resolveHex(frame);
      const segments = hex && typeof LoRaWAN?.describeFrame === 'function' ? LoRaWAN.describeFrame(hex) : null;
      if (segments) {
        const legend = document.createElement('div');
        legend.className = 'hex-legend';
        for (const [cls, label] of [['seg-ver', 'Versión'], ['seg-valve', 'Válvula/Diseño'], ['seg-air', 'Clima'], ['seg-hyd', 'Hidráulica'], ['seg-time', 'Timestamp'], ['seg-adc', '16 ADC'], ['seg-fault', 'Avería FFFF']]) {
          legend.appendChild(cell('span', label, 'hex-tag ' + cls));
        }
        payloadBox.appendChild(legend);

        const grid = document.createElement('div');
        grid.className = 'hex-grid';
        for (const seg of segments) {
          if (seg.key !== 'adc') {
            const chip = document.createElement('span');
            chip.className = 'hex-chip ' + seg.cls;
            chip.title = seg.label + ' (' + seg.range + '): ' + seg.detail;
            chip.append(cell('b', seg.bytes.match(/../g).join(' ')), cell('small', seg.range + ' · ' + seg.label));
            grid.appendChild(chip);
          } else {
            for (const probe of seg.probes) {
              const chip = document.createElement('span');
              chip.className = 'hex-chip ' + (probe.fault ? 'seg-fault' : 'seg-adc');
              chip.title = probe.id + ': ' + (probe.fault ? 'Avería (0xFFFF)' : 'ADC ' + probe.adc);
              chip.append(cell('b', probe.hex.slice(0, 2) + ' ' + probe.hex.slice(2, 4)), cell('small', probe.id));
              grid.appendChild(chip);
            }
          }
        }
        payloadBox.appendChild(grid);
      } else {
        payloadBox.appendChild(cell('p', 'Payload binario no adjunto en este paquete.', 'network-note'));
      }

      const soilText = Array.isArray(frame.soil)
        ? frame.soil.map((v, i) => 'S' + (i + 1) + ' ' + (v === null ? '—' : format(v, 1) + '%')).join(' · ')
        : '—';
      const summary = cell('p', (farm?.name || frame.farm) + ' · Válvula: ' + (frame.valve ? 'S' + frame.valve : 'Cerrada')
        + ' · Caudal ' + format(frame.flow || 0, 1) + ' L/min · Presión ' + format(frame.pressure || 0, 2) + ' bar'
        + ' · Aire ' + (frame.air?.temperature ?? '—') + ' °C / ' + (frame.air?.humidity ?? '—') + ' %'
        + (frame.validProbes != null ? ' · Sondas ' + frame.validProbes + '/16' : '')
        + ' · Calibrado: ' + soilText, 'decoded-summary');
      payloadBox.appendChild(summary);

      container.replaceChildren(phy, mac, payloadBox);
    }

    function renderInspector(frames) {
      const countPill = find('lora-frame-count');
      if (countPill) {
        countPill.className = 'pill ' + (frames.length ? 'online' : 'neutral');
        const label = countPill.querySelector('span') || countPill;
        label.textContent = frames.length === 1 ? '1 trama' : frames.length + ' tramas';
      }
      const replayBtn = find('network-replay');
      if (replayBtn) replayBtn.disabled = frames.length === 0;

      if (!frames.length) selectedFrameId = null;
      else if (!frames.some(f => f.id === selectedFrameId)) selectedFrameId = frames[0].id;

      const sig = frames.map(f => f.id).join('|') + '::' + (selectedFrameId || '');
      if (sig === lastInspectorSignature) return;
      lastInspectorSignature = sig;

      const tbody = find('lora-frame-rows');
      if (tbody) {
        if (!frames.length) {
          const emptyRow = document.createElement('tr');
          const td = cell('td', 'Sin tramas LoRaWAN recibidas aún.');
          td.colSpan = 7;
          emptyRow.appendChild(td);
          tbody.replaceChildren(emptyRow);
        } else {
          const rows = frames.map(frame => {
            const rf = frame.rf || {};
            const tr = document.createElement('tr');
            if (frame.id === selectedFrameId) tr.className = 'is-selected';
            tr.addEventListener('click', () => {
              selectedFrameId = frame.id;
              renderInspector(frames);
            });
            const timeLabel = frame.at ? new Date(frame.at).toLocaleTimeString('es-PE', { hour12: false }) : '—';
            const farmLabel = (Agronomia.FARMS[frame.farm]?.name || frame.farm).replace('Tacna ', '');
            const actionTd = document.createElement('td');
            const play = document.createElement('button');
            play.type = 'button';
            play.className = 'frame-play-btn';
            play.title = 'Animar esta trama en el diagrama';
            play.textContent = '▶';
            play.addEventListener('click', (event) => {
              event.stopPropagation();
              selectedFrameId = frame.id;
              renderInspector(frames);
              replayFrame(frame);
            });
            actionTd.appendChild(play);
            tr.append(
              cell('th', timeLabel),
              cell('td', farmLabel),
              cell('td', '#' + (rf.fcnt ?? '—')),
              cell('td', (rf.sf ? 'SF' + rf.sf : '—') + ' · ' + (Number.isFinite(rf.frequency) ? format(rf.frequency, 1) : '—')),
              cell('td', (Number.isFinite(rf.rssi) ? format(rf.rssi, 0) : '—') + ' / ' + (Number.isFinite(rf.snr) ? format(rf.snr, 1) : '—')),
              cell('td', Number.isFinite(rf.toaMs) ? format(rf.toaMs, 0) + ' ms' : '—'),
              actionTd
            );
            return tr;
          });
          tbody.replaceChildren(...rows);
        }
      }
      renderFrameDetail(frames.find(f => f.id === selectedFrameId) || null);
    }

    function bindToolbar() {
      if (typeof document !== 'undefined') {
        document.querySelectorAll('[data-map-mode]').forEach(btn => {
          btn.addEventListener('click', () => {
            const next = btn.dataset.mapMode;
            mode = next === 'geo' ? 'geo' : next === 'ospf' ? 'ospf' : 'topology';
            document.querySelectorAll('[data-map-mode]').forEach(item => {
              const active = item === btn;
              item.classList.toggle('is-active', active);
              item.setAttribute('aria-pressed', active ? 'true' : 'false');
            });
            drawCanvas();
          });
        });
      }
      const toggleMap = { 'ospf-link-tn': 'tn', 'ospf-link-ts': 'ts', 'ospf-link-ns': 'ns', 'ospf-link-lan-n': 'lanN' };
      const toggleLabels = { tn: 'R-TACNA ↔ R-NORTE (Gi0/0)', ts: 'R-TACNA ↔ R-SUR (Gi0/1)', ns: 'Respaldo R-NORTE ↔ R-SUR (Gi0/2)', lanN: 'LAN Norte 10.40.10.0/24' };
      for (const [id, key] of Object.entries(toggleMap)) {
        const el = find(id);
        if (el) {
          el.addEventListener('change', () => {
            ospf.links[key] = el.checked;
            switchToOspfMode();
            const st = solveOspf();
            ospf.cli = 'Enlace ' + toggleLabels[key] + ': ' + (el.checked ? 'UP (no shutdown)' : 'DOWN (shutdown)') + '\n'
              + (st.backupInUse ? 'OSPF recalculado: ruta de respaldo activa (costo 31).'
                : st.allReachable ? 'OSPF convergido en ruta primaria (costo 11).'
                : 'ALERTA: ' + (st.norte.reason || st.sur.reason));
            renderOspfPanel();
            drawCanvas();
          });
        }
      }
      for (const [id, act] of [['ospf-ping', 'ping'], ['ospf-trace', 'trace'], ['ospf-http', 'http'], ['ospf-reset', 'reset']]) {
        const btn = find(id);
        if (btn) btn.addEventListener('click', () => triggerOspfAction(act));
      }
      const canvas = find('network-map');
      if (canvas) {
        canvas.addEventListener('click', (event) => {
          if (mode !== 'ospf' || !ospf.hitSegments.length) return;
          const rect = canvas.getBoundingClientRect();
          const px = event.clientX - rect.left;
          const py = event.clientY - rect.top;
          for (const seg of ospf.hitSegments) {
            if (distToSegment(px, py, seg.p0.x, seg.p0.y, seg.p1.x, seg.p1.y) <= 14) {
              ospf.links[seg.key] = !ospf.links[seg.key];
              const st = solveOspf();
              ospf.cli = 'Enlace ' + toggleLabels[seg.key] + ': ' + (ospf.links[seg.key] ? 'UP (no shutdown)' : 'DOWN (shutdown)') + '\n'
                + (st.backupInUse ? 'OSPF recalculado: ruta de respaldo activa (costo 31).'
                  : st.allReachable ? 'OSPF convergido en ruta primaria (costo 11).'
                  : 'ALERTA: ' + (st.norte.reason || st.sur.reason));
              renderOspfPanel();
              drawCanvas();
              break;
            }
          }
        });
      }
      renderOspfPanel();
      const replayBtn = find('network-replay');
      if (replayBtn) {
        replayBtn.addEventListener('click', () => {
          const frames = collectFrames(latestData);
          if (frames.length) replayFrame(frames.find(f => f.id === selectedFrameId) || frames[0]);
        });
      }
      if (typeof window !== 'undefined') {
        window.addEventListener('resize', () => {
          if (latestData) drawCanvas();
        });
      }
    }
    bindToolbar();

    function network(data, connected) {
      latestData = data;
      latestConnected = Boolean(connected);
      detectNewPackets(data, latestConnected);
      drawCanvas();

      const frames = collectFrames(data);
      renderSpectrum(frames);
      renderInspector(frames);

      const areas = data.central || [];
      const notes = [];
      const radio = areas.filter(a => latestConnected && a.online && a.last?.source === 'lorawan').length;
      notes.push(cell('p', 'LoRaWAN de extremo a extremo · ' + radio + '/3 parcelas con uplinks vigentes. '
        + (data.mqtt?.state === 'online' ? 'Suscripción MQTT conectada.' : 'La suscripción MQTT espera conexión.')));
      notes.push(cell('p', 'Histórico SQL · ' + (data.storage?.connected ? 'conectado' : data.storage?.enabled ? 'esperando conexión' : 'pendiente de configurar')
        + ' · ' + (data.storage?.pending || 0) + ' registros en cola.'));
      notes.push(cell('p', 'Plan v2 · matriz ADC, calibración, cobertura y analítica disponibles en Enlace ESP32, Parcela 3D y Analítica. La recepción vigente confirma cada enlace.'));
      find('network-evidence').replaceChildren(...notes);
    }

    return { sensors, network, ospfState: solveOspf };
  }
  return { create };
})();

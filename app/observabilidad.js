'use strict';

const Observabilidad = (() => {
  function create({ find, format }) {
    function cell(tag, value) {
      const node = document.createElement(tag);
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

    function network(data, connected) {
      const areas = data.central || [];
      const canvas = find('network-map');
      const width = canvas.clientWidth;
      if (!width) return;
      const height = 320;
      const ratio = Math.min(devicePixelRatio || 1, 2);
      canvas.width = width * ratio;
      canvas.height = height * ratio;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.scale(ratio, ratio);
      ctx.fillStyle = '#f1f5ed'; ctx.fillRect(0, 0, width, height);
      const position = farm => ({ x: width * (.22 + (farm.lon + 70.2536) * 13), y: 150 - (farm.lat + 18.0146) * 3500 });
      const gateway = position(Agronomia.FARMS['tacna-centro']);
      const notes = [];
      ctx.font = '12px system-ui';
      for (const [id, farm] of Object.entries(Agronomia.FARMS)) {
        const area = areas.find(item => item.id === id);
        const current = connected && area?.online;
        const p = position(farm);
        if (id !== 'tacna-centro') {
          ctx.strokeStyle = current ? '#226a53' : '#a6b1aa'; ctx.lineWidth = current ? 3 : 1;
          ctx.setLineDash(current ? [] : [5, 5]);
          ctx.beginPath(); ctx.moveTo(gateway.x, gateway.y); ctx.lineTo(p.x, p.y); ctx.stroke(); ctx.setLineDash([]);
        }
        ctx.fillStyle = current ? '#226a53' : '#667970';
        ctx.beginPath(); ctx.arc(p.x, p.y, 7, 0, Math.PI * 2); ctx.fill();
        const labelX = Math.max(8, Math.min(width - 150, p.x + 13));
        ctx.fillStyle = '#153a2e'; ctx.fillText(farm.name, labelX, p.y - 9);
        const source = area?.last?.source;
        const label = source === 'lorawan' ? 'LoRaWAN → MQTT' : source === 'packet-tracer' ? 'OSPF → HTTPS' : id === 'tacna-centro' ? 'ESP32 → HTTPS' : 'LoRaWAN pendiente';
        ctx.fillText(label, labelX, p.y + 8);
        ctx.fillText(id === 'tacna-centro' ? 'Gateway del escenario' : format(Agronomia.distanceBetween(Agronomia.FARMS['tacna-centro'], farm) / 1000, 2) + ' km', labelX, p.y + 25);
      }
      const radio = areas.filter(a => connected && a.online && a.last?.source === 'lorawan').length;
      notes.push(cell('p', 'LoRaWAN de extremo a extremo · ' + radio + '/3 parcelas con uplinks vigentes. '
        + (data.mqtt?.state === 'online' ? 'Suscripción MQTT conectada.' : 'La suscripción MQTT espera conexión.')));
      notes.push(cell('p', 'Histórico SQL · ' + (data.storage?.connected ? 'conectado' : data.storage?.enabled ? 'esperando conexión' : 'pendiente de configurar')
        + ' · ' + (data.storage?.pending || 0) + ' registros en cola.'));
      notes.push(cell('p', 'Plan v2 · matriz ADC, calibración, cobertura y analítica disponibles en Enlace ESP32, Parcela 3D y Analítica. La recepción vigente confirma cada enlace.'));
      find('network-evidence').replaceChildren(...notes);
    }
    return { sensors, network };
  }
  return { create };
})();

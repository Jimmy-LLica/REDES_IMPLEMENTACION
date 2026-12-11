#!/usr/bin/env bash
set -euo pipefail
# Captura tráfico real (.pcap) de las subredes Docker para análisis en Wireshark (SI-882 Módulo 3/14).

segundos="${1:-30}"
salida="${2:-riegoguard-trafico-$(date +%Y%m%d-%H%M%S).pcap}"
filtro='udp port 1700 or tcp port 1883 or port 53 or tcp port 5432 or icmp or icmp6'

if ! [[ "$segundos" =~ ^[1-9][0-9]*$ ]]; then
  echo 'Uso: capturar-trafico-vps.sh [segundos] [archivo.pcap]' >&2
  exit 1
fi

dir_salida="$(cd "$(dirname "$salida")" && pwd -P)"
archivo_salida="$(basename "$salida")"

echo "Capturando durante ${segundos}s tráfico real ($filtro)..."
if command -v tcpdump >/dev/null 2>&1; then
  timeout "${segundos}s" tcpdump -i any -s 0 -w "$dir_salida/$archivo_salida" "$filtro" || true
else
  docker run --rm --net=host -v "$dir_salida:/out" nicolaka/netshoot \
    sh -c "timeout ${segundos}s tcpdump -i any -s 0 -w '/out/$archivo_salida' '$filtro' || true"
fi

echo "Captura guardada en: $dir_salida/$archivo_salida"

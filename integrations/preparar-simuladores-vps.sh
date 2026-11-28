#!/usr/bin/env bash
set -euo pipefail
umask 077
root="$HOME/riegoguard"
project="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
config="$root/stack.env"
downloads="${RG_DOWNLOAD_DIR:-$project/descargas}"
source "$project/integrations/portal-vps.sh"
portal_config "$config"
authority="$RG_PUBLIC_HOST:$RG_PUBLIC_PORT"
export RG_WOKWI_KEY="$(portal_value RG_WOKWI_KEY "$config")"
export RG_PACKET_TRACER_KEY="$(portal_value RG_PACKET_TRACER_KEY "$config")"
[[ "$RG_WOKWI_KEY" =~ ^[0-9a-f]{64}$ && "$RG_PACKET_TRACER_KEY" =~ ^[0-9a-f]{64}$ ]] || { echo 'Configura las dos claves hexadecimales de 32 bytes.' >&2; exit 1; }
[[ "$RG_WOKWI_KEY" != "$RG_PACKET_TRACER_KEY" ]] || { echo 'Usa una clave distinta por simulador.' >&2; exit 1; }
install -d -m 700 "$downloads" "$root/build" "$root/build/platformio"
work="$(mktemp -d "$root/build/simuladores.XXXXXXXX")"
trap 'rm -rf -- "$work"' EXIT
mkdir -p "$work/wokwi/src" "$work/wokwi/include" "$work/packet-tracer" "$work/descargas"
cp "$project"/wokwi/{diagram.json,wokwi.toml,frontend.chip.json,frontend.chip.wasm,platformio.ini} "$work/wokwi/"
cp "$project/wokwi/src/main.cpp" "$work/wokwi/src/"
cp "$project"/packet-tracer/{RiegoGuard-Red.pkt,sincronizar_pkt.py,pasarela.js,parcela.js} "$work/packet-tracer/"
{
  printf '#define RIEGOGUARD_VPS\nconstexpr char endpoint[] = "https://%s/riegoguard/esp32";\n' "$authority"
  printf 'constexpr char accessKey[] = "%s";\n' "$RG_WOKWI_KEY"
  printf 'constexpr char rootCertificate[] = R"PEM(\n'
  cat "$RG_TLS_DIR/RiegoGuard-CA.crt"
  printf ')PEM";\n'
} > "$work/wokwi/include/riegoguard_vps.h"

export RG_PACKET_TRACER_ENDPOINT="https://$authority/riegoguard/red"
docker run --rm --user "$(id -u):$(id -g)" -v "$work:/rg" -v "$root/build/platformio:/platformio" \
  -e PLATFORMIO_CORE_DIR=/platformio \
  -e RG_PACKET_TRACER_ENDPOINT -e RG_PACKET_TRACER_KEY -w /rg python:3.12-bookworm sh -ec '
    python -m venv /tmp/rg-python
    export PATH="/tmp/rg-python/bin:$PATH"
    python -m pip install --quiet --no-cache-dir --disable-pip-version-check platformio==6.1.19 packet-tracer-pkt-format==0.4.1
    pio run --project-dir wokwi
    mkdir -p wokwi/firmware
    cp wokwi/.pio/build/esp32dev/firmware.bin wokwi/firmware/riegoguard-esp32.bin
    python packet-tracer/sincronizar_pkt.py --origen packet-tracer/RiegoGuard-Red.pkt --destino descargas/RiegoGuard-Red.pkt
    cd wokwi
    python -m zipfile -c ../descargas/RiegoGuard-Wokwi.zip diagram.json wokwi.toml frontend.chip.json frontend.chip.wasm firmware
    chmod 0644 ../descargas/RiegoGuard-Wokwi.zip ../descargas/RiegoGuard-Red.pkt
  '
for name in RiegoGuard-Wokwi.zip RiegoGuard-Red.pkt; do
  install -m 0600 "$work/descargas/$name" "$downloads/$name.new"
  mv -f "$downloads/$name.new" "$downloads/$name"
done
printf 'Descargas preparadas para https://%s/riegoguard/panel?view=integration\n' "$authority"

#!/usr/bin/env bash
set -euo pipefail
umask 077
release="${1:?Falta SHA del commit}"
[[ "$release" =~ ^[a-f0-9]{40}$ ]]
root="$HOME/riegoguard"
folder="$root/releases/$release"
archive="$(realpath -e "${2:?Falta el archivo del commit}")"
mkdir -p "$folder"
tar -xzf "$archive" -C "$folder" --strip-components=1
cd "$folder/integrations"
if [[ -f "$root/stack.env" ]]; then cp "$root/stack.env" .env; fi
# La preparación se ejecuta con Node portátil del contenedor, sin instalar Node en el VPS.
docker run --rm -u "$(id -u):$(id -g)" -v "$folder:/project" -w /project node:22-alpine node integrations/preparar.js
cp .env "$root/stack.env"
chmod 600 "$root/stack.env"
source ./portal-vps.sh
export RG_RELEASE="$release"
export RG_DOWNLOAD_DIR="$folder/descargas"
profiles=(--profile vps)
config_sha="$(sha256sum < "$root/stack.env")"
public_host="$(portal_value RG_PUBLIC_HOST "$root/stack.env")"
if [[ -n "$public_host" ]]; then
  portal_config "$root/stack.env"
  if ! sed -n 's/^RG_PORTAL_HASH=//p' "$root/stack.env" | tr -d "'" | grep -qE '^\$2[aby]\$[0-9]{2}\$[./a-zA-Z0-9]{53}$' ||
     ! grep -qE '^RG_WOKWI_KEY=[0-9a-f]{64}$' "$root/stack.env" ||
     ! grep -qE '^RG_PACKET_TRACER_KEY=[0-9a-f]{64}$' "$root/stack.env"; then
    echo 'El perfil web requiere un hash bcrypt y dos claves de telemetría de 32 bytes.' >&2
    exit 1
  fi
  portal_certificado "$RG_PUBLIC_HOST" "$RG_TLS_DIR"
  export RG_CERT_FINGERPRINT="$(sha256sum < "$RG_TLS_DIR/server.crt")"
  profiles+=(--profile web)
fi
compose_files=(-f "$folder/integrations/compose.yaml")
if [[ "$(portal_value RG_TUNNEL_ENABLED "$root/stack.env")" == true ]]; then
  compose_files+=(-f "$folder/integrations/compose.tunel.yaml")
fi
compose=(docker compose --env-file "$root/stack.env" "${compose_files[@]}" "${profiles[@]}")
"${compose[@]}" config --quiet
if [[ "${#profiles[@]}" -gt 2 ]]; then
  install -d -m 700 "$RG_DOWNLOAD_DIR"
  docker run --rm --network none \
    -e RG_PUBLIC_HOST -e RG_PUBLIC_PORT \
    -e RG_PORTAL_HASH="$(portal_value RG_PORTAL_HASH "$root/stack.env" | tr -d "'")" \
    -e RG_WOKWI_KEY="$(portal_value RG_WOKWI_KEY "$root/stack.env")" \
    -e RG_PACKET_TRACER_KEY="$(portal_value RG_PACKET_TRACER_KEY "$root/stack.env")" \
    -v "$folder/integrations/Caddyfile:/etc/caddy/Caddyfile:ro" \
    -v "$RG_TLS_DIR/server.crt:/etc/caddy/riegoguard.crt:ro" \
    -v "$RG_TLS_DIR/server.key:/etc/caddy/riegoguard.key:ro" \
    caddy:2.10-alpine caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
  bash "$folder/integrations/preparar-simuladores-vps.sh"
fi
"${compose[@]}" build
previous="$(readlink "$root/current" || true)"
rollback() {
  if [[ -n "$previous" && -f "$previous/integrations/compose.yaml" ]]; then
    export RG_RELEASE="$(basename "$previous")"
    export RG_DOWNLOAD_DIR="$previous/descargas"
    if [[ ! -d "$RG_DOWNLOAD_DIR" ]]; then export RG_DOWNLOAD_DIR="$root/descargas"; fi
    # Una entrega antigua usa 80/443. Al recuperarla conserva sus servicios internos.
    local restore_profiles=("${profiles[@]}")
    if ! grep -q 'RG_PUBLIC_PORT' "$previous/integrations/compose.yaml"; then
      restore_profiles=(--profile vps)
      "${compose[@]}" stop portal || true
    fi
    local restore_files=(-f "$previous/integrations/compose.yaml")
    if [[ "${#compose_files[@]}" -gt 2 && -f "$previous/integrations/compose.tunel.yaml" ]]; then
      restore_files+=(-f "$previous/integrations/compose.tunel.yaml")
    fi
    docker compose --env-file "$root/stack.env" "${restore_files[@]}" "${restore_profiles[@]}" up -d --no-build || true
  fi
}
trap 'rollback; exit 1' ERR
"${compose[@]}" up -d --remove-orphans
# Migraciones idempotentes también para volúmenes que ya existían.
for file in 001-esquema.sql 002-dimensiones.sql; do
  "${compose[@]}" exec -T postgres psql -v ON_ERROR_STOP=1 -U riegoguard -d riegoguard < "$folder/integrations/sql/$file"
done
source "$folder/integrations/iniciar-lorawan.sh"
iniciar_lorawan
for attempt in $(seq 1 40); do
  if "${compose[@]}" exec -T node-red node -e '
    fetch("http://127.0.0.1:1880/riegoguard/estado", { signal: AbortSignal.timeout(4000) })
      .then(response => response.json())
      .then(data => { if (data.version !== 6 || !(data.state.transport.ticks > 0)) process.exitCode = 1; })
      .catch(() => { process.exitCode = 1; });
  ' 2>/dev/null; then
    if [[ -n "$public_host" ]]; then
      status="$(curl --noproxy '*' --silent --max-time 4 --cacert "$RG_TLS_DIR/RiegoGuard-CA.crt" --connect-to "$RG_PUBLIC_HOST:$RG_PUBLIC_PORT:127.0.0.1:$RG_PUBLIC_PORT" \
        --output /dev/null --write-out '%{http_code}' "https://$RG_PUBLIC_HOST:$RG_PUBLIC_PORT/riegoguard/panel" || true)"
      if [[ "$status" != 401 ]]; then sleep 3; continue; fi
      printf 'Portal disponible: https://%s:%s/\n' "$RG_PUBLIC_HOST" "$RG_PUBLIC_PORT"
    fi
    ln -sfn "$folder" "$root/current"
    printf '%s\n' "$config_sha" > "$root/config-activa.sha256"
    printf 'Despliegue verificado: %s\n' "$release"
    trap - ERR
    exit 0
  fi
  sleep 2
done
rollback
trap - ERR
echo 'Falló la comprobación de salud. Revisa docker compose logs.' >&2
exit 1

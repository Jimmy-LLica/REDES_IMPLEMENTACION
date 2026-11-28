#!/usr/bin/env bash
set -euo pipefail
release="${1:?Falta SHA del commit}"
[[ "$release" =~ ^[a-f0-9]{40}$ ]]
root="$HOME/riegoguard"
folder="$root/releases/$release"
archive="$HOME/riego-$release.tar.gz"
mkdir -p "$folder"
tar -xzf "$archive" -C "$folder"
cd "$folder/integrations"
if [[ -f "$root/stack.env" ]]; then cp "$root/stack.env" .env; fi
# La preparación se ejecuta con Node portátil del contenedor, sin instalar Node en el VPS.
docker run --rm -u "$(id -u):$(id -g)" -v "$folder:/project" -w /project node:22-alpine node integrations/preparar.js
if [[ ! -f "$root/stack.env" ]]; then cp .env "$root/stack.env"; chmod 600 "$root/stack.env"; fi
export RG_RELEASE="$release"
compose=(docker compose --env-file "$root/stack.env" -f "$folder/integrations/compose.yaml" --profile vps)
"${compose[@]}" config --quiet
"${compose[@]}" build
previous="$(readlink "$root/current" || true)"
rollback() {
  if [[ -n "$previous" && -f "$previous/integrations/compose.yaml" ]]; then
    export RG_RELEASE="$(basename "$previous")"
    docker compose --env-file "$root/stack.env" -f "$previous/integrations/compose.yaml" --profile vps up -d --no-build || true
  fi
}
trap 'rollback; exit 1' ERR
"${compose[@]}" up -d --remove-orphans
# Migraciones idempotentes también para volúmenes que ya existían.
for file in 001-esquema.sql 002-dimensiones.sql; do
  "${compose[@]}" exec -T postgres psql -v ON_ERROR_STOP=1 -U riegoguard -d riegoguard < "$folder/integrations/sql/$file"
done
for attempt in $(seq 1 30); do
  if curl -fsS http://127.0.0.1:1880/riegoguard/estado | python3 -c 'import sys,json; d=json.load(sys.stdin);sys.exit(0 if d.get("version")==6 and d["state"]["transport"]["ticks"]>0 else 1)'; then
    ln -sfn "$folder" "$root/current"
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

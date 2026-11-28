#!/usr/bin/env bash
set -euo pipefail
umask 077

if [[ "$(id -u)" != 0 || "$HOME" != /root ]]; then
  echo 'Ejecuta este instalador desde la sesión de root.' >&2
  exit 1
fi
docker info --format '{{.ServerVersion}}'
docker compose version

source_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root=/root/riegoguard
install -d -m 700 "$root"
cd "$root"

if [[ ! -f stack.env ]] || ! grep -q '^RG_PUBLIC_HOST=.' stack.env; then
  read -r -p 'IPv4 pública del VPS: ' ipv4
  ipv4="$(python3 -c 'import ipaddress, sys; print(ipaddress.IPv4Address(sys.argv[1]))' "$ipv4")"
  host="${ipv4//./-}.sslip.io"
  if ! getent ahostsv4 "$host" | awk -v ip="$ipv4" '$1 == ip { found = 1 } END { exit !found }'; then
    printf 'El nombre %s no resuelve a %s.\n' "$host" "$ipv4" >&2
    exit 1
  fi

  read -r -s -p 'Contraseña del portal para operador: ' password
  printf '\n'
  read -r -s -p 'Repite la contraseña: ' repeat_password
  printf '\n'
  if [[ -z "$password" || "$password" != "$repeat_password" ]]; then
    echo 'Las contraseñas deben coincidir y tener contenido.' >&2
    exit 1
  fi
  hash="$(printf '%s\n' "$password" | docker run --rm -i caddy:2.10-alpine caddy hash-password --algorithm bcrypt)"
  unset password repeat_password
  if [[ ! -f stack.env ]]; then
    printf 'RG_DB_PASSWORD=%s\nRG_API_SECRET=%s\n' "$(openssl rand -hex 24)" "$(openssl rand -hex 32)" > stack.env
  fi
  printf '\nRG_PUBLIC_HOST=%s\nRG_PORTAL_HASH=\x27%s\x27\nRG_WOKWI_KEY=%s\nRG_PACKET_TRACER_KEY=%s\n' \
    "$host" "$hash" "$(openssl rand -hex 32)" "$(openssl rand -hex 32)" >> stack.env
else
  host="$(sed -n 's/^RG_PUBLIC_HOST=//p' stack.env | tail -n 1)"
  echo 'Se conserva la configuración de portal de /root/riegoguard/stack.env.'
fi
chmod 600 stack.env

install -m 700 "$source_dir/actualizar-vps.sh" "$root/actualizar-vps.sh"
install -m 644 "$source_dir/riegoguard-actualizar.service" /etc/systemd/system/riegoguard-actualizar.service
install -m 644 "$source_dir/riegoguard-actualizar.timer" /etc/systemd/system/riegoguard-actualizar.timer
systemctl daemon-reload
systemctl enable --now riegoguard-actualizar.timer
systemctl start --no-block riegoguard-actualizar.service
printf 'URL del portal tras el primer despliegue: https://%s/\n' "$host"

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

source "$source_dir/portal-vps.sh"
host="${RG_INSTALL_IPV4:-}"
port="${RG_INSTALL_PORT:-}"
if [[ -f stack.env ]]; then
  host="${host:-$(portal_value RG_PUBLIC_HOST stack.env)}"
  port="${port:-$(portal_value RG_PUBLIC_PORT stack.env)}"
fi
if [[ -z "$host" ]]; then
  read -r -p 'IPv4 pública del VPS: ' host
fi
host="$(portal_ipv4 "$host")"
port="${port:-8443}"
portal_port "$port" || { echo 'El puerto debe estar entre 1000 y 65535.' >&2; exit 1; }

if [[ ! -f stack.env ]] || ! grep -q '^RG_PORTAL_HASH=.' stack.env; then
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
  printf '\nRG_PORTAL_HASH=\x27%s\x27\nRG_WOKWI_KEY=%s\nRG_PACKET_TRACER_KEY=%s\n' \
    "$hash" "$(openssl rand -hex 32)" "$(openssl rand -hex 32)" >> stack.env
fi

config="$(mktemp "$root/stack.env.XXXXXXXX")"
trap 'rm -f -- "$config"' EXIT
sed '/^RG_PUBLIC_HOST=/d; /^RG_PUBLIC_PORT=/d' stack.env > "$config"
printf 'RG_PUBLIC_HOST=%s\nRG_PUBLIC_PORT=%s\n' "$host" "$port" >> "$config"
mv -f "$config" stack.env

configurar_firewall() {
  local public_port="$1"
  if command -v ufw >/dev/null 2>&1; then
    ufw default deny incoming >/dev/null
    ufw default allow outgoing >/dev/null
    ufw allow 22/tcp >/dev/null
    ufw allow "$public_port/tcp" >/dev/null
    ufw --force enable >/dev/null
  fi
}

configurar_firewall "$port"
install -m 700 "$source_dir/actualizar-vps.sh" "$root/actualizar-vps.sh"
install -m 644 "$source_dir/riegoguard-actualizar.service" /etc/systemd/system/riegoguard-actualizar.service
install -m 644 "$source_dir/riegoguard-actualizar.timer" /etc/systemd/system/riegoguard-actualizar.timer
systemctl daemon-reload
systemctl enable --now riegoguard-actualizar.timer
systemctl start --no-block riegoguard-actualizar.service
printf 'URL del portal tras el primer despliegue: https://%s:%s/\n' "$host" "$port"

#!/usr/bin/env bash

portal_value() {
  sed -n "s/^$1=//p" "$2" | tail -n 1
}

portal_ipv4() {
  python3 -c '
import ipaddress, re, sys
value = sys.argv[1]
match = re.fullmatch(r"([0-9]+-[0-9]+-[0-9]+-[0-9]+)\.sslip\.io", value)
print(ipaddress.IPv4Address(match[1].replace("-", ".") if match else value))
' "$1"
}

portal_port() {
  [[ "$1" =~ ^[1-9][0-9]{3,4}$ && "$1" -le 65535 ]]
}

portal_config() {
  local config="$1" host port
  host="$(portal_ipv4 "$(portal_value RG_PUBLIC_HOST "$config")")" || {
    echo 'Configura RG_PUBLIC_HOST con la IPv4 de RiegoGuard.' >&2
    return 1
  }
  port="$(portal_value RG_PUBLIC_PORT "$config")"
  port="${port:-8443}"
  portal_port "$port" || {
    echo 'RG_PUBLIC_PORT debe ser un entero entre 1000 y 65535.' >&2
    return 1
  }
  export RG_PUBLIC_HOST="$host"
  export RG_PUBLIC_PORT="$port"
  export RG_TLS_DIR="$(dirname "$config")/tls"
}

portal_certificado() (
  set -euo pipefail
  umask 077
  local ip="$1" dir="$2" tmp
  install -d -m 700 "$dir"
  if [[ -f "$dir/RiegoGuard-CA.crt" && -f "$dir/server.key" ]] &&
     openssl x509 -in "$dir/server.crt" -noout -checkend 2592000 >/dev/null 2>&1 &&
     openssl verify -CAfile "$dir/RiegoGuard-CA.crt" -verify_ip "$ip" "$dir/server.crt" >/dev/null 2>&1; then
    exit 0
  fi
  tmp="$(mktemp -d)"
  trap 'rm -rf -- "$tmp"' EXIT
  if [[ ! -e "$dir/RiegoGuard-CA.crt" && ! -e "$dir/ca.key" ]]; then
    openssl req -x509 -newkey rsa:2048 -nodes -sha256 -days 3650 -subj "/CN=RiegoGuard Tacna CA ($ip)" \
      -addext 'basicConstraints=critical,CA:TRUE,pathlen:0' -addext 'keyUsage=critical,keyCertSign,cRLSign' \
      -out "$tmp/RiegoGuard-CA.crt" -keyout "$tmp/ca.key" 2>"$tmp/openssl.log" || { cat "$tmp/openssl.log" >&2; exit 1; }
    install -m 600 "$tmp/ca.key" "$dir/ca.key"
    install -m 644 "$tmp/RiegoGuard-CA.crt" "$dir/RiegoGuard-CA.crt"
  fi
  openssl req -new -newkey rsa:2048 -nodes -sha256 -subj "/CN=$ip" -out "$tmp/server.csr" -keyout "$tmp/server.key" \
    2>"$tmp/openssl.log" || { cat "$tmp/openssl.log" >&2; exit 1; }
  # El navegador valida el SAN de IP. Mbed TLS 2.28 del ESP32 compara el SAN DNS.
  printf 'basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=IP:%s,DNS:%s\n' \
    "$ip" "$ip" > "$tmp/server.ext"
  openssl x509 -req -sha256 -days 365 -in "$tmp/server.csr" -CA "$dir/RiegoGuard-CA.crt" -CAkey "$dir/ca.key" \
    -set_serial "0x$(openssl rand -hex 16)" -extfile "$tmp/server.ext" -out "$tmp/server.crt"
  install -m 600 "$tmp/server.key" "$dir/server.key"
  install -m 644 "$tmp/server.crt" "$dir/server.crt"
)

#!/usr/bin/env bash
# Ejecutar con el array compose del despliegue ya definido.
iniciar_lorawan() {
  local token attempt
  install -d -m 700 "$root/provision"
  # Conserva los cortes deliberados del laboratorio en despliegues posteriores.
  if [[ -f "$root/provision/inicializado-v1" ]]; then return; fi
  for attempt in $(seq 1 20); do
    token="$("${compose[@]}" exec -T chirpstack chirpstack --config /etc/chirpstack create-api-key --name riegoguard-provision 2>/dev/null | sed -n 's/^token: //p')" || true
    if [[ -n "$token" ]]; then break; fi
    sleep 3
  done
  [[ -n "$token" ]] || { echo 'ChirpStack no pudo preparar el registro LoRaWAN.' >&2; return 1; }
  local network
  network="$(docker inspect "$("${compose[@]}" ps -q lwn)" --format '{{range $name, $config := .NetworkSettings.Networks}}{{$name}}{{end}}')"
  for attempt in $(seq 1 12); do
    if docker run --rm --network "$network" -u "$(id -u):$(id -g)" \
      -e RG_CHIRPSTACK_TOKEN="$token" -e RG_CHIRPSTACK_KEYS_FILE=/provision/claves-nodos.local.json \
      -e RG_CHIRPSTACK_API=http://rest-api:8090/api -e RG_LWN_API=http://lwn:8000/api \
      -v "$folder:/app:ro" -v "$root/provision:/provision" -w /app \
      node:22-alpine node integrations/provisionar.js; then
      touch "$root/provision/inicializado-v1"
      return
    fi
    sleep 5
  done
  echo 'No se completó el registro LoRaWAN. Revisa los servicios rest-api y lwn.' >&2
  return 1
}

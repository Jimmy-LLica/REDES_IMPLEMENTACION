#!/usr/bin/env bash
# Ejecutar con el array compose del despliegue ya definido.
iniciar_lorawan() {
  local token attempt net_core net_dmz cid
  install -d -m 700 "$root/provision"
  # Conserva los cortes deliberados del laboratorio en despliegues posteriores.
  if [[ -f "$root/provision/inicializado-v1" ]]; then return; fi
  for attempt in $(seq 1 20); do
    token="$("${compose[@]}" exec -T chirpstack chirpstack --config /etc/chirpstack create-api-key --name riegoguard-provision 2>/dev/null | sed -n 's/^token: //p')" || true
    if [[ -n "$token" ]]; then break; fi
    sleep 3
  done
  [[ -n "$token" ]] || { echo 'ChirpStack no pudo preparar el registro LoRaWAN.' >&2; return 1; }
  net_core="$(docker inspect "$("${compose[@]}" ps -q rest-api)" --format '{{range $name, $config := .NetworkSettings.Networks}}{{$name}}{{"\n"}}{{end}}' | grep net_core | head -n 1)"
  net_dmz="$(docker inspect "$("${compose[@]}" ps -q lwn)" --format '{{range $name, $config := .NetworkSettings.Networks}}{{$name}}{{"\n"}}{{end}}' | grep net_dmz | head -n 1)"
  [[ -n "$net_core" && -n "$net_dmz" ]] || { echo 'No se detectaron las redes segmentadas net_core y net_dmz.' >&2; return 1; }
  for attempt in $(seq 1 12); do
    cid="$(docker create --network "$net_core" -u "$(id -u):$(id -g)" \
      -e RG_CHIRPSTACK_TOKEN="$token" -e RG_CHIRPSTACK_KEYS_FILE=/provision/claves-nodos.local.json \
      -e RG_CHIRPSTACK_API=http://rest-api:8090/api -e RG_LWN_API=http://lwn:8000/api \
      -v "$folder:/app:ro" -v "$root/provision:/provision" -w /app \
      node:22-alpine node integrations/provisionar.js)"
    docker network connect "$net_dmz" "$cid"
    if docker start -a "$cid"; then
      docker rm -f "$cid" >/dev/null 2>&1 || true
      touch "$root/provision/inicializado-v1"
      return
    fi
    docker rm -f "$cid" >/dev/null 2>&1 || true
    sleep 5
  done
  echo 'No se completó el registro LoRaWAN. Revisa los servicios rest-api y lwn.' >&2
  return 1
}

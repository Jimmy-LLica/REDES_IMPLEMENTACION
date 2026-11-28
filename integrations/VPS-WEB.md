# Despliegue automático de RiegoGuard sin dominio propio

El portal usa un nombre gratuito de sslip.io que contiene la IPv4 pública de tu VPS. Por ejemplo, si la IP fuera `203.0.113.20`, el nombre sería `203-0-113-20.sslip.io`. Esa IP es solo de ejemplo. Usa la IP que aparece en el panel de tu proveedor. El nombre funciona sin comprar un dominio ni crear registros DNS. Caddy obtiene y renueva el certificado HTTPS. [Cómo funciona sslip.io](https://sslip.io/) · [HTTPS automático de Caddy](https://caddyserver.com/docs/quick-starts/https)

Necesitas un VPS con **Ubuntu 24.04 LTS**, una **IPv4 pública que se mantenga estable**, acceso administrador desde la consola del proveedor y permiso para configurar el repositorio en GitHub. Node-RED, ChirpStack, LWN-Simulator, Mosquitto y TimescaleDB corren en Docker. En Windows solo abres el navegador y los simuladores que quieras usar.

## 1. Instalar los requisitos en el VPS

Abre la consola de tu proveedor. Instala los paquetes base y comprueba Docker.

```bash
cat /etc/os-release
sudo apt-get update
sudo apt-get install -y ca-certificates curl openssl openssh-client openssh-server python3 tar
sudo systemctl enable --now ssh
sudo docker version
sudo docker compose version
```

Si el VPS es nuevo y Docker falta, instala Docker Engine y Compose. Si ya corre contenedores con otra distribución de Docker, conserva esa instalación y usa su complemento Compose. [Instalación oficial de Docker para Ubuntu](https://docs.docker.com/engine/install/ubuntu/)

```bash
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc
. /etc/os-release
sudo tee /etc/apt/sources.list.d/docker.sources >/dev/null <<EOF
Types: deb
URIs: https://download.docker.com/linux/ubuntu
Suites: ${UBUNTU_CODENAME:-$VERSION_CODENAME}
Components: stable
Architectures: $(dpkg --print-architecture)
Signed-By: /etc/apt/keyrings/docker.asc
EOF
sudo apt-get update
sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo systemctl enable --now docker
```

En el cortafuegos del proveedor permite TCP **80 y 443** para el portal y el puerto **SSH** que usará el runner de GitHub, normalmente 22. Comprueba los servicios que ya usan esos puertos con `sudo ss -ltnp`. Si Ubuntu ya usa UFW, aplica también `sudo ufw allow 80/tcp` y `sudo ufw allow 443/tcp`. El puerto SSH debe seguir permitido antes de cerrar tu sesión.

```bash
id deploy >/dev/null 2>&1 || sudo adduser --disabled-password --gecos "" deploy
sudo usermod -aG docker deploy
sudo -iu deploy
```

## 2. Configurar GitHub Actions una vez

Los siguientes comandos se ejecutan como `deploy`. Si ya configuraste los secretos SSH, conserva esa cuenta y sus valores. Escribe la IPv4 pública y el puerto SSH cuando se soliciten.

```bash
docker info --format '{{.ServerVersion}}'
umask 077
mkdir -p ~/.ssh ~/riegoguard
chmod 700 ~/.ssh
if [[ ! -f ~/.ssh/riegoguard-actions ]]; then
  ssh-keygen -t ed25519 -N '' -f ~/.ssh/riegoguard-actions -C riegoguard-actions
fi
touch ~/.ssh/authorized_keys
grep -qFx "$(cat ~/.ssh/riegoguard-actions.pub)" ~/.ssh/authorized_keys ||
  cat ~/.ssh/riegoguard-actions.pub >> ~/.ssh/authorized_keys
chmod 600 ~/.ssh/authorized_keys
read -r -p 'IPv4 pública del VPS: ' VPS_IPV4
read -r -p 'Puerto SSH [22]: ' VPS_SSH_PORT
VPS_SSH_PORT=${VPS_SSH_PORT:-22}
SSH_HOST_KEY_NAME=$VPS_IPV4
if [[ $VPS_SSH_PORT != 22 ]]; then SSH_HOST_KEY_NAME="[$VPS_IPV4]:$VPS_SSH_PORT"; fi
# Copia esta línea completa a VPS_KNOWN_HOSTS.
printf '%s %s\n' "$SSH_HOST_KEY_NAME" "$(cut -d ' ' -f 1,2 /etc/ssh/ssh_host_ed25519_key.pub)"
# En el navegador, pega la salida completa como secreto VPS_SSH_KEY.
cat ~/.ssh/riegoguard-actions
```

En el navegador abre **Settings → Secrets and variables → Actions → New repository secret** y carga estos valores. La clave privada va únicamente en el campo secreto. [Configurar secretos de GitHub Actions](https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/use-secrets)

| Secreto | Valor |
| --- | --- |
| `VPS_HOST` | IPv4 pública del VPS |
| `VPS_USER` | `deploy` |
| `VPS_PORT` | Puerto SSH, normalmente `22` |
| `VPS_KNOWN_HOSTS` | Línea de la clave pública del servidor que imprimió `printf` |
| `VPS_SSH_KEY` | Bloque completo de la clave privada que imprimió `cat` |

## 3. Crear la URL y la contraseña del portal

Sigue como `deploy` en la misma consola. Si abriste otra sesión, vuelve a asignar `VPS_IPV4` con la IP real. El bloque genera las claves una sola vez. Si ya existe una configuración de portal en `stack.env`, actualiza solo `RG_PUBLIC_HOST` con `nano ~/riegoguard/stack.env` y conserva las contraseñas y claves existentes.

```bash
RG_PUBLIC_HOST="${VPS_IPV4//./-}.sslip.io"
getent ahostsv4 "$RG_PUBLIC_HOST"
printf 'URL del portal: https://%s/\n' "$RG_PUBLIC_HOST"
```

La salida de `getent` debe mostrar tu IPv4 real. Si coincide, ejecuta este bloque y escribe la contraseña del portal dos veces. El texto queda oculto.

```bash
(
set -euo pipefail
cd ~/riegoguard
umask 077
if [[ -f stack.env ]] && grep -q '^RG_PUBLIC_HOST=' stack.env; then
  echo 'El portal ya está configurado. Edita RG_PUBLIC_HOST en stack.env para cambiar la URL.'
  exit 1
fi
if [[ ! -f stack.env ]]; then
  printf 'RG_DB_PASSWORD=%s\nRG_API_SECRET=%s\n' "$(openssl rand -hex 24)" "$(openssl rand -hex 32)" > stack.env
fi
read -r -s -p 'Contraseña para operador: ' RG_PASSWORD
printf '\n'
read -r -s -p 'Repite la contraseña: ' RG_PASSWORD_REPEAT
printf '\n'
if [[ -z "$RG_PASSWORD" || "$RG_PASSWORD" != "$RG_PASSWORD_REPEAT" ]]; then
  echo 'Las contraseñas no coinciden o están vacías.'
  exit 1
fi
RG_PORTAL_HASH=$(printf '%s\n' "$RG_PASSWORD" | docker run --rm -i caddy:2.10-alpine caddy hash-password)
unset RG_PASSWORD RG_PASSWORD_REPEAT
RG_WOKWI_KEY=$(openssl rand -hex 32)
RG_PACKET_TRACER_KEY=$(openssl rand -hex 32)
printf '\nRG_PUBLIC_HOST=%s\nRG_PORTAL_HASH=\x27%s\x27\nRG_WOKWI_KEY=%s\nRG_PACKET_TRACER_KEY=%s\n' \
  "$RG_PUBLIC_HOST" "$RG_PORTAL_HASH" "$RG_WOKWI_KEY" "$RG_PACKET_TRACER_KEY" >> stack.env
chmod 600 stack.env
)
```

## 4. Ejecutar el primer despliegue

1. En **Settings → Secrets and variables → Actions → Variables**, crea `RG_DEPLOY_ENABLED` con el valor `true`. Si el entorno `production` exige revisores, cada despliegue también espera su autorización.
2. En **Actions → RiegoGuard - pruebas y despliegue VPS → Run workflow**, selecciona `main`. Abre la ejecución y espera que **validar** y **desplegar** aparezcan en verde. La primera compilación puede tardar varios minutos.
3. Abre el enlace que aparece como **Portal disponible** en el log. Usa el usuario `operador` y la contraseña del paso 3.

Desde ese momento, cada push a `main` valida el código y, si pasa, actualiza el VPS, prepara los archivos de ambos simuladores, conserva las bases en sus volúmenes y comprueba la respuesta HTTPS. Si falla, abre el paso en rojo. Para revisar el VPS usa:

```bash
cd ~/riegoguard/current/integrations
docker compose --env-file ~/riegoguard/stack.env --profile vps --profile web ps
docker compose --env-file ~/riegoguard/stack.env --profile vps --profile web logs --tail=80 portal node-red
```

En el primer despliegue, si aún no se ha creado el enlace `current`, entra a `~/riegoguard/releases/SHA_DEL_WORKFLOW/integrations` y repite esos comandos. Si el fallo menciona el certificado, revisa que el nombre de sslip.io resuelva a tu IP y que el tráfico de Internet llegue a 80 y 443.

## 5. Abrir Wokwi y Packet Tracer

En **Enlace ESP32**, descarga los proyectos que generó el despliegue. Cada archivo lleva la URL HTTPS y la clave de su propio simulador. Vuelve a descargarlos si cambia la IP del VPS o se rotan las claves.

- **Wokwi.** Descomprime el ZIP, abre la carpeta en VS Code y ejecuta **Wokwi: Start Simulator**. El ZIP incluye el firmware y el chip personalizado que usa el circuito. Un enlace de wokwi.com exige crear y guardar allí un proyecto adaptado a su editor web. [Wokwi en VS Code](https://docs.wokwi.com/vscode/getting-started) · [Modelo del chip como WASM](https://docs.wokwi.com/guides/custom-chips-to-wasm)
- **Packet Tracer.** Descarga el `.pkt` desde el panel y ábrelo con Packet Tracer 9.0.1. En Realtime ejecuta las estaciones Norte y Sur y la pasarela PASARELA-NODERED. En el cliente permite el acceso HTTP externo si Cisco lo solicita. El enlace del portal entrega el archivo y Cisco ejecuta la topología en tu PC. [Descarga e instalación de Packet Tracer](https://www.netacad.com/resources/lab-downloads)

Comprueba que el contador de muestras de Centro crezca y que Cisco muestre HTTP 200. Para verificar Norte y Sur por Cisco, detén temporalmente LWN y espera a que expiren sus muestras LoRaWAN. Reactívalo al terminar. Una respuesta HTTP 409 puede indicar que la parcela aún tiene a LoRaWAN como fuente vigente.

## Registrar LoRaWAN desde el VPS

Este paso usa la consola del VPS y Docker. Guarda las claves de los dispositivos en la carpeta persistente del servidor.

```bash
cd ~/riegoguard/current/integrations
compose=(docker compose --env-file "$HOME/riegoguard/stack.env" --profile vps --profile web)
export RG_CHIRPSTACK_TOKEN=$("${compose[@]}" exec -T chirpstack \
  chirpstack --config /etc/chirpstack create-api-key --name riegoguard-provision \
  | sed -n 's/^token: //p')
test -n "$RG_CHIRPSTACK_TOKEN" || { echo 'ChirpStack no devolvió una clave'; exit 1; }
install -d -m 700 "$HOME/riegoguard/provision"
docker run --rm --network host -u "$(id -u):$(id -g)" \
  -e RG_CHIRPSTACK_TOKEN -e RG_CHIRPSTACK_KEYS_FILE=/provision/claves-nodos.local.json \
  -v "$(cd .. && pwd -P):/app:ro" -v "$HOME/riegoguard/provision:/provision" \
  -w /app node:22-alpine node integrations/provisionar.js
unset RG_CHIRPSTACK_TOKEN
```

Confirma el registro y la recepción de tramas en **Central de parcelas**. Puedes ver los logs en el VPS con `"${compose[@]}" logs --tail=100 chirpstack gateway-bridge lwn node-red`. [CLI oficial de ChirpStack](https://www.chirpstack.io/docs/chirpstack/use/cli-commands.html)

## Mostrar Power BI dentro de RiegoGuard

El proyecto `integrations/powerbi/RiegoGuard.pbip` contiene las tres páginas del informe. Un autor con acceso a Power BI Service publica el informe y los permisos de lectura desde su espacio de trabajo. Para que el servicio actualice el modelo, debe tener una conexión de datos soportada que alcance PostgreSQL. `localhost:5433` es el origen del modo de autoría por túnel y debe reemplazarse en el modelo publicado. Con PostgreSQL en una red privada, el servicio necesita un gateway de datos compatible o un origen de datos accesible desde Power BI Service. El portal conserva SQL en la red privada del VPS.

Desde el informe publicado, selecciona **Archivo → Insertar informe → Sitio web o portal** y copia el enlace seguro `https://app.powerbi.com/reportEmbed?reportId=…`. Añade o actualiza esta línea en `~/riegoguard/stack.env` y vuelve a ejecutar el workflow:

```dotenv
RG_POWERBI_EMBED_URL='https://app.powerbi.com/reportEmbed?reportId=ID_REAL&autoAuth=true'
```

En RiegoGuard abre **Power BI**. El informe se renderiza dentro de la pestaña y Microsoft solicita inicio de sesión según los permisos y la licencia o capacidad del espacio. Los lectores pueden usar el navegador. Para la modalidad sin cuentas de Microsoft para lectores, se requiere Power BI Embedded con capacidad y un flujo de autenticación diferente. [Inserción segura de Power BI](https://learn.microsoft.com/en-us/power-bi/collaborate-share/service-embed-secure)

# RiegoGuard por navegador

Node-RED, ChirpStack, LWN-Simulator, Mosquitto y TimescaleDB corren en el VPS. Caddy sirve el panel por HTTPS. El operador entra desde un navegador y descarga las dos simulaciones preparadas para el dominio. El acceso habitual requiere el navegador, Wokwi para VS Code y Cisco Packet Tracer.

## Activar el portal

Instala Docker Engine y Compose desde la consola de tu proveedor siguiendo [el paso 1 de la guía](VPS.md). Configura un nombre DNS hacia la IP de tu VPS y permite HTTP y HTTPS (TCP 80 y 443) en su cortafuegos. Si ya hay otro proxy en esos puertos, reserva un dominio en ese proxy o libera los puertos antes de activar Caddy. [HTTPS automático de Caddy](https://caddyserver.com/docs/quick-starts/https)

### Configurar GitHub Actions desde la consola del VPS

Usa la cuenta de despliegue que tiene acceso a Docker y sustituye `HOST_SSH` por el nombre o IP al que GitHub se conectará. El host SSH puede ser distinto del dominio del panel. Si ya configuraste los cinco secretos de GitHub, reutilízalos.

```bash
sudo apt-get install -y openssh-client openssl
sudo -iu deploy
umask 077
mkdir -p ~/.ssh ~/riegoguard
chmod 700 ~/.ssh
ssh-keygen -t ed25519 -N '' -f ~/.ssh/riegoguard-actions -C riegoguard-actions
cat ~/.ssh/riegoguard-actions.pub >> ~/.ssh/authorized_keys
chmod 600 ~/.ssh/authorized_keys
# En el navegador, pega la salida completa como secreto VPS_SSH_KEY.
cat ~/.ssh/riegoguard-actions
# Para el puerto 22, esta salida es el secreto VPS_KNOWN_HOSTS.
printf '%s %s\n' 'HOST_SSH' "$(cut -d ' ' -f 1,2 /etc/ssh/ssh_host_ed25519_key.pub)"
```

Si SSH usa otro puerto, cambia `HOST_SSH` en la última línea por `[HOST_SSH]:PUERTO`. En el navegador abre el repositorio y ve a **Settings → Secrets and variables → Actions**. Crea los secretos `VPS_SSH_KEY`, `VPS_KNOWN_HOSTS`, `VPS_HOST`, `VPS_USER` y `VPS_PORT`. En **Variables**, crea `RG_DEPLOY_ENABLED` con valor `true`. En el cortafuegos del proveedor, GitHub Actions debe poder llegar al puerto SSH. [Configurar secretos de GitHub Actions](https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/use-secrets)

### Preparar dominio y claves

En la consola del VPS, como el mismo usuario que usa GitHub Actions:

```bash
cd ~/riegoguard
umask 077
if [[ ! -f stack.env ]]; then
  printf 'RG_DB_PASSWORD=%s\nRG_API_SECRET=%s\n' "$(openssl rand -hex 24)" "$(openssl rand -hex 32)" > stack.env
fi
read -r -p 'Dominio del panel, sin https://: ' RG_PUBLIC_HOST
RG_PORTAL_HASH=$(docker run --rm -it caddy:2.10-alpine caddy hash-password | tr -d '\r' | grep -E '^\$2[aby]\$[0-9]{2}\$[./a-zA-Z0-9]{53}$')
test -n "$RG_PORTAL_HASH" || { echo 'Repite la generación de la contraseña'; exit 1; }
RG_WOKWI_KEY=$(openssl rand -hex 32)
RG_PACKET_TRACER_KEY=$(openssl rand -hex 32)
printf '\nRG_PUBLIC_HOST=%s\nRG_PORTAL_HASH=\x27%s\x27\nRG_WOKWI_KEY=%s\nRG_PACKET_TRACER_KEY=%s\n' \
  "$RG_PUBLIC_HOST" "$RG_PORTAL_HASH" "$RG_WOKWI_KEY" "$RG_PACKET_TRACER_KEY" >> stack.env
chmod 600 stack.env
unset RG_PORTAL_HASH RG_WOKWI_KEY RG_PACKET_TRACER_KEY
```

Ejecuta el bloque una vez. El usuario del panel es `operador` y la contraseña es la que escribiste en `caddy hash-password`. Para cambiar valores edita `~/riegoguard/stack.env`. Tras configurar el dominio y las claves, abre GitHub → **Actions → RiegoGuard - pruebas y despliegue VPS → Run workflow** y selecciona `main`. El despliegue activa el perfil web y valida la configuración de Caddy. Abre `https://TU_DOMINIO/` y autentícate.

La entrada pública se limita al panel, sus operaciones, los enlaces de descarga autenticados y los POST de telemetría con clave de dispositivo. El editor de Node-RED, ChirpStack, LWN, MQTT y PostgreSQL conservan sus puertos internos.

## Preparar Wokwi y Packet Tracer

En el VPS, después de activar el portal:

```bash
cd ~/riegoguard/current
bash integrations/preparar-simuladores-vps.sh
```

El script usa Docker para compilar el firmware con el dominio, la clave de Wokwi y el certificado raíz de Let's Encrypt. También prepara un `.pkt` que envía JSON por HTTPS con su propia clave. Vuelve a ejecutarlo tras cambiar el dominio, las claves o los simuladores. Los archivos incorporan las claves de telemetría y se sirven a través del acceso de operador.

En **Enlace ESP32**, descarga los proyectos preparados por el VPS.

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

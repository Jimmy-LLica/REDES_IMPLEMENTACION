# Despliegue automático de RiegoGuard sin dominio propio

GitHub Actions prueba cada cambio de `main`. El VPS consulta GitHub por HTTPS cada cinco minutos y despliega el commit que esté en `main` si su validación termina correctamente. `systemd` vuelve a iniciar estas consultas tras un reinicio. La sesión habitual de MobaXterm sigue sirviendo para administrar el VPS. No hay que modificar SSH, compartir claves con GitHub ni configurar secretos en el repositorio. [API de ejecuciones de GitHub Actions](https://docs.github.com/en/rest/actions/workflow-runs#list-workflow-runs-for-a-workflow) · [Temporizadores de systemd](https://www.freedesktop.org/software/systemd/man/latest/systemd.timer.html)

El portal se abre en `https://IP_PUBLICA:8443/`. El portal es el único servicio con un puerto publicado de forma predeterminada. PostgreSQL, Node-RED y LoRaWAN se comunican en la red de Docker. Usa la IPv4 que aparece en el panel del proveedor. El VPS genera una autoridad certificadora privada y un certificado para esa IP. Para autenticar la conexión desde Windows se importa una vez el certificado público de la autoridad. Wokwi lo recibe en su firmware. [Verificación de certificados TLS](https://github.com/curl/curl/blob/master/docs/SSLCERTS.md)

## 1. Instalar los requisitos en el VPS

Conéctate por MobaXterm. Si aún estás en el usuario `deploy` al que entraste desde `root`, ejecuta `exit` en una línea separada. Confirma con `whoami` que estás en `root`. Ejecuta estos comandos en Ubuntu 24.04 LTS. [Instalación oficial de Docker para Ubuntu](https://docs.docker.com/engine/install/ubuntu/)

```bash
(
  set -euo pipefail
  if [[ "$(id -u)" != 0 ]]; then
    echo 'Ejecuta el bloque como root.'
    exit 1
  fi
  apt-get update
  apt-get install -y ca-certificates curl openssl python3 tar util-linux
  if ! command -v docker >/dev/null; then
    install -m 0755 -d /etc/apt/keyrings
    curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
    chmod a+r /etc/apt/keyrings/docker.asc
    . /etc/os-release
    cat > /etc/apt/sources.list.d/docker.sources <<EOF
Types: deb
URIs: https://download.docker.com/linux/ubuntu
Suites: ${UBUNTU_CODENAME:-$VERSION_CODENAME}
Components: stable
Architectures: $(dpkg --print-architecture)
Signed-By: /etc/apt/keyrings/docker.asc
EOF
    apt-get update
    apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
  fi
  systemctl enable --now docker
  docker info --format '{{.ServerVersion}}'
  docker compose version
)
```

Si ya tienes Docker Engine del repositorio oficial pero falta Compose, ejecuta `apt-get install -y docker-compose-plugin`. Si Docker viene de otra distribución de paquetes, instala el complemento correspondiente a esa distribución.

Comprueba que el puerto TCP **8443** esté libre. Un puerto en uso muestra el proceso que lo ocupa.

```bash
ss -ltnp '( sport = :8443 )'
```

En el cortafuegos del proveedor permite TCP **8443** hacia el VPS. Si UFW ya está activo, ejecuta también `ufw allow 8443/tcp`. Conserva las reglas de SSH y los puertos que usan tus otros servicios. El actualizador necesita HTTPS saliente para GitHub y las dependencias del proyecto.

## 2. Instalar el actualizador y configurar el portal

Ejecuta el siguiente bloque como `root`. Descarga el instalador desde el repositorio público y lo ejecuta. Si es tu primera instalación, escribe la IPv4 pública y la contraseña para el usuario web `operador` cuando se soliciten. Si ya configuraste el portal en `/root/riegoguard/stack.env`, el instalador migra la antigua dirección de sslip.io a la IPv4 y conserva la contraseña y las claves. Si 8443 está ocupado, elige un puerto libre y antepone `RG_INSTALL_PORT=OTRO_PUERTO` al comando `bash "$carpeta/integrations/instalar-vps.sh"`. Si el temporizador estaba instalado, vuelve a ejecutar este bloque para actualizarlo.

```bash
(
  set -euo pipefail
  carpeta="$(mktemp -d)"
  trap 'rm -rf -- "$carpeta"' EXIT
  curl -fsSL --proto '=https' --proto-redir '=https' \
    https://codeload.github.com/Jimmy-LLica/REDES_IMPLEMENTACION/tar.gz/refs/heads/main \
    -o "$carpeta/riegoguard.tar.gz"
  tar -xzf "$carpeta/riegoguard.tar.gz" -C "$carpeta" --strip-components=1 \
    REDES_IMPLEMENTACION-main/integrations/instalar-vps.sh \
    REDES_IMPLEMENTACION-main/integrations/actualizar-vps.sh \
    REDES_IMPLEMENTACION-main/integrations/portal-vps.sh \
    REDES_IMPLEMENTACION-main/integrations/riegoguard-actualizar.service \
    REDES_IMPLEMENTACION-main/integrations/riegoguard-actualizar.timer
  bash "$carpeta/integrations/instalar-vps.sh"
)
```

El instalador activa `riegoguard-actualizar.timer` y solicita la primera consulta. Puedes cerrar MobaXterm después de la instalación. Cada consulta comprueba el commit actual de `main` y su ejecución del workflow **RiegoGuard - validar para el VPS**. Si el commit sigue en pruebas o falló, la versión que ya está activa sigue en servicio. Una validación exitosa permite descargar ese commit exacto, preparar los archivos de Wokwi y Cisco, aplicar las migraciones y comprobar el portal HTTPS. Los datos quedan en los volúmenes persistentes. [Consultar las validaciones](https://github.com/Jimmy-LLica/REDES_IMPLEMENTACION/actions/workflows/desplegar-vps.yml)

Si ya habías configurado secretos `VPS_*` o la variable `RG_DEPLOY_ENABLED` para el procedimiento anterior, el nuevo flujo prescinde de ellos. Puedes eliminarlos de la configuración de GitHub.

## 3. Comprobar el primer despliegue

```bash
systemctl list-timers --all riegoguard-actualizar.timer
journalctl -u riegoguard-actualizar.service -n 80 --no-pager
```

Busca **Despliegue verificado** y **Portal disponible** en el registro. La primera compilación puede tardar varios minutos. Comprueba el certificado según el paso 4 y abre la URL con tu navegador. Inicia sesión como `operador`. Comprueba los contenedores una vez que exista la versión activa.

```bash
cd /root/riegoguard/current/integrations
docker compose --env-file /root/riegoguard/stack.env --profile vps --profile web ps
```

Para forzar una consulta sin esperar el temporizador, ejecuta `systemctl start --no-block riegoguard-actualizar.service`. Para ver el progreso en vivo, ejecuta `journalctl -fu riegoguard-actualizar.service` y vuelve al prompt con Ctrl+C. Si el portal falla, comprueba el puerto configurado y el error del servicio. Para pausar las consultas automáticas usa `systemctl disable --now riegoguard-actualizar.timer`. Para reanudarlas, usa `systemctl enable --now riegoguard-actualizar.timer`.

## 4. Configurar la confianza HTTPS en Windows

Desde tu sesión de MobaXterm, copia a Descargas **solo** el certificado público que genera el VPS. El panel SFTP permite descargar la ruta `/root/riegoguard/tls/RiegoGuard-CA.crt`. Las claves privadas permanecen en el servidor.

En PowerShell de Windows, importa el certificado para tu usuario. Si el navegador o Packet Tracer estaban abiertos, vuelve a abrirlos después de importarlo. [Referencia de certutil](https://learn.microsoft.com/windows-server/administration/windows-commands/certutil#-addstore)

```powershell
certutil -user -addstore Root (Join-Path $env:USERPROFILE 'Downloads\RiegoGuard-CA.crt')
```

Abre `https://IP_PUBLICA:8443/` con tu IPv4 real. El servicio renueva el certificado del servidor utilizando la misma autoridad antes de que venza. El VPS puede comprobar la respuesta de autenticación sin depender del almacén de Windows.

```bash
ip="$(sed -n 's/^RG_PUBLIC_HOST=//p' /root/riegoguard/stack.env)"
puerto="$(sed -n 's/^RG_PUBLIC_PORT=//p' /root/riegoguard/stack.env)"
curl --cacert /root/riegoguard/tls/RiegoGuard-CA.crt \
  --connect-to "$ip:$puerto:127.0.0.1:$puerto" \
  --silent --output /dev/null --write-out '%{http_code}\n' "https://$ip:$puerto/riegoguard/panel"
```

La respuesta esperada es `401` antes de iniciar sesión.

## 5. Abrir Wokwi y Packet Tracer

En **Enlace ESP32**, descarga los proyectos que generó el despliegue. Cada archivo lleva la URL HTTPS y la clave de su propio simulador. Vuelve a descargarlos si cambia la IP, el puerto o las claves.

- **Wokwi.** Descomprime el ZIP, abre la carpeta en VS Code y ejecuta **Wokwi: Start Simulator**. El ZIP incluye el firmware y el chip personalizado que usa el circuito. Un enlace de wokwi.com exige crear y guardar allí un proyecto adaptado a su editor web. [Wokwi en VS Code](https://docs.wokwi.com/vscode/getting-started) · [Modelo del chip como WASM](https://docs.wokwi.com/guides/custom-chips-to-wasm)
- **Packet Tracer.** Descarga el `.pkt` desde el panel y ábrelo con Packet Tracer 9.0.1. En Realtime ejecuta las estaciones Norte y Sur y la pasarela PASARELA-NODERED. En el cliente permite el acceso HTTP externo si Cisco lo solicita. El enlace del portal entrega el archivo y Cisco ejecuta la topología en tu PC. [Descarga e instalación de Packet Tracer](https://www.netacad.com/resources/lab-downloads)

Comprueba que el contador de muestras de Centro crezca y que Cisco muestre HTTP 200. Para verificar Norte y Sur por Cisco, detén temporalmente LWN y espera a que expiren sus muestras LoRaWAN. Reactívalo al terminar. Una respuesta HTTP 409 puede indicar que la parcela aún tiene a LoRaWAN como fuente vigente.

## Registrar LoRaWAN desde el VPS

El despliegue registra y arranca automáticamente el gateway y los tres nodos LoRaWAN la primera vez. Conserva las claves en `~/riegoguard/provision` y registra el éxito en `inicializado-v1`. Los siguientes despliegues conservan los cortes deliberados del laboratorio. Comprueba en **Redes** tres parcelas LoRaWAN vigentes tras los primeros intervalos de 30/33/36 segundos. El siguiente bloque sirve para volver a registrar manualmente el escenario o actualizar el decoder. Node-RED también admite el payload binario directamente.

```bash
cd ~/riegoguard/current/integrations
compose=(docker compose --env-file "$HOME/riegoguard/stack.env" --profile vps --profile web)
export RG_CHIRPSTACK_TOKEN=$("${compose[@]}" exec -T chirpstack \
  chirpstack --config /etc/chirpstack create-api-key --name riegoguard-provision \
  | sed -n 's/^token: //p')
test -n "$RG_CHIRPSTACK_TOKEN" || { echo 'ChirpStack no devolvió una clave'; exit 1; }
install -d -m 700 "$HOME/riegoguard/provision"
docker run --rm --network riegoguard-v2_default -u "$(id -u):$(id -g)" \
  -e RG_CHIRPSTACK_TOKEN -e RG_CHIRPSTACK_KEYS_FILE=/provision/claves-nodos.local.json \
  -e RG_CHIRPSTACK_API=http://rest-api:8090/api -e RG_LWN_API=http://lwn:8000/api \
  -v "$(cd .. && pwd -P):/app:ro" -v "$HOME/riegoguard/provision:/provision" \
  -w /app node:22-alpine node integrations/provisionar.js
unset RG_CHIRPSTACK_TOKEN
```

Confirma el registro y la recepción de tramas en **Central de parcelas**. Puedes ver los logs en el VPS con `"${compose[@]}" logs --tail=100 chirpstack gateway-bridge lwn node-red`. [CLI oficial de ChirpStack](https://www.chirpstack.io/docs/chirpstack/use/cli-commands.html)

## Consolas oficiales de LWN-Simulator y ChirpStack v4

El mismo puerto HTTPS (`8443`, protegido con el usuario `operador`) expone directamente las dos interfaces web reales de la red LoRaWAN sin necesidad de abrir puertos adicionales ni túneles SSH:

- **Mapa interactivo LWN-Simulator:** `https://IP_PUBLICA:8443/lwn` (también accesible desde la pestaña **Redes → LoRaWAN y MQTT → Abrir mapa LWN-Simulator**). Permite encender o apagar nodos, moverlos en el mapa o cambiar su *Spreading Factor* y ver el efecto en vivo en RiegoGuard.
- **Consola oficial ChirpStack v4:** `https://IP_PUBLICA:8443/chirpstack` (accesible desde **Redes → LoRaWAN y MQTT → Abrir consola ChirpStack v4**). Permite inspeccionar en vivo **Gateways → LoRaWAN frames** y **Applications → RiegoGuard Tacna**. Una instalación nueva de ChirpStack utiliza el acceso inicial documentado `admin` / `admin`; cámbialo en **Users → admin** al ingresar por primera vez.

## Enlace opcional de Power BI Service

La vista **Analítica** muestra los gráficos nativos con datos del PostgreSQL del VPS. Para esta vista basta el navegador. Si quieres añadir un informe de Microsoft, el proyecto `integrations/powerbi/RiegoGuard.pbip` contiene las tres páginas para autoría. Un autor con acceso a Power BI Service publica el informe y los permisos de lectura desde su espacio de trabajo. Para que el servicio actualice el modelo, debe tener una conexión de datos soportada que alcance PostgreSQL. `localhost:5433` es el origen del modo de autoría por túnel y debe reemplazarse en el modelo publicado. Con PostgreSQL en una red privada, el servicio necesita un gateway de datos compatible o un origen de datos accesible desde Power BI Service. El portal conserva SQL en la red privada del VPS.

Desde el informe publicado, selecciona **Archivo → Insertar informe → Sitio web o portal** y copia el enlace seguro `https://app.powerbi.com/reportEmbed?reportId=…`. En el portal de RiegoGuard, abre **Analítica → Vincular un informe publicado**, pega el enlace seguro y pulsa **Vincular**. El portal guarda el enlace en el volumen de Node-RED. Para la configuración inicial también se admite **RG_POWERBI_EMBED_URL** en `~/riegoguard/stack.env`.

```dotenv
RG_POWERBI_EMBED_URL='https://app.powerbi.com/reportEmbed?reportId=ID_REAL&autoAuth=true'
```

```bash
systemctl start --no-block riegoguard-actualizar.service
```

En RiegoGuard abre **Power BI**. El informe se renderiza dentro de la pestaña y Microsoft solicita inicio de sesión según los permisos y la licencia o capacidad del espacio. Los lectores pueden usar el navegador. Para la modalidad sin cuentas de Microsoft para lectores, se requiere Power BI Embedded con capacidad y un flujo de autenticación diferente. [Inserción segura de Power BI](https://learn.microsoft.com/en-us/power-bi/collaborate-share/service-embed-secure)

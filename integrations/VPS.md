# Despliegue automático desde GitHub en tu VPS

Para abrir RiegoGuard y Power BI en el navegador y conectar los simuladores directamente por HTTPS, sigue [Acceso web sin túnel](VPS-WEB.md). Esta guía conserva el procedimiento de administración por túnel SSH.

Este procedimiento deja Docker en el VPS y Wokwi, Cisco Packet Tracer y Power BI Desktop en tu PC. El flujo de GitHub Actions ya está en `.github/workflows/desplegar-vps.yml`. Al subir cambios a `main`, primero ejecuta pruebas y valida Compose; si habilitas el despliegue, publica esa versión por SSH, construye los contenedores, aplica las migraciones y comprueba Node-RED. Si falla su comprobación de salud, intenta recuperar la versión anterior.

## 1. Preparar el VPS una vez

Los comandos usan Ubuntu 24.04 LTS en el VPS. Para construir las imágenes, parte de 2 vCPU, 4 GB de RAM y espacio para Docker y el histórico. Entra por SSH con tu usuario administrador habitual y ejecuta `cat /etc/os-release` para confirmar la distribución.

Instala las utilidades que usa el despliegue.

```bash
sudo apt-get update
sudo apt-get install -y ca-certificates curl python3 tar openssh-server
sudo systemctl enable --now ssh
```

Si `docker version` o `docker compose version` faltan y el VPS aún no tiene paquetes de Docker de otra distribución, instala Docker Engine y Compose desde el repositorio oficial. En un VPS que ya ejecuta contenedores, conserva su instalación y añade el complemento Compose desde el repositorio de esa instalación. [Instalación oficial de Docker para Ubuntu](https://docs.docker.com/engine/install/ubuntu/)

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

Puedes usar tu cuenta habitual o crear una llamada `deploy`. El grupo Docker permite administrar el host. Asigna el acceso solo a la cuenta que usarás para desplegar.

```bash
# Ejecuta adduser solo si la cuenta todavía no existe.
id deploy >/dev/null 2>&1 || sudo adduser --disabled-password --gecos "" deploy
sudo usermod -aG docker deploy
sudo -iu deploy
```

Entra por SSH como esa cuenta y comprueba:

```bash
docker version
docker info --format '{{.ServerVersion}}'
docker compose version
python3 --version
curl --version
mkdir -p ~/riegoguard
```

No abras los puertos 1880, 1883, 5432, 8000 ni 8080 en Internet. Compose los publica en loopback. El acceso desde tu PC se hace con SSH; esa conexión permite trabajar sin publicar el editor de Node-RED ni credenciales de PostgreSQL.

## 2. Preparar Windows si falta alguna herramienta

Instala únicamente los componentes que necesites. Abre una nueva consola después de usar WinGet. Tu instalación actual de Power BI Desktop sirve para el proyecto.

```powershell
winget install --id Git.Git --exact --source winget
winget install --id GitHub.cli --exact --source winget
winget install --id OpenJS.NodeJS.LTS --exact --source winget
winget install --id Microsoft.VisualStudioCode --exact --source winget
code --install-extension wokwi.wokwi-vscode
# Para otra PC que todavía no tenga Power BI Desktop.
winget install --id Microsoft.PowerBI --exact --source winget
```

Si `ssh -V` falla, ejecuta este comando en PowerShell como administrador. Si WinGet falta, instala [App Installer](https://learn.microsoft.com/windows/package-manager/winget/). [OpenSSH para Windows](https://learn.microsoft.com/windows-server/administration/openssh/openssh_install_firstuse)

```powershell
Add-WindowsCapability -Online -Name OpenSSH.Client~~~~0.0.1.0
```

Si falta Cisco Packet Tracer, obtén el instalador para Windows desde [Cisco Networking Academy](https://www.netacad.com/resources/lab-downloads) e inícialo desde Descargas. Reemplaza el nombre del ejemplo por el archivo que descargaste.

```powershell
Start-Process -FilePath "$env:USERPROFILE\Downloads\NOMBRE_DEL_INSTALADOR.exe" -Wait
```

## 3. Configurar GitHub una vez

Los archivos de esta mejora deben estar guardados y subidos al repositorio `Jimmy-LLica/REDES_IMPLEMENTACION`. Esta carpeta es la raíz del repositorio. El workflow aparece en la pestaña **Actions** después de subir `.github/workflows/desplegar-vps.yml`.

En tu PC crea una clave exclusiva para el despliegue:

```powershell
$repo = 'Jimmy-LLica/REDES_IMPLEMENTACION'
$vpsHost = 'TU_VPS'
$vpsUser = 'deploy'
$vpsPort = 22
$adminSsh = 'TU_USUARIO_ADMIN@TU_VPS'

New-Item -ItemType Directory -Force "$env:USERPROFILE/.ssh" | Out-Null
$deployKey = "$env:USERPROFILE/.ssh/riegoguard-actions"
ssh-keygen -t ed25519 -f $deployKey -C 'riegoguard-actions'
```

Si usas esta clave con el workflow, deja vacía la frase de paso al crearla para que GitHub Actions pueda autenticar sin intervención. Si el archivo ya existe, conserva la clave o elige otro nombre. Con tu cuenta administradora SSH habitual, instala la clave pública para `deploy`. El comando supone que esa cuenta se llama `deploy` y su casa es `/home/deploy`. Después verifica el acceso por la nueva clave. Para tu túnel personal usa tu identidad SSH habitual o una clave personal autorizada en el VPS.

```powershell
scp -P $vpsPort "$deployKey.pub" "${adminSsh}:riegoguard-actions.pub"
ssh -t -p $vpsPort $adminSsh "sudo install -d -m 700 -o deploy -g deploy /home/deploy/.ssh && tr -d '\r' < riegoguard-actions.pub | sudo -u deploy tee -a /home/deploy/.ssh/authorized_keys >/dev/null && sudo chmod 600 /home/deploy/.ssh/authorized_keys"
ssh -i $deployKey -o IdentitiesOnly=yes -p $vpsPort "${vpsUser}@${vpsHost}" "docker info --format '{{.ServerVersion}}'"
```

En **Settings → Secrets and variables → Actions**, crea estos secretos de repositorio o del entorno `production`:

| Secreto | Valor |
| --- | --- |
| `VPS_HOST` | IP o nombre del VPS, sin `http://` |
| `VPS_USER` | Usuario SSH, por ejemplo `deploy` |
| `VPS_PORT` | Puerto SSH; normalmente `22` |
| `VPS_SSH_KEY` | Contenido completo de la clave privada, con saltos de línea |
| `VPS_KNOWN_HOSTS` | Entrada de host SSH verificada contra la huella del VPS |

Puedes cargar esos valores con GitHub CLI. Antes de ejecutar el bloque, compara la huella de `ssh-keyscan` con la de la consola del proveedor. En el VPS, `sudo ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` muestra la huella de la clave Ed25519 del servidor. Deja la clave privada en tu carpeta `.ssh`.

```powershell
$hostKeys = ssh-keyscan -p $vpsPort -t ed25519 $vpsHost
$hostKeys | ssh-keygen -lf -
# Continúa cuando la huella coincida con la obtenida en el VPS.
gh auth login --hostname github.com --web
gh secret set VPS_HOST --repo $repo --body $vpsHost
gh secret set VPS_USER --repo $repo --body $vpsUser
gh secret set VPS_PORT --repo $repo --body "$vpsPort"
Get-Content -Raw $deployKey | gh secret set VPS_SSH_KEY --repo $repo
$hostKeys | gh secret set VPS_KNOWN_HOSTS --repo $repo
gh variable set RG_DEPLOY_ENABLED --repo $repo --body true
```

La variable activa el trabajo de despliegue. Si el entorno **production** tiene revisores obligatorios, GitHub esperará la aprobación de ese entorno. [Secretos de GitHub Actions](https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/use-secrets)

## 4. Primer despliegue

Ejecuta el primer despliegue desde tu PC. También puedes iniciarlo en **Actions → RiegoGuard - pruebas y despliegue VPS → Run workflow**, seleccionando `main`. Luego cada push a `main` dispara la actualización automáticamente.

```powershell
gh workflow run desplegar-vps.yml --ref main --repo $repo
gh run list --workflow desplegar-vps.yml --limit 5 --repo $repo
# Sustituye ID por el número de la ejecución anterior.
gh run watch ID --repo $repo --exit-status
# Si falla, consulta los pasos que fallaron.
gh run view ID --repo $repo --log-failed
```

La primera ejecución genera contraseñas locales aleatorias en `~/riegoguard/stack.env`; las siguientes las reutilizan. El histórico reside en volúmenes Docker y no dentro de una versión del código. Cada entrega queda en `~/riegoguard/releases/COMMIT` y el enlace `~/riegoguard/current` apunta a la versión verificada.

Comprueba en el VPS:

```bash
cd ~/riegoguard/current/integrations
docker compose --env-file ~/riegoguard/stack.env --profile vps ps
curl -fsS http://127.0.0.1:1880/riegoguard/estado
docker compose --env-file ~/riegoguard/stack.env --profile vps logs --tail=80 chirpstack gateway-bridge node-red lwn
```

La respuesta de Node-RED debe indicar `version: 6` y un contador `ticks` creciente. Al inicio las parcelas pueden aparecer sin datos: desplegar los contenedores no registra automáticamente dispositivos OTAA sin autorización de ChirpStack. El siguiente paso los registra una sola vez.

## 5. Abrir el túnel desde Windows

Cierra primero tu Node-RED local si ocupa 1880. Ejecuta en PowerShell y conserva esa consola abierta:

```powershell
ssh -N -o ExitOnForwardFailure=yes -o ServerAliveInterval=30 -L 1880:127.0.0.1:1880 -L 8080:127.0.0.1:8080 -L 8090:127.0.0.1:8090 -L 8000:127.0.0.1:8000 -L 5433:127.0.0.1:5432 deploy@TU_VPS
```

Añade `-p PUERTO` si tu SSH no utiliza 22. El puerto 5433 local evita interferir con un PostgreSQL que ya tengas en tu PC.

También puedes usar el iniciador de la carpeta: `./Iniciar-Integraciones.ps1 -VpsHost TU_VPS -VpsUser deploy`. Este iniciador abre el túnel; no instala ni necesita Docker en Windows.

| Aplicación en tu PC | Dirección a través del túnel |
| --- | --- |
| Panel 3D | `http://127.0.0.1:1880/riegoguard/panel?view=parcel3d` |
| Central | `http://127.0.0.1:1880/riegoguard/panel?view=central` |
| ChirpStack | `http://127.0.0.1:8080` |
| LWN y mapa | `http://127.0.0.1:8000` |
| Power BI / PostgreSQL | `localhost:5433`, base `riegoguard` |

Wokwi conserva `http://host.wokwi.internal:1880/riegoguard/esp32`, usando su gateway local. Packet Tracer conserva `http://127.0.0.1:1880/riegoguard/red`. Ambos atraviesan el mismo túnel hacia Node-RED en el VPS. Si cierras el túnel, dejan de enviar: el vencimiento debe verse en las tarjetas y el ESP32 debe cerrar sus salidas.

## 6. Registrar el gateway y los tres nodos LoRaWAN

Abre ChirpStack a través del túnel. Una instalación nueva utiliza el acceso inicial documentado `admin` / `admin`; cambia la contraseña al entrar. En **API keys**, crea una clave de administrador para el aprovisionamiento. No la subas al repositorio.

En una segunda consola de tu PC, abre tu copia actualizada del proyecto. Si todavía no la tienes, usa `git clone https://github.com/Jimmy-LLica/REDES_IMPLEMENTACION.git` y entra a `REDES_IMPLEMENTACION`. Comprueba primero el acceso al panel por el túnel.

```powershell
Invoke-RestMethod 'http://127.0.0.1:1880/riegoguard/estado' | Select-Object version
node --version
$env:RG_CHIRPSTACK_TOKEN = Read-Host 'API key de ChirpStack'
try { node integrations/provisionar.js } finally { Remove-Item Env:RG_CHIRPSTACK_TOKEN }
```

El script crea el tenant, el perfil AU915, la aplicación con codec, un gateway y Norte, Sur y Este. Es idempotente para los recursos ya creados. Las claves de los dispositivos se guardan en `integrations/claves-nodos.local.json`, excluido de Git; conserva ese archivo si cambias de PC. Esas claves no se regeneran en cada despliegue.

Después de registrar, se inicia LWN. En su mapa revisa las posiciones de Tacna; son ubicaciones de ensayo. Espera las uniones OTAA y los siguientes uplinks, a intervalos de 30/33/36 segundos. En Node-RED debe aparecer conectado el nodo **ChirpStack · uplinks LoRaWAN**. La Central debe mostrar las tres fuentes como LoRaWAN cuando lleguen sus paquetes aceptados.

Si ya existe una simulación LWN configurada, detenla antes de volver a aprovisionar. Los datos de LWN y ChirpStack permanecen en sus volúmenes. Una actualización de código reinicia los procesos pero conserva esos recursos.

## 7. Conectar Wokwi, Packet Tracer y Power BI Desktop

Abre la carpeta `wokwi` con `code ./wokwi`. Activa tu licencia de Wokwi para VS Code y ejecuta **Wokwi: Start Simulator** en la paleta de comandos. El repositorio incluye el firmware y el chip WASM. La extensión incluye el gateway privado que conecta `host.wokwi.internal` a tu PC. Mantén visible la pestaña de simulación y revisa que Tacna Centro figure vigente y que su contador avance. [Wokwi para VS Code](https://docs.wokwi.com/vscode/getting-started) · [Gateway integrado](https://docs.wokwi.com/vscode/project-config#iot-gateway-esp32-wifi)

Para probar Cisco, abre `packet-tracer/RiegoGuard-Red.pkt` en **Realtime**. Ejecuta los programas de Norte, Sur y la pasarela. Detén temporalmente LWN si ya está enviando datos para Norte y Sur y espera hasta que venzan sus muestras. Abre la Central y comprueba que aparezca la fuente Packet Tracer con HTTP 200. Cuando completes la prueba, vuelve a iniciar LWN.

```bash
cd ~/riegoguard/current/integrations
docker compose --env-file ~/riegoguard/stack.env --profile vps stop lwn
# Prueba las parcelas de Packet Tracer desde Windows.
docker compose --env-file ~/riegoguard/stack.env --profile vps start lwn
```

Abre `integrations/powerbi/RiegoGuard.pbip` con el túnel activo. El modelo apunta a `localhost:5433`, base `riegoguard`, mediante el conector nativo PostgreSQL. Usa autenticación de base de datos, usuario `riegoguard` y la contraseña privada de `~/riegoguard/stack.env`. No pegues esa contraseña en GitHub ni en el código M.

Pulsa **Actualizar** después de que el stack reciba datos. Las páginas son **Operación agronómica**, **Calibración y sensores** y **Desempeño LoRaWAN simulado**. Se entrega en modo Import; no requiere publicar en el servicio de Power BI. El archivo de proyecto puede abrir sin filas antes del primer histórico, pero actualizar necesita el túnel y PostgreSQL funcionando.

## 8. Verificar fallos y recuperación

Para detener SQL y comprobar la cola sin borrar datos:

```bash
cd ~/riegoguard/current/integrations
docker compose --env-file ~/riegoguard/stack.env --profile vps stop postgres
# Observa la cola pendiente en la Central mientras continúan los paquetes Wokwi.
docker compose --env-file ~/riegoguard/stack.env --profile vps start postgres
```

Para detener el gateway, usa `stop gateway-bridge` y luego `start gateway-bridge`. Las parcelas LoRaWAN vencen tras 90 s sin paquetes actuales. Para Cisco corta un cable virtual de una sola estación y comprueba el vencimiento a 8,5 s de esa parcela, mientras la otra sigue recibiéndose.

No ejecutes `docker compose down -v` para actualizar: elimina el histórico y los recursos OTAA. El pipeline usa `up -d` y conserva los volúmenes. El respaldo regular de PostgreSQL y de `stack.env` debe quedar a cargo de la administración del VPS; el rollback del código no revierte cambios ni sustituye ese respaldo.

## Estado de verificación

El código y las configuraciones se verifican localmente; el despliegue en tu VPS necesita los secretos SSH y activar la variable de GitHub. No se han proporcionado credenciales del VPS en esta conversación, por lo que no se afirma que ya exista un despliegue remoto ni una conexión SQL en producción.

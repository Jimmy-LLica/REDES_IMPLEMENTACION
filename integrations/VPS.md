# Administración de RiegoGuard por túnel SSH

Completa primero la [instalación automática por HTTPS](VPS-WEB.md). El VPS obtiene versiones de GitHub. Esta guía describe un túnel opcional para administrar servicios internos desde tu PC con tu usuario SSH habitual.

Para usar los ejemplos de PowerShell que ejecutan `ssh`, verifica el cliente con `ssh -V`. También puedes configurar los mismos reenvíos de puerto desde MobaXterm. Para ejecutar `provisionar.js` desde Windows necesitas Node.js. Ese paso también se describe [desde el VPS con Docker](VPS-WEB.md#registrar-lorawan-desde-el-vps).

En el VPS, añade `RG_TUNNEL_ENABLED=true` a `/root/riegoguard/stack.env` y ejecuta `systemctl start --no-block riegoguard-actualizar.service`. Espera la verificación antes de abrir el túnel. Este modo añade los puertos de administración en loopback. PostgreSQL usa el puerto **15432** del VPS y **5433** en tu PC.

## 1. Abrir el túnel desde Windows

Cierra primero tu Node-RED local si ocupa 1880. Ejecuta en PowerShell y conserva esa consola abierta:

```powershell
ssh -N -o ExitOnForwardFailure=yes -o ServerAliveInterval=30 -L 1880:127.0.0.1:1880 -L 8080:127.0.0.1:8080 -L 8090:127.0.0.1:8090 -L 8000:127.0.0.1:8000 -L 5433:127.0.0.1:15432 TU_USUARIO_SSH@TU_VPS
```

Añade `-p PUERTO` si tu SSH no utiliza 22. El puerto 5433 local evita interferir con un PostgreSQL que ya tengas en tu PC.

También puedes usar el iniciador de la carpeta: `./Iniciar-Integraciones.ps1 -VpsHost TU_VPS -VpsUser TU_USUARIO_SSH`. Este iniciador abre el túnel; no instala ni necesita Docker en Windows.

| Aplicación en tu PC | Dirección a través del túnel |
| --- | --- |
| Panel 3D | `http://127.0.0.1:1880/riegoguard/panel?view=parcel3d` |
| Central | `http://127.0.0.1:1880/riegoguard/panel?view=central` |
| ChirpStack | `http://127.0.0.1:8080` |
| LWN y mapa | `http://127.0.0.1:8000` |
| Power BI / PostgreSQL | `localhost:5433`, base `riegoguard` |

Wokwi conserva `http://host.wokwi.internal:1880/riegoguard/esp32`, usando su gateway local. Packet Tracer conserva `http://127.0.0.1:1880/riegoguard/red`. Ambos atraviesan el mismo túnel hacia Node-RED en el VPS. Si cierras el túnel, dejan de enviar: el vencimiento debe verse en las tarjetas y el ESP32 debe cerrar sus salidas.

## 2. Registrar el gateway y los tres nodos LoRaWAN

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

## 3. Conectar Wokwi, Packet Tracer y Power BI Desktop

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

## 4. Verificar fallos y recuperación

Para detener SQL y comprobar la cola sin borrar datos:

```bash
cd ~/riegoguard/current/integrations
docker compose --env-file ~/riegoguard/stack.env --profile vps stop postgres
# Observa la cola pendiente en la Central mientras continúan los paquetes Wokwi.
docker compose --env-file ~/riegoguard/stack.env --profile vps start postgres
```

Para detener el gateway, usa `stop gateway-bridge` y luego `start gateway-bridge`. Las parcelas LoRaWAN vencen tras 90 s sin paquetes actuales. Para Cisco corta un cable virtual de una sola estación y comprueba el vencimiento a 8,5 s de esa parcela, mientras la otra sigue recibiéndose.

No ejecutes `docker compose down -v` para actualizar: elimina el histórico y los recursos OTAA. El pipeline usa `up -d` y conserva los volúmenes. El respaldo regular de PostgreSQL y de `stack.env` debe quedar a cargo de la administración del VPS; el rollback del código no revierte cambios ni sustituye ese respaldo.

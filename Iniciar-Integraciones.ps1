param(
  [Parameter(Mandatory=$true)][ValidatePattern('^[a-zA-Z0-9][a-zA-Z0-9.-]*$')][string]$VpsHost,
  [ValidatePattern('^[a-z_][a-z0-9_-]*$')][string]$VpsUser='deploy',
  [ValidateRange(1,65535)][int]$VpsPort=22
)
$ErrorActionPreference='Stop'
if (-not (Get-Command ssh -ErrorAction SilentlyContinue)) { throw 'Se requiere el cliente OpenSSH de Windows.' }
Write-Host 'Conectando el panel, Wokwi, Packet Tracer y Power BI al VPS mediante SSH.'
Write-Host 'Activa RG_TUNNEL_ENABLED en el VPS antes de iniciar el túnel.'
Write-Host 'Deja esta consola abierta. Cierra el Node-RED local si ocupa 1880.'
Write-Host 'Panel http://127.0.0.1:1880/riegoguard/panel?view=parcel3d'
Write-Host 'ChirpStack http://127.0.0.1:8080 · LWN http://127.0.0.1:8000 · SQL localhost:5433'
& ssh -N -p $VpsPort -o ExitOnForwardFailure=yes -o ServerAliveInterval=30 -L 1880:127.0.0.1:1880 -L 8080:127.0.0.1:8080 -L 8090:127.0.0.1:8090 -L 8000:127.0.0.1:8000 -L 5433:127.0.0.1:15432 "$VpsUser@$VpsHost"
if ($LASTEXITCODE -ne 0) { throw 'El túnel no pudo mantenerse; revisa la cuenta SSH y los puertos locales.' }

# Arquitectura de Redes SI-882 — RiegoGuard Tacna

Documento técnico de la infraestructura real implementada en el proyecto, alineada con los módulos del curso **SI-882 Redes y Comunicación de Datos I (ITN v7.0)**.

---

## 1. Segmentación IPv4 con VLSM, DMZ e IPs estáticas (Módulos 8, 11 y 16)

Bloque asignado: `10.40.0.0/24` dividido mediante **VLSM** en cuatro subredes `/28` (`255.255.255.240`, 14 hosts utilizables cada una):

| Subred | Red VLSM | Broadcast | Aislamiento | Servicios e IPv4 estática |
|---|---|---|---|---|
| **DMZ / Borde Web** (`net_dmz`) | `10.40.0.0/28` | `10.40.0.15` | `internal: false` (puerto público `8443`) | `portal` (`.2`), `node-red` (`.3`), `chirpstack` (`.4`), `lwn` (`.5`) |
| **Campo LPWAN** (`net_campo`) | `10.40.0.16/28` | `10.40.0.31` | `internal: true` (aislada) | `lwn` (`.18`), `gateway-bridge` (`.19`), `mosquitto` (`.20`) |
| **Core / Mensajería** (`net_core`) | `10.40.0.32/28` | `10.40.0.47` | `internal: true` (aislada) | `chirpstack` (`.34`), `mosquitto` (`.35`), `node-red` (`.36`), `rest-api` (`.37`), `coredns` (`.38`) |
| **Datos / Persistencia** (`net_datos`) | `10.40.0.48/28` | `10.40.0.63` | `internal: true` (aislada de DMZ) | `postgres` (`.50`), `redis` (`.51`), `chirpstack` (`.52`), `node-red` (`.53`) |

- El proxy inverso público (`portal` / Caddy en `10.40.0.2`) reside únicamente en `net_dmz` y **no tiene ruta ni alcance IP** hacia `postgres` (`10.40.0.50:5432`), `redis` ni `gateway-bridge`.

---

## 2. Dual Stack IPv4 + IPv6 ULA `/64` y NDP (Módulos 9.3 y 12)

Prefijo privado **ULA RFC 4193**: `fd40:7ac4::/48`, subneteado por hexteto de subred en cuatro `/64`:

| Zona | Prefijo `/64` | Gateway | Direcciones IPv6 estáticas |
|---|---|---|---|
| **DMZ** | `fd40:7ac4:0:1::/64` | `::1` | `portal` (`::2`), `node-red` (`::3`), `chirpstack` (`::4`), `lwn` (`::5`) |
| **Campo** | `fd40:7ac4:0:2::/64` | `::1` | `lwn` (`::18`), `gateway-bridge` (`::19`), `mosquitto` (`::20`) |
| **Core** | `fd40:7ac4:0:3::/64` | `::1` | `chirpstack` (`::34`), `mosquitto` (`::35`), `node-red` (`::36`), `rest-api` (`::37`), `coredns` (`::38`) |
| **Datos** | `fd40:7ac4:0:4::/64` | `::1` | `postgres` (`::50`), `redis` (`::51`), `chirpstack` (`::52`), `node-red` (`::53`) |

---

## 3. Seguridad en profundidad: AAA, ACL MQTT, TLS y Firewall SPI (Módulos 1 y 16)

1. **Mosquitto AAA + ACL (`integrations/mosquitto.conf`, `mosquitto.acl`):**
   - `allow_anonymous false`, hashes PBKDF2-SHA512 (`$7$20000$...`) generados en `integrations/preparar.js`.
   - Mínimo privilegio por cuenta:
     - `gw-bridge`: `readwrite au915_0/gateway/#`
     - `chirpstack`: `readwrite au915_0/gateway/#` y `application/#`
     - `nodered`: **solo lectura** `read application/+/device/+/event/up`
2. **Hardening y contabilidad AAA en Caddy (`integrations/Caddyfile`):**
   - TLS/HTTPS en puerto `8443` con CA propia, `Basic Auth` bcrypt, llaves por simulador (`X-RiegoGuard-Key`), encabezados `Strict-Transport-Security`, `X-Frame-Options: SAMEORIGIN`, `X-Content-Type-Options: nosniff`, límite `max_size` de cuerpo y registro JSON de accesos a `stdout`.
3. **Firewall SPI en el VPS (`integrations/instalar-vps.sh`):**
   - Reglas `ufw` con política `default deny incoming` permitiendo únicamente `22/tcp` y `${RG_PUBLIC_PORT}/tcp` (`8443`).

---

## 4. Servidor DNS autoritativo interno (`CoreDNS`, Módulos 14, 15.4 y 17.7)

- Servicio `coredns` escuchando en `10.40.0.38:53` (`fd40:7ac4:0:3::38:53`) para:
  - Zona directa `riegoguard.tacna.local`: registros `A`, `AAAA` y `SRV` (`_https._tcp`, `_mqtt._tcp`, `_postgresql._tcp`, `_lorawan._udp`).
  - Zona inversa `0.40.10.in-addr.arpa`: registros `PTR`.

---

## 5. Línea base de red real y capturas `.pcap` (Módulos 3, 9, 14 y 17)

- **`app/red-sonda.js` + `GET /riegoguard/red/linea-base`:** mide latencia real de handshake TCP (3 vías) IPv4 e IPv6, consultas DNS UDP 53, interfaces reales (MAC, IPv4 `/28`, IPv6 ULA/LLA), tabla ARP (`/proc/net/arp`), rutas (`/proc/net/route`) y sockets TCP/UDP, guardando cada muestreo en TimescaleDB (`fact_linea_base_red` y vista `bi_linea_base_red`).
- **Pruebas interactivas web 100 % sin SSH (`GET /riegoguard/red/prueba?tipo=...`):** en la pestaña **Redes → Pruebas interactivas en vivo sobre el VPS (SI-882)** se ejecutan cinco verificaciones reales desde Node-RED:
  1. **Mosquitto AAA / ACL (`mqtt-aaa`):** paquetes binarios MQTT v5.0 reales (anónimo rechazado, credencial inválida rechazada, `PUBLISH` QoS 1 denegado por ACL `RC 0x87` en `application/...` y `au915_0/gateway/...`, y `SUBSCRIBE` autorizado `RC 0x01`) con tramas TX/RX en hexadecimal.
  2. **Consultor DNS (`dns`):** consultas en vivo por UDP 53 (`10.40.0.38`) para cualquier host interno o zona completa (`A`, `AAAA`, `PTR`, `SRV`, `SOA`) con salida estilo `dig`.
  3. **VLSM /28 · IPv6 · Aislamiento (`vlsm`):** auditoría del bloque `10.40.0.0/24`, matriz real de aislamiento de `net_campo` y verificación matemática EUI-64 (RFC 4291) frente a las `fe80::` reales del kernel Linux.
  4. **Transporte IPv4 vs IPv6 + TLS/401 (`transporte`):** ráfagas de 3 handshakes TCP con tupla real `IP:puerto` y jitter, más auditoría TLS X.509 y respuesta `HTTP 401` sin credenciales contra Caddy (`10.40.0.2:443`).
  5. **Histórico SQL (`sql-historico`):** consulta en vivo a TimescaleDB (`bi_linea_base_red` y conteo de las 5 hipertablas).
- **Capturas para Wireshark:** ejecuta en el VPS `bash integrations/capturar-trafico-vps.sh 30 captura.pcap` para inspeccionar paquetes reales Semtech `UDP 1700`, MQTT `TCP 1883`, DNS `UDP 53`, PostgreSQL `TCP 5432` e `ICMP/ICMPv6`.

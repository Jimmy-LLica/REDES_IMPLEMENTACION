# RiegoGuard v2 realista — funcionamiento y pruebas

La implementación es una simulación. Wokwi representa las entradas del ESP32 y sus salidas; LWN genera tráfico LoRaWAN cifrado hacia ChirpStack. Los valores de suelo, geometría de cobertura y modelo RF son parámetros de ensayo. Se necesita desplegar el stack para verificar el recorrido completo por MQTT y SQL.

Para el despliegue automático desde GitHub usa [la guía del VPS](VPS-WEB.md). Docker se ejecuta en el VPS. Tu PC conserva Wokwi, Packet Tracer y Power BI Desktop.

## Componentes incorporados

| Componente | Implementación |
| --- | --- |
| Parcelas | Centro, Norte, Sur y Este; cuatro sectores de 100 m² por parcela |
| Sensores v3 | 16 ADC independientes por parcela, cuatro por sector; 64 identificadores SQL |
| Wokwi | ESP32 + 16 perillas + DHT22 + modelo funcional de CD74HC4067/ADS1115 por I2C + cuatro salidas de válvula |
| Compatibilidad | Telemetría v2 anterior sigue aceptándose; conserva cuatro lecturas y se identifica como legado |
| LoRaWAN | LWN fijado al commit ba1730292c913a6aad7bda13b1e9cbd4136d88e6, OTAA 1.0.3, AU915 canales 0–7, Gateway Bridge Semtech UDP, ChirpStack v4 |
| MQTT | Uplinks en `application/+/device/+/event/up`; nodo MQTT real dentro del flujo Node-RED |
| SQL | PostgreSQL/TimescaleDB, dimensiones y cuatro tablas temporales; cola en disco y reintento asíncrono |
| Power BI | `powerbi/RiegoGuard.pbip`, tres páginas, doce visuales, consultas nativas PostgreSQL en modo Import |
| Packet Tracer | Se conserva como laboratorio alternativo de conectividad IP; sigue conectado al endpoint `/riegoguard/red` |

## Laboratorio de redes

La vista inicial **Redes** permite registrar observaciones Normal, Corte y Recuperación y exportarlas a CSV. Registra los ensayos por separado para poder comparar el antes y el después.

1. Comprueba IPv4 en Packet Tracer. Norte está en `10.40.10.0/24`, Sur en `10.40.20.0/24` y la pasarela en `10.40.30.0/24`. Verifica interfaces, rutas OSPF e ICMP. Corta Gi0/0 en R-TACNA para probar el desvío por R-SUR y Gi0/0 en R-NORTE para aislar la LAN de Norte. Compara los códigos y tiempos de ida y vuelta de HTTP virtual y POST de la pasarela.
2. Comprueba LoRaWAN y MQTT. Observa un uplink OTAA y usa la suscripción del panel para confirmar los eventos de aplicación. Detén solo Gateway Bridge. MQTT puede seguir conectado aunque los uplinks venzan. Restablece el gateway y compara FCnt. En una segunda prueba detén Mosquitto y observa el cambio de sesión.
3. Compara SF7 y SF12 con el cálculo de tiempo en aire. La tabla muestra el SF que llegó de ChirpStack y el ToA calculado para esa trama. RSSI y SNR son simulados. El cálculo manual de SF no cambia los valores de los nodos.

En **Analítica**, los gráficos del portal consultan el histórico de PostgreSQL por parcela y por periodo. Incluyen paquetes por origen, evolución de RSSI, SNR y latencia, entrega estimada por FCnt, distribución de SF y tiempo en aire. También muestran el volumen, las muestras en banda y la comparación de calibración. Para mostrar además el informe de Microsoft usa un enlace de Power BI Service en `RG_POWERBI_EMBED_URL`. La autoría y el archivo PBIP siguen disponibles. [Configurar Power BI en el VPS](VPS-WEB.md#enlace-opcional-de-power-bi-service)

## Suelos y control

Los perfiles que se muestran en Parcela 3D son parámetros de ensayo. Cada parcela usa una combinación propia.

| Parcela | S1 | S2 | S3 | S4 |
| --- | --- | --- | --- | --- |
| Centro | Arenoso | Franco-arenoso | Franco | Franco-arcilloso |
| Norte | Arenoso | Arenoso | Franco-arenoso | Franco |
| Sur | Franco-arcilloso | Franco | Franco-arcilloso | Franco-arenoso |
| Este | Franco | Franco | Franco-arenoso | Franco-arcilloso |

Los colores distinguen los perfiles incluso cuando la parcela está desconectada. El panel identifica ese caso como perfiles de diseño. La banda se toma de la calibración aplicada si hay una muestra vigente. El .pkt anterior y las tramas RG3 sin el bit de diseño mantienen la calibración original. SQL conserva el perfil usado por cada muestra o lo infiere del orden original para los registros previos.

Las curvas cuadráticas están en `app/agronomia.js`, junto con CC, PMP, secado y ganancia. Las cifras son de simulación. La lectura sin calibrar es un índice inverso ADC 0–100. La diferencia con la lectura calibrada compara un índice y una estimación VWC.

El controlador abre el sector válido con mayor déficit relativo y cierra al alcanzar su umbral superior. Una sola válvula puede estar abierta por parcela. En Centro se exige confirmación del ESP32 para contabilizar el riego. Permanecen las protecciones hidráulicas de 7 L/min, 1,2 bar, dos muestras distintas y rearme con valores recuperados; límite de 240 minutos virtuales para automatizado. Un corte de telemetría de Centro cierra y pausa el controlador; el firmware cierra al pasar 3,2 segundos sin consigna.

Una sonda nula o saturada (ADC 0/4095) se excluye del promedio. Con tres válidas el sector continúa con alerta; con dos o menos se invalida y cierra. La grilla usa centros (2,5;2,5), (7,5;2,5), (2,5;7,5), (7,5;7,5) m y radio gráfico 3,54 m. El 75 % indica tres de cuatro celdas instrumentadas. No demuestra que una sonda física mida un disco de suelo de ese radio; tampoco calcula la unión exacta de círculos tras una avería.

Centro y el laboratorio Packet Tracer conservan el reloj agrícola acelerado (1 s real ≈ 1 min virtual). El modelo remoto LoRaWAN usa minutos reales para mantener coherencia con su tráfico de 30/33/36 segundos. No se comparan directamente estos relojes. E4 usa una captura de Centro, sus cuatro suelos y la misma hidráulica para proyectar siete días virtuales por estrategia.

## Por qué Packet Tracer mostraba «Vencida»

Norte y Sur conservan la última lectura e históricos. Al pasar **8,5 segundos** sin una nueva muestra válida cambian a «Vencida». Una tarjeta con valores no prueba que exista una conexión actual. Reiniciar Node-RED tampoco convierte el histórico guardado en telemetría vigente.

La pasarela anterior dejaba ocupada una petición mientras esperaba `onDone`; si esa devolución no llegaba, no volvía a consultar esa estación. Ahora abandona la petición a los seis segundos y reintenta. También se muestran rechazos HTTP 409 por reloj desfasado, muestra antigua, repetición o secuencia fuera de orden. No se amplió el TTL para ocultar un corte.

Prueba el archivo `.pkt` actualizado desde disco, en Realtime, y arranca los programas de PARCELA-NORTE, PARCELA-SUR y PASARELA-NODERED. Permite el HTTP real en las preferencias de Packet Tracer si aún no está autorizado. Si usas el VPS, descarga la edición HTTPS desde Enlace ESP32. Para el archivo local puedes abrir el túnel opcional descrito en VPS.md.

1. En `/riegoguard/central`, comprueba que `packetTracer.online` sea `true`, HTTP virtual 200 y POST 200 en Norte y Sur.
2. Espera dos segundos y vuelve a consultar. Deben aumentar `packets` y `last.seq` y disminuir la edad tras cada recepción.
3. Corta solamente el enlace Norte en Cisco. Norte debe vencer tras 8,5 s; Sur debe continuar aumentando su contador.
4. Reconecta. Norte debe recuperarse con una muestra nueva, sin duplicar la anterior.
5. Si el POST es 409, revisa `diagnostic.error` y `packetTracer.errorNorte/errorSur`. Comprueba el reloj de Windows y reinicia los programas de las estaciones tras reanudar una simulación pausada.

La pasarela solo reenvía una respuesta real de las estaciones HTTP virtuales. Nunca completa tarjetas con datos inventados para aparentar que Cisco está conectado. Cuando LoRaWAN ya es fuente vigente de Norte o Sur, se rechazan temporalmente sus paquetes Packet Tracer para evitar mezclar dos fuentes en una misma métrica; para ensayar Cisco, detén esos nodos LWN y espera 90 s.

## Payload y métricas RF

RG3 usa una trama propia **de 46 bytes**, no un estándar agrícola de 18 bytes. Conservar 16 ADC de 12 bits requiere al menos 24 bytes solo para humedad; aquí se usan palabras de 16 bits, estado hidráulico, ambiente y tiempo de adquisición.

| Bytes | Campo |
| --- | --- |
| 0 | Versión 3 |
| 1 | Válvula 0–4 en los bits bajos. Bit 7 indica los perfiles propios de la parcela |
| 2–3 | Temperatura int16 /100 |
| 4–5 | Humedad de aire uint16 /100 |
| 6–7 | Caudal uint16 /100 |
| 8–9 | Presión uint16 /100 |
| 10–13 | Unix UTC en segundos |
| 14–45 | 16 ADC uint16 big endian; 65535 significa avería |

El codec está en `decoder-chirpstack.js` y se verifica contra `app/lorawan.js`. El DevEUI registrado identifica la parcela. Los RSSI/SNR se reciben por MQTT desde ChirpStack, pero proceden de un **modelo RF añadido a LWN**, no de antenas reales. El LWN original fijaba −60 dBm y 7 dB; la extensión usa pérdida logarítmica, ruido y descarte por sensibilidad. La colisión es una aproximación de captura: se descarta una llegada posterior en el mismo canal/SF durante el ToA de la primera; no es un modelo completo ni simétrico de interferencia.

El ToA se calcula para payload + cabeceras LoRaWAN. La entrega por FCnt estima pérdidas entre dos tramas aceptadas de una misma sesión; no ve pérdidas anteriores al primer paquete ni posteriores al último y no equivale a un PDR medido con un contador total de emisiones. El ejemplo AU915 deshabilita dwell de 400 ms para admitir 46 bytes también a SF12 en el laboratorio. AU915 es una selección de simulación, sin afirmar autorización reglamentaria para desplegar radios físicos.

## Persistencia y Power BI

Cada paquete aceptado crea un registro en `data/pendientes-sql` (en VPS `/data/data/pendientes-sql`, volumen persistente). Un fallo SQL deja el archivo pendiente. Al recuperar la conexión se insertan sus lecturas, hidráulica, RF y alertas en una transacción. Las claves de ingestión impiden duplicar filas tras un reintento. Las muestras rechazadas nunca se incorporan a las métricas.

Esta cola recupera paquetes que Node-RED ya aceptó durante una caída de SQL. No recupera tramas de radio que nunca llegaron al gateway. El control de Centro reside en Node-RED con cierre seguro del ESP32 por pérdida de consigna; las parcelas LoRaWAN usan control autónomo dentro del nodo simulado y Node-RED calibra y centraliza sus observaciones. La versión actual no envía consignas de válvula por downlink LoRaWAN. Las alertas de sondas y los eventos del controlador de Centro se guardan en SQL; sus timestamps son de recepción y el mensaje conserva el minuto virtual del controlador.

El volumen central es una estimación trapezoidal entre dos muestras consecutivas de la misma válvula, dentro de su TTL. No se integra a través de cortes ni se estima un volumen con la válvula cerrada. El total del modelo agrícola acelerado y el volumen temporal SQL tienen escalas distintas. Power BI muestra tiempo observado en banda ponderado por duración válida, dejando los cortes sin observación; no rellena esos huecos. `Litros por m² día observado` normaliza por parcelas y fechas con datos; no extrapola los días incompletos.

Abre `powerbi/RiegoGuard.pbip` con el túnel SQL activo en `localhost:5433`. Usa el usuario `riegoguard` y la contraseña del archivo privado `~/riegoguard/stack.env` del VPS. Actualiza el reporte para importar el histórico. Las tres páginas permiten filtrar e inspeccionar los datos; para DirectQuery se debe cambiar el modo de almacenamiento antes de cargar las tablas y verificar las limitaciones de sus medidas.

## Pruebas de aceptación

- `npm test` y `npm run build` en la carpeta del proyecto.
- Wokwi: mueve una perilla de cada sector, observa su ADC, promedio calibrado y banda propia; con perilla quieta comprueba aumento al regar y secado posterior. El ADC disminuye al aumentar la humedad.
- Lleva una perilla a 0: alerta y tres sondas válidas. Lleva una segunda del mismo sector a 0: válvula cerrada e inhibición de ese sector. Repite S1–S4.
- Revisa Este en la Central y selecciona las cuatro parcelas en 3D; sin telemetría vigente no se muestran aspersores activos.
- LoRaWAN: confirma OTAA y `/event/up`, registra RSSI/SNR/SF/FCnt y corta el gateway. Las parcelas deben vencer a 90 s. Restablece y observa nuevas secuencias.
- PostgreSQL: detén solo su contenedor, comprueba que aumente la cola, restáuralo y confirma su drenaje y ausencia de filas duplicadas.
- E4: captura Centro en vivo y verifica que la entrada registre los tipos de suelo y bandas usadas por ambas estrategias.

Fuentes técnicas: [ChirpStack Docker](https://www.chirpstack.io/docs/getting-started/docker.html), [MQTT](https://www.chirpstack.io/docs/chirpstack/integrations/mqtt.html), [LWN-Simulator](https://github.com/UniCT-ARSLab/LWN-Simulator), [Wokwi custom chips](https://docs.wokwi.com/guides/custom-chips-to-wasm), [Power BI PBIR](https://learn.microsoft.com/en-us/power-bi/developer/projects/projects-report).

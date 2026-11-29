#include <Arduino.h>
#include <HTTPClient.h>
#include <WiFi.h>
#include <Wire.h>
#include <DHTesp.h>
#include <cstdio>
#include <cmath>
#include <esp_system.h>

#if __has_include("riegoguard_vps.h")
#include "riegoguard_vps.h"
#include <WiFiClientSecure.h>
#include <time.h>
WiFiClientSecure secureClient;
#else
constexpr char endpoint[] = "http://host.wokwi.internal:1880/riegoguard/esp32";
#endif
constexpr char farm[] = "tacna-centro";
constexpr uint8_t valves[] = {16, 17, 18, 19};
constexpr uint8_t muxPins[] = {12, 13, 14, 27};
constexpr uint8_t flowPin = 34;
constexpr uint8_t pressurePin = 35;
constexpr uint8_t airPin = 21;
constexpr uint8_t layoutPin = 22;
constexpr uint8_t linkPin = 23;
constexpr uint32_t sampleIntervalMs = 700;
constexpr uint32_t commandTimeoutMs = 3200;

uint32_t lastSample = 0;
uint32_t lastCommand = 0;
uint32_t sequence = 0;
uint32_t sessionId = 0;
uint32_t clockBase = 0;
unsigned long long epochBase = 0;
unsigned long long bootEpoch = 0;
uint32_t lastAir = 0;
float temperature = NAN;
float humidity = NAN;
DHTesp dht;
bool linked = false;
// Parámetros de ensayo ADC: desvío estándar, deriva por °C y sesgo independiente por sonda.
constexpr float noiseAdc = 3.0f;
constexpr float thermalDriftAdc = 1.5f;
constexpr float sensorOffsetAdc[16] = {0};

int readSoil(uint8_t channel) {
  for (uint8_t bit = 0; bit < 4; bit++) digitalWrite(muxPins[bit], (channel >> bit) & 1);
  delayMicroseconds(50);
  Wire.beginTransmission(0x48);
  Wire.write(1); Wire.write(0xC3); Wire.write(0xE3);
  if (Wire.endTransmission() != 0) return -1;
  delay(2);
  Wire.beginTransmission(0x48); Wire.write(0);
  if (Wire.endTransmission() != 0 || Wire.requestFrom(0x48, 2) != 2) return -1;
  const int16_t value = (Wire.read() << 8) | Wire.read();
  const int raw = constrain(lroundf(value * (4.096f / 32768.0f) * (4095.0f / 3.3f)), 0, 4095);
  if (raw <= 0 || raw >= 4095) return raw;
  const float u = (esp_random() + 1.0) / 4294967297.0;
  const float v = (esp_random() + 1.0) / 4294967297.0;
  const float noise = sqrtf(-2 * logf(u)) * cosf(2 * PI * v) * noiseAdc;
  const float drift = ((std::isfinite(temperature) ? temperature : 25) - 25) * thermalDriftAdc;
  return constrain(lroundf(raw + noise + drift + sensorOffsetAdc[channel]), 1, 4094);
}

void setValve(int valve) {
  for (uint8_t i = 0; i < 4; i++) digitalWrite(valves[i], LOW);
  if (valve >= 1 && valve <= 4) digitalWrite(valves[valve - 1], HIGH);
}

int confirmedValve() {
  for (uint8_t i = 0; i < 4; i++) {
    if (digitalRead(valves[i]) == HIGH) return i + 1;
  }
  return 0;
}

void disconnectOutputs() {
  setValve(0);
  digitalWrite(linkPin, LOW);
  if (linked) Serial.println("Sin consigna reciente: válvulas cerradas");
  linked = false;
}

void exchange() {
  const float flow = analogRead(flowPin) * (12.0f / 4095.0f);
  const float pressure = analogRead(pressurePin) * (1.8f / 4095.0f);
  const bool layoutPresent = digitalRead(layoutPin) == LOW;
  uint8_t validSensors[4] = {0};
  int readings[16];
  for (auto &reading : readings) reading = -1;
  char raw[180] = "";
  size_t used = 0;
  if (layoutPresent) {
    for (uint8_t i = 0; i < 16; i++) {
      const int adc = readSoil(i);
      readings[i] = adc;
      if (adc > 0 && adc < 4095) validSensors[i / 4]++;
      if (adc < 0) used += snprintf(raw + used, sizeof(raw) - used, "%snull", i ? "," : "");
      else used += snprintf(raw + used, sizeof(raw) - used, "%s%d", i ? "," : "", adc);
    }
  } else if (sequence % 10 == 0) {
    Serial.println("Circuito de suelo ausente. Reinicia Wokwi con el diagram.json actualizado.");
  }
  if (!layoutPresent) snprintf(raw, sizeof(raw), "null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null");
  const uint32_t now = millis();
  const unsigned long long sampled = epochBase ? epochBase + uint32_t(now - clockBase) : 0;
  char temp[16] = "null";
  char rh[16] = "null";
  if (layoutPresent && std::isfinite(temperature)) snprintf(temp, sizeof(temp), "%.1f", temperature);
  if (layoutPresent && std::isfinite(humidity)) snprintf(rh, sizeof(rh), "%.1f", humidity);
  char payload[750];
  snprintf(payload, sizeof(payload),
           "{\"v\":3,\"farm\":\"%s\",\"boot\":\"esp-%08lx-%llu\",\"seq\":%lu,\"sampledAt\":%llu,\"valve\":%d,"
           "\"flow\":%.2f,\"pressure\":%.2f,\"raw\":[%s],\"air\":{\"temperature\":%s,\"humidity\":%s}}",
           farm, static_cast<unsigned long>(sessionId), bootEpoch, static_cast<unsigned long>(++sequence), sampled,
           confirmedValve(), flow, pressure, raw, temp, rh);

  HTTPClient request;
#ifdef RIEGOGUARD_VPS
  if (time(nullptr) < 1700000000) return;
  if (!request.begin(secureClient, endpoint)) return;
  request.setReuse(true);
  request.addHeader("X-RiegoGuard-Key", accessKey);
#else
  WiFiClient client;
  if (!request.begin(client, endpoint)) return;
#endif
  request.setConnectTimeout(600);
  request.setTimeout(650);
  request.addHeader("Content-Type", "application/json");
  const int code = request.POST(String(payload));
  int valve = 0;
  unsigned long frame = 0;
  unsigned long long epoch = 0;
  char extra = 0;
  if (code == HTTP_CODE_OK) {
    const String response = request.getString();
    if (sscanf(response.c_str(), "RG2 %d %lu %llu %c", &valve, &frame, &epoch, &extra) == 3 && valve >= 0 && valve <= 4) {
      setValve(valve);
      digitalWrite(linkPin, HIGH);
      lastCommand = millis();
      if (!bootEpoch) bootEpoch = epoch;
      epochBase = epoch;
      clockBase = lastCommand;
      linked = true;
      Serial.printf("HTTP 200 | secuencia %lu | trama %lu | válvula GPIO S%d | caudal %.2f L/min | presión %.2f bar | aire %s C, %s %%\n",
                    static_cast<unsigned long>(sequence), frame, confirmedValve(), flow, pressure, temp, rh);
      for (uint8_t sector = 0; sector < 4; sector++) {
        Serial.printf("S%d | ADC H1-H4: ", sector + 1);
        for (uint8_t j = 0; j < 4; j++) Serial.printf("%d%s", readings[sector * 4 + j], j == 3 ? "" : ", ");
        Serial.printf(" | sondas válidas %d/4 | %s\n", validSensors[sector],
                      validSensors[sector] == 4 ? "operativo" : validSensors[sector] == 3 ? "mantenimiento" : "sector inhibido");
      }
    }
  } else {
    Serial.printf("Sin respuesta de Node-RED (HTTP %d)\n", code);
    if (code == HTTP_CODE_CONFLICT) {
      epochBase = 0;
      disconnectOutputs();
    }
  }
  request.end();
}

void setup() {
  Serial.begin(115200);
  for (const auto pin : valves) pinMode(pin, OUTPUT);
  pinMode(layoutPin, INPUT_PULLUP);
  pinMode(linkPin, OUTPUT);
  disconnectOutputs();
  analogReadResolution(12);
  Wire.begin(25, 26);
  Wire.setTimeOut(20);
  for (const auto pin : muxPins) pinMode(pin, OUTPUT);
  sessionId = esp_random();
  dht.setup(airPin, DHTesp::DHT22);
  WiFi.mode(WIFI_STA);
#ifdef RIEGOGUARD_VPS
  secureClient.setCACert(rootCertificate);
  secureClient.setHandshakeTimeout(2);
  configTime(0, 0, "time.cloudflare.com", "pool.ntp.org");
#endif
  WiFi.setAutoReconnect(true);
  WiFi.begin("Wokwi-GUEST", "", 6);
  Serial.println("RiegoGuard ESP32 · Conectando a Wokwi-GUEST");
  Serial.println("16 sondas ADC -> CD74HC4067 funcional -> ADS1115 I2C 0x48 -> ESP32 -> HTTP(S) -> Node-RED");
  Serial.println("S1 arenoso | S2 franco-arenoso | S3 franco | S4 franco-arcilloso. ADC mayor = más seco. Extremos 0/4095 = avería.");
}

void loop() {
  const uint32_t now = millis();
  if (digitalRead(layoutPin) == LOW && now - lastAir >= 2500) {
    lastAir = now;
    const auto air = dht.getTempAndHumidity();
    temperature = air.temperature;
    humidity = air.humidity;
  }
  if (WiFi.status() != WL_CONNECTED) {
    if (linked) disconnectOutputs();
    delay(25);
    return;
  }
  if (linked && now - lastCommand >= commandTimeoutMs) disconnectOutputs();
  if (now - lastSample >= sampleIntervalMs) {
    lastSample = now;
    exchange();
  }
  delay(10);
}

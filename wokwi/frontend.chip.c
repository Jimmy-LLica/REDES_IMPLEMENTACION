// Modelo funcional conjunto CD74HC4067 + ADS1115 (entrada A0, PGA ±4.096 V).
// Las temporizaciones, impedancias y errores eléctricos del ADC no están modelados.
#include "wokwi-api.h"
#include <stdlib.h>
#include <stdio.h>
#include <math.h>

typedef struct {
  pin_t inputs[16], select[4];
  uint8_t pointer, written, read_index;
  uint16_t config, value;
} chip_state_t;

static bool connected(void *data, uint32_t address, bool read) {
  chip_state_t *s = data;
  s->written = 0; s->read_index = 0;
  if (read && s->pointer == 0) {
    int selected = 0;
    for (int i = 0; i < 4; i++) selected |= pin_read(s->select[i]) << i;
    float voltage = pin_adc_read(s->inputs[selected]);
    s->value = (uint16_t)roundf(fmaxf(0, fminf(32767, voltage * 32768 / 4.096f)));
  }
  return true;
}
static bool write_byte(void *data, uint8_t value) {
  chip_state_t *s = data;
  if (s->written == 0) s->pointer = value;
  else if (s->pointer == 1 && s->written == 1) s->config = (uint16_t)value << 8;
  else if (s->pointer == 1 && s->written == 2) s->config |= value;
  s->written++;
  return true;
}
static uint8_t read_byte(void *data) {
  chip_state_t *s = data;
  uint16_t value = s->pointer == 0 ? s->value : (s->config | 0x8000);
  return s->read_index++ % 2 == 0 ? value >> 8 : value & 255;
}
void chip_init(void) {
  chip_state_t *s = calloc(1, sizeof(chip_state_t));
  for (int i = 0; i < 16; i++) { char name[8]; snprintf(name, sizeof(name), "C%d", i); s->inputs[i] = pin_init(name, ANALOG); }
  for (int i = 0; i < 4; i++) { char name[8]; snprintf(name, sizeof(name), "S%d", i); s->select[i] = pin_init(name, INPUT); }
  const i2c_config_t config = { .address = 0x48, .sda = pin_init("SDA", INPUT_PULLUP), .scl = pin_init("SCL", INPUT_PULLUP),
    .connect = connected, .read = read_byte, .write = write_byte, .user_data = s };
  i2c_init(&config);
}

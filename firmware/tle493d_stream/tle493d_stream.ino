/*
 * tle493d_stream — streams TLE493D-A2B6 readings over USB serial.
 *
 * Board : XMC1100 XMC2Go (Infineon Magnetic Sensor 2GO kit)
 * Core  : XMC-for-Arduino   (Boards Manager URL:
 *         https://github.com/Infineon/XMC-for-Arduino/releases/latest/download/package_xmc_index.json)
 * Lib   : "XENSIV 3D Magnetic Sensor TLx493D" (Arduino Library Manager)
 *
 * Wire format: see ../../docs/protocol.md
 *   data   : t_ms,bx,by,bz,temp\n      (mT, mT, mT, °C)
 *   meta   : # text\n
 *   error  : ! text\n
 * Commands (newline terminated): RATE <hz> | RANGE FULL|SHORT | START | STOP | INFO
 */
#include "TLx493D_inc.hpp"

using namespace ifx::tlx493d;

static const char *FW_VERSION = "0.1.0";
static const uint32_t BAUD = 115200;

// On the XMC1100 2GO kit the sensor is powered from pin 15 (LED2).
const uint8_t POWER_PIN = 15;
TLx493D_A2B6 dut(Wire, TLx493D_IIC_ADDR_A0_e);

static uint16_t rateHz = 100;          // 1..500
static uint32_t periodUs = 1000000UL / 100;
static uint32_t nextUs = 0;
static bool streaming = true;
static bool fullRange = true;

static char cmdBuf[32];
static uint8_t cmdLen = 0;

static void printInfo() {
  Serial.print(F("# TLE493D-A2B6 stream fw="));
  Serial.print(FW_VERSION);
  Serial.print(F(" proto=1 fields=t_ms,bx,by,bz,temp units=ms,mT,mT,mT,C rate="));
  Serial.print(rateHz);
  Serial.print(F(" range="));
  Serial.println(fullRange ? F("FULL") : F("SHORT"));
}

static void setRate(long hz) {
  if (hz < 1 || hz > 500) {
    Serial.println(F("! RATE must be 1..500"));
    return;
  }
  rateHz = (uint16_t)hz;
  periodUs = 1000000UL / rateHz;
  nextUs = micros();
  Serial.print(F("# rate="));
  Serial.println(rateHz);
}

static void setRange(bool full) {
  if (!dut.setSensitivity(full ? TLx493D_FULL_RANGE_e : TLx493D_SHORT_RANGE_e)) {
    Serial.println(F("! setSensitivity failed"));
    return;
  }
  fullRange = full;
  Serial.print(F("# range="));
  Serial.println(full ? F("FULL") : F("SHORT"));
}

static void handleCommand(char *cmd) {
  // upper-case in place
  for (char *p = cmd; *p; ++p) if (*p >= 'a' && *p <= 'z') *p -= 32;

  if (strncmp(cmd, "RATE ", 5) == 0)          setRate(atol(cmd + 5));
  else if (strcmp(cmd, "RANGE FULL") == 0)    setRange(true);
  else if (strcmp(cmd, "RANGE SHORT") == 0)   setRange(false);
  else if (strcmp(cmd, "START") == 0)       { streaming = true;  nextUs = micros(); Serial.println(F("# started")); }
  else if (strcmp(cmd, "STOP") == 0)        { streaming = false; Serial.println(F("# stopped")); }
  else if (strcmp(cmd, "INFO") == 0)          printInfo();
  else if (cmd[0] != '\0') { Serial.print(F("! unknown command: ")); Serial.println(cmd); }
}

static void pollSerial() {
  while (Serial.available()) {
    char c = (char)Serial.read();
    if (c == '\n' || c == '\r') {
      cmdBuf[cmdLen] = '\0';
      handleCommand(cmdBuf);
      cmdLen = 0;
    } else if (cmdLen < sizeof(cmdBuf) - 1) {
      cmdBuf[cmdLen++] = c;
    }
  }
}

void setup() {
  Serial.begin(BAUD);
  delay(500);

  dut.setPowerPin(POWER_PIN, OUTPUT, INPUT, HIGH, LOW, 0, 250000);
  if (!dut.begin()) {
    Serial.println(F("! sensor begin() failed"));
  }
  setRange(true);
  printInfo();
  nextUs = micros();
}

void loop() {
  pollSerial();
  if (!streaming) return;

  uint32_t now = micros();
  if ((int32_t)(now - nextUs) < 0) return;
  nextUs += periodUs;
  // If we fell far behind (e.g. rate too high for I2C + serial), resync instead of bursting.
  if ((int32_t)(now - nextUs) > (int32_t)periodUs) nextUs = now + periodUs;

  double x, y, z, t;
  if (!dut.getMagneticFieldAndTemperature(&x, &y, &z, &t)) {
    Serial.println(F("! read failed"));
    return;
  }

  Serial.print(millis());
  Serial.print(',');
  Serial.print(x, 2);
  Serial.print(',');
  Serial.print(y, 2);
  Serial.print(',');
  Serial.print(z, 2);
  Serial.print(',');
  Serial.println(t, 1);
}

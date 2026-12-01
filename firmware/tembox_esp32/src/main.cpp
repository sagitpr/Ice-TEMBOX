#include <Arduino.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <WiFiManager.h>
#include <OneWire.h>
#include <DallasTemperature.h>
#include <LiquidCrystal.h>
#include <SPI.h>
#include <SD.h>
#include <ThreeWire.h>
#include <RtcDS1302.h>
#include <ArduinoJson.h>
#include <Preferences.h>
#include <mbedtls/md.h>

// ============================================================================
// KONFIGURASI OPSIONAL WI-FI & KEAMANAN
// ============================================================================
// Isi jika ingin langsung terhubung ke Wi-Fi utama tanpa lewat portal HP.
// Kosongkan ("") untuk langsung menggunakan WiFiManager (AP: TEMBOX-SETUP).
const char* DEFAULT_WIFI_SSID = "";
const char* DEFAULT_WIFI_PASS = "";

// Endpoint telemetri TEMBOX
const char* TELEMETRY_URL = "https://www.ice-tembox.web.id/api/telemetry";

// Opsional: Salin HMAC Secret dari dashboard web saat pairing jika diaktifkan
const char* HMAC_SECRET = "55fbd6d8b9a08cc38b3583d1cf5786735dc32041382537bd120d63f196dd4054";

// ============================================================================
// KONFIGURASI PIN HARDWARE (BEBAS BENTROK)
// ============================================================================
// 1. Sensor Suhu DS18B20 (1-Wire)
constexpr uint8_t PIN_DS18B20 = 4;

// 2. LCD 16x2 (4-Bit Parallel via LiquidCrystal.h)
constexpr uint8_t PIN_LCD_RS = 27;
constexpr uint8_t PIN_LCD_E  = 26;
constexpr uint8_t PIN_LCD_D4 = 25;
constexpr uint8_t PIN_LCD_D5 = 33;
constexpr uint8_t PIN_LCD_D6 = 32;
constexpr uint8_t PIN_LCD_D7 = 14;

// 3. Modul MicroSD (VSPI)
constexpr uint8_t PIN_SD_CS   = 5;
constexpr uint8_t PIN_SD_SCK  = 18;
constexpr uint8_t PIN_SD_MISO = 19;
constexpr uint8_t PIN_SD_MOSI = 23;

// 4. Modul RTC DS1302 (3-Wire)
constexpr uint8_t PIN_RTC_CLK = 16;
constexpr uint8_t PIN_RTC_DAT = 17;
constexpr uint8_t PIN_RTC_RST = 15;

// 5. LED RGB Status (PWM)
constexpr uint8_t PIN_LED_R = 22;
constexpr uint8_t PIN_LED_G = 13;
constexpr uint8_t PIN_LED_B = 21;
constexpr bool COMMON_ANODE = false;

// 6. Buzzer Alarm Fisik
constexpr uint8_t PIN_BUZZER = 2;

// 7. Tombol Reset Wi-Fi Fisik (BOOT bawaan ESP32)
constexpr uint8_t PIN_BOOT_BTN = 0;

// ============================================================================
// KONSTANTA OPERASIONAL & AMBANG BATAS SUHU
// ============================================================================
float warnThreshold = 2.0f;
float critThreshold = 4.0f;
constexpr unsigned long LCD_SWITCH_INTERVAL_MS     = 4000;
constexpr unsigned long TELEMETRY_INTERVAL_MS      = 10000;
constexpr unsigned long SENSOR_READ_INTERVAL_MS    = 2000;
constexpr unsigned long BOOT_HOLD_RESET_MS         = 5000;
constexpr unsigned long WIFI_CONNECT_TIMEOUT_MS    = 8000;
constexpr char LOG_FILE_PATH[]   = "/tembox_log.csv";
constexpr char QUEUE_FILE_PATH[] = "/tembox_queue.csv";

// ============================================================================
// OBJEK HARDWARE & GLOBAL STATE
// ============================================================================
OneWire oneWire(PIN_DS18B20);
DallasTemperature sensors(&oneWire);
LiquidCrystal lcd(PIN_LCD_RS, PIN_LCD_E, PIN_LCD_D4, PIN_LCD_D5, PIN_LCD_D6, PIN_LCD_D7);
ThreeWire myWire(PIN_RTC_DAT, PIN_RTC_CLK, PIN_RTC_RST);
RtcDS1302<ThreeWire> rtc(myWire);
WiFiManager wm;
Preferences prefs;

String deviceId = "";
String pairingPin = "";
String savedHmacSecret = "";
bool isPaired = false;
bool sdAvailable = false;
bool isWifiSetupMode = false;
bool buzzerEnabled = true;
bool buzzerMuted = false;
bool wasCriticalCondition = false;

float currentTemp = -127.0f;
bool sensorValid = false;
String insulationStatus = "ERROR";

unsigned long lastSensorReadMs = 0;
unsigned long lastLcdSwitchMs  = 0;
unsigned long lastTelemetryMs  = 0;
unsigned long lastLedBlinkMs   = 0;
unsigned long lastBuzzerToggleMs = 0;
unsigned long lastPinRotateMs  = 0;
unsigned long lastWifiReconnectMs = 0;
unsigned long lastSdRetryMs    = 0;
const unsigned long PIN_ROTATE_INTERVAL_MS = 300000; // 5 menit (300.000 ms)
constexpr unsigned long RECONNECT_RETRY_INTERVAL_MS = 30000; // 30 detik
unsigned long bootPressStartMs = 0;
bool bootPressActive = false;
uint8_t lcdPage = 0;
bool ledBlinkState = false;
bool buzzerBeepState = false;

// ============================================================================
// FUNGSI UTILITAS LED RGB (PWM)
// ============================================================================
void setRgbColor(uint8_t r, uint8_t g, uint8_t b) {
  uint8_t outR = COMMON_ANODE ? (255 - r) : r;
  uint8_t outG = COMMON_ANODE ? (255 - g) : g;
  uint8_t outB = COMMON_ANODE ? (255 - b) : b;
  analogWrite(PIN_LED_R, outR);
  analogWrite(PIN_LED_G, outG);
  analogWrite(PIN_LED_B, outB);
}

void updateRgbIndicator(unsigned long now) {
  if (isWifiSetupMode) {
    // Biru berkedip saat setup Wi-Fi / pairing
    if (now - lastLedBlinkMs >= 400) {
      lastLedBlinkMs = now;
      ledBlinkState = !ledBlinkState;
      setRgbColor(0, 0, ledBlinkState ? 255 : 0);
    }
    return;
  }

  if (!sensorValid || currentTemp > critThreshold) {
    // Merah berkedip cepat saat suhu bahaya (> critThreshold) atau sensor error
    if (now - lastLedBlinkMs >= 180) {
      lastLedBlinkMs = now;
      ledBlinkState = !ledBlinkState;
      setRgbColor(ledBlinkState ? 255 : 0, 0, 0);
    }
    return;
  }

  if (currentTemp > warnThreshold) {
    // Kuning solid saat waspada (warnThreshold .. critThreshold)
    setRgbColor(255, 180, 0);
    return;
  }

  // Hijau solid saat suhu aman (<= warnThreshold)
  setRgbColor(0, 220, 40);
}

// ============================================================================
// FUNGSI KONTROL BUZZER FISIK & REMOTE MUTE
// ============================================================================
void updateBuzzerIndicator(unsigned long now) {
  bool isDangerCondition = (!sensorValid || currentTemp > critThreshold);

  // Jika suhu sempat kembali aman lalu naik bahaya lagi, reset mute agar alarm berbunyi
  if (!isDangerCondition && wasCriticalCondition) {
    buzzerMuted = false;
  }
  wasCriticalCondition = isDangerCondition;

  if (buzzerEnabled && !buzzerMuted && isDangerCondition && !isWifiSetupMode) {
    if (now - lastBuzzerToggleMs >= 300) {
      lastBuzzerToggleMs = now;
      buzzerBeepState = !buzzerBeepState;
      digitalWrite(PIN_BUZZER, buzzerBeepState ? HIGH : LOW);
    }
  } else {
    if (buzzerBeepState) {
      buzzerBeepState = false;
    }
    digitalWrite(PIN_BUZZER, LOW);
  }
}

// ============================================================================
// GENERASI DEVICE ID & PIN DINAMIS (ROTASI 5 MENIT JIKA BELUM TERKONEKSI)
// ============================================================================
void generateRandomPairingPin() {
  uint32_t randomPin = 100000UL + (esp_random() % 900000UL);
  char pinBuf[8];
  snprintf(pinBuf, sizeof(pinBuf), "%06lu", static_cast<unsigned long>(randomPin));
  pairingPin = String(pinBuf);
  lastPinRotateMs = millis();
  Serial.println("[TEMBOX] PIN diperbarui: " + pairingPin);
}

void rotatePairingPinIfNeeded() {
  if (isPaired) return;
  if (millis() - lastPinRotateMs >= PIN_ROTATE_INTERVAL_MS) {
    generateRandomPairingPin();
  }
}

void setDevicePaired(bool paired) {
  if (isPaired == paired) return;
  isPaired = paired;
  prefs.begin("tembox", false);
  prefs.putBool("is_paired", paired);
  prefs.end();
  Serial.printf("[TEMBOX] Status pairing disimpan: %s\n", paired ? "TERKONEKSI" : "BELUM PAIRING");
}

void initDeviceIdentity() {
  uint64_t chipMac = ESP.getEfuseMac();
  uint32_t macLow = static_cast<uint32_t>(chipMac & 0xFFFFFF);
  char idBuf[16];
  snprintf(idBuf, sizeof(idBuf), "TBX-%06lX", static_cast<unsigned long>(macLow));
  deviceId = String(idBuf);

  prefs.begin("tembox", true);
  isPaired = prefs.getBool("is_paired", false);
  savedHmacSecret = prefs.getString("hmac_secret", "");
  prefs.end();

  if (savedHmacSecret.length() > 0) {
    isPaired = true;
  }

  if (!isPaired) {
    generateRandomPairingPin();
  } else {
    pairingPin = "PAIRED";
  }

  Serial.printf("[TEMBOX] Device ID: %s | Status: %s | PIN: %s\n",
                deviceId.c_str(),
                isPaired ? "TERKONEKSI" : "MENUNGGU PAIRING",
                pairingPin.c_str());
}

// ============================================================================
// RTC DS1302 HELPERS
// ============================================================================
void initRtc() {
  rtc.Begin();
  if (!rtc.GetIsRunning()) {
    rtc.SetIsRunning(true);
  }
  if (rtc.GetIsWriteProtected()) {
    rtc.SetIsWriteProtected(false);
  }
  if (!rtc.IsDateTimeValid()) {
    RtcDateTime compiled(__DATE__, __TIME__);
    rtc.SetDateTime(compiled);
  }
}

String getIsoTimestamp() {
  RtcDateTime dt = rtc.GetDateTime();
  char buf[32];
  snprintf(
    buf,
    sizeof(buf),
    "%04u-%02u-%02uT%02u:%02u:%02u+07:00",
    dt.Year(),
    dt.Month(),
    dt.Day(),
    dt.Hour(),
    dt.Minute(),
    dt.Second()
  );
  return String(buf);
}

// ============================================================================
// MICROSD LOGGING & OFFLINE QUEUE
// ============================================================================
void initMicroSd() {
  pinMode(PIN_SD_CS, OUTPUT);
  digitalWrite(PIN_SD_CS, HIGH);
  delay(50);

  SPI.begin(PIN_SD_SCK, PIN_SD_MISO, PIN_SD_MOSI, PIN_SD_CS);

  bool mounted = SD.begin(PIN_SD_CS, SPI, 4000000); // 4 MHz untuk stabilitas breadboard
  if (!mounted) {
    Serial.println("[SD] Mount 4 MHz gagal, mencoba fallback 1 MHz...");
    SD.end();
    delay(50);
    mounted = SD.begin(PIN_SD_CS, SPI, 1000000);
  }

  if (!mounted) {
    sdAvailable = false;
    Serial.println("[SD] Gagal mount MicroSD (cek kabel SPI CS=5, SCK=18, MISO=19, MOSI=23, VCC=5V, format FAT32).");
    return;
  }

  uint8_t cardType = SD.cardType();
  if (cardType == CARD_NONE) {
    sdAvailable = false;
    SD.end();
    Serial.println("[SD] Slot MicroSD kosong (CARD_NONE) — kartu belum terpasang.");
    return;
  }

  const char* cardTypeStr =
    cardType == CARD_MMC  ? "MMC" :
    cardType == CARD_SD   ? "SDSC" :
    cardType == CARD_SDHC ? "SDHC" : "UNKNOWN";
  uint64_t cardSizeMb = SD.cardSize() / (1024ULL * 1024ULL);

  sdAvailable = true;
  if (!SD.exists(LOG_FILE_PATH)) {
    File f = SD.open(LOG_FILE_PATH, FILE_WRITE);
    if (f) {
      f.println("timestamp,device_id,temperature_c,status,wifi_online");
      f.close();
    }
  }
  Serial.printf("[SD] MicroSD siap (%s, %llu MB).\n", cardTypeStr, static_cast<unsigned long long>(cardSizeMb));
}

void appendCsvLog(const String& timestamp, float tempC, const String& statusStr, bool isOnline) {
  if (!sdAvailable) return;

  File f = SD.open(LOG_FILE_PATH, FILE_APPEND);
  if (f) {
    f.printf("%s,%s,%.2f,%s,%s\n", timestamp.c_str(), deviceId.c_str(), tempC, statusStr.c_str(), isOnline ? "1" : "0");
    f.close();
  }
}

void enqueueOfflineLog(const String& timestamp, float tempC, const String& statusStr) {
  if (!sdAvailable) return;

  File q = SD.open(QUEUE_FILE_PATH, FILE_APPEND);
  if (q) {
    q.printf("%s,%.2f,%s\n", timestamp.c_str(), tempC, statusStr.c_str());
    q.close();
  }
}

// ============================================================================
// HMAC-SHA256 & HTTPS TELEMETRY UPLOAD
// ============================================================================
String computeHmacHex(const String& secret, const String& message) {
  uint8_t hmacResult[32];
  mbedtls_md_context_t ctx;
  mbedtls_md_init(&ctx);
  mbedtls_md_setup(&ctx, mbedtls_md_info_from_type(MBEDTLS_MD_SHA256), 1);
  mbedtls_md_hmac_starts(&ctx, reinterpret_cast<const unsigned char*>(secret.c_str()), secret.length());
  mbedtls_md_hmac_update(&ctx, reinterpret_cast<const unsigned char*>(message.c_str()), message.length());
  mbedtls_md_hmac_finish(&ctx, hmacResult);
  mbedtls_md_free(&ctx);

  char hexOut[65];
  for (int i = 0; i < 32; i++) {
    snprintf(&hexOut[i * 2], 3, "%02x", hmacResult[i]);
  }
  hexOut[64] = '\0';
  return String(hexOut);
}

bool sendTelemetryPayload(float tempC, const String& timestamp, const String& statusStr, bool isOfflineSync) {
  if (WiFi.status() != WL_CONNECTED) return false;

  JsonDocument doc;
  doc["device_id"] = deviceId;
  doc["device_code"] = deviceId;
  doc["pairing_pin"] = pairingPin;
  doc["temperature"] = serialized(String(tempC, 2));
  doc["temperature_c"] = serialized(String(tempC, 2));
  doc["timestamp"] = timestamp;
  doc["device_timestamp"] = timestamp;
  doc["status"] = statusStr;
  doc["sd_status"] = sdAvailable ? "OK" : "NO_SD";
  doc["signal_rssi"] = WiFi.RSSI();
  doc["is_offline_sync"] = isOfflineSync;

  String jsonPayload;
  serializeJson(doc, jsonPayload);

  WiFiClientSecure client;
  client.setInsecure();
  client.setTimeout(5000);

  HTTPClient http;
  http.setFollowRedirects(HTTPC_STRICT_FOLLOW_REDIRECTS);
  if (!http.begin(client, TELEMETRY_URL)) {
    return false;
  }

  http.setTimeout(5000);
  http.addHeader("Content-Type", "application/json");
  http.addHeader("x-tembox-timestamp", timestamp);

  String activeSecret = (strlen(HMAC_SECRET) > 0) ? String(HMAC_SECRET) : savedHmacSecret;
  if (activeSecret.length() > 0) {
    String sig = computeHmacHex(activeSecret, jsonPayload);
    http.addHeader("x-tembox-signature", sig);
  }

  int httpCode = http.POST(jsonPayload);
  String resp = http.getString();
  http.end();

  Serial.printf("[HTTP] POST %s -> %d (%s) | %s\n",
                TELEMETRY_URL, httpCode, http.errorToString(httpCode).c_str(), resp.c_str());
  if (httpCode >= 200 && httpCode < 300) {
    JsonDocument respDoc;
    if (deserializeJson(respDoc, resp) == DeserializationError::Ok) {
      if (respDoc["hmac_secret"].is<const char*>()) {
        String newSecret = String(respDoc["hmac_secret"].as<const char*>());
        newSecret.trim();
        if (newSecret.length() > 0 && newSecret != savedHmacSecret) {
          savedHmacSecret = newSecret;
          prefs.begin("tembox", false);
          prefs.putString("hmac_secret", savedHmacSecret);
          prefs.end();
          Serial.println("[TEMBOX] HMAC Secret berhasil disimpan ke NVS.");
        }
      }
      if (respDoc["is_paired"].is<bool>() && respDoc["is_paired"].as<bool>()) {
        setDevicePaired(true);
      }
      if (respDoc["buzzer_enabled"].is<bool>()) {
        buzzerEnabled = respDoc["buzzer_enabled"].as<bool>();
      }
      if (respDoc["buzzer_muted"].is<bool>()) {
        buzzerMuted = respDoc["buzzer_muted"].as<bool>();
      } else if (respDoc["mute_buzzer"].is<bool>()) {
        buzzerMuted = respDoc["mute_buzzer"].as<bool>();
      }
      if (respDoc["warn_threshold"].is<float>() || respDoc["warn_threshold"].is<int>()) {
        warnThreshold = respDoc["warn_threshold"].as<float>();
      }
      if (respDoc["crit_threshold"].is<float>() || respDoc["crit_threshold"].is<int>()) {
        critThreshold = respDoc["crit_threshold"].as<float>();
      }
    }
    return true;
  }
  return false;
}

void syncOfflineQueue() {
  if (!sdAvailable || WiFi.status() != WL_CONNECTED || !SD.exists(QUEUE_FILE_PATH)) return;

  File q = SD.open(QUEUE_FILE_PATH, FILE_READ);
  if (!q) return;

  const char* tempQueuePath = "/tembox_queue_tmp.csv";
  if (SD.exists(tempQueuePath)) SD.remove(tempQueuePath);
  File tmp = SD.open(tempQueuePath, FILE_WRITE);

  int syncedCount = 0;
  bool keepRemaining = false;

  while (q.available()) {
    String line = q.readStringUntil('\n');
    line.trim();
    if (line.length() == 0) continue;

    if (!keepRemaining) {
      int c1 = line.indexOf(',');
      int c2 = line.indexOf(',', c1 + 1);
      if (c1 > 0 && c2 > c1) {
        String ts = line.substring(0, c1);
        float t = line.substring(c1 + 1, c2).toFloat();
        String st = line.substring(c2 + 1);

        if (sendTelemetryPayload(t, ts, st, true)) {
          syncedCount++;
          continue;
        } else {
          keepRemaining = true;
        }
      }
    }

    if (keepRemaining && tmp) {
      tmp.println(line);
    }
  }

  q.close();
  if (tmp) tmp.close();

  SD.remove(QUEUE_FILE_PATH);
  if (keepRemaining && SD.exists(tempQueuePath)) {
    SD.rename(tempQueuePath, QUEUE_FILE_PATH);
  } else if (SD.exists(tempQueuePath)) {
    SD.remove(tempQueuePath);
  }

  if (syncedCount > 0) {
    Serial.printf("[SYNC] %d log offline berhasil disinkronkan.\n", syncedCount);
  }
}

// ============================================================================
// WI-FI OTOMATIS + WIFIMANAGER + RESET TOMBOL BOOT 5 DETIK
// ============================================================================
void connectWiFi() {
  // Inisialisasi Wi-Fi & batasi daya pancar agar tegangan USB tidak drop (tanpa menghapus NVS)
  WiFi.mode(WIFI_STA);
  WiFi.setSleep(false);
  WiFi.setAutoReconnect(true);
  WiFi.setTxPower(WIFI_POWER_15dBm);
  delay(200);

  // 1. Jika DEFAULT_WIFI_SSID diisi, coba koneksi langsung selama 8 detik
  if (strlen(DEFAULT_WIFI_SSID) > 0) {
    lcd.clear();
    lcd.setCursor(0, 0);
    lcd.print("Konek Wi-Fi...");
    lcd.setCursor(0, 1);
    lcd.print(String(DEFAULT_WIFI_SSID).substring(0, 16));

    WiFi.begin(DEFAULT_WIFI_SSID, DEFAULT_WIFI_PASS);
    unsigned long startWait = millis();
    while (WiFi.status() != WL_CONNECTED && millis() - startWait < WIFI_CONNECT_TIMEOUT_MS) {
      updateRgbIndicator(millis());
      delay(100);
    }

    if (WiFi.status() == WL_CONNECTED) {
      Serial.printf("[WiFi] Terhubung ke %s (IP: %s)\n", DEFAULT_WIFI_SSID, WiFi.localIP().toString().c_str());
      return;
    }
    Serial.println("[WiFi] Gagal konek ke DEFAULT_WIFI_SSID, lanjut ke WiFiManager.");
  }

  // 2. WiFiManager dengan Portal Timeout 180 detik (AP: TEMBOX-SETUP)
  isWifiSetupMode = true;
  lcd.clear();
  lcd.setCursor(0, 0);
  lcd.print("AP: TEMBOX-SETUP");
  lcd.setCursor(0, 1);
  lcd.print("IP: 192.168.4.1");

  wm.setCleanConnect(true);
  wm.setConnectRetries(3);
  wm.setConfigPortalTimeout(180);
  wm.setConnectTimeout(15);

  bool connected = wm.autoConnect("TEMBOX-SETUP");
  isWifiSetupMode = false;

  if (connected) {
    WiFi.setTxPower(WIFI_POWER_15dBm);
    Serial.printf("[WiFiManager] Terhubung! IP: %s\n", WiFi.localIP().toString().c_str());
  } else {
    Serial.println("[WiFiManager] Timeout 180s. Lanjut mode Offline MicroSD Logging.");
  }
}

void handleBootResetButton(unsigned long now) {
  if (digitalRead(PIN_BOOT_BTN) == LOW) {
    if (!bootPressActive) {
      bootPressActive = true;
      bootPressStartMs = now;
    } else if (now - bootPressStartMs >= BOOT_HOLD_RESET_MS) {
      lcd.clear();
      lcd.setCursor(0, 0);
      lcd.print("Reset Wi-Fi...");
      lcd.setCursor(0, 1);
      lcd.print("Restart ESP32");
      setRgbColor(0, 0, 255);
      prefs.begin("tembox", false);
      prefs.clear();
      prefs.end();
      wm.resetSettings();
      delay(1000);
      ESP.restart();
    }
  } else {
    bootPressActive = false;
  }
}

// ============================================================================
// SENSOR & LCD DISPLAY (NON-BLOCKING)
// ============================================================================
void readTemperatureSensor() {
  sensors.requestTemperatures();
  float t = sensors.getTempCByIndex(0);

  if (t == DEVICE_DISCONNECTED_C || t < -55.0f || t > 125.0f) {
    sensorValid = false;
    currentTemp = -127.0f;
    insulationStatus = "ERR";
  } else {
    sensorValid = true;
    currentTemp = t;
    if (currentTemp <= warnThreshold) {
      insulationStatus = "AMAN";
    } else if (currentTemp <= critThreshold) {
      insulationStatus = "WASPADA";
    } else {
      insulationStatus = "BAHAYA";
    }
  }
}

void renderLcdPage() {
  lcd.clear();
  if (lcdPage == 0) {
    lcd.setCursor(0, 0);
    if (sensorValid) {
      char line1[17];
      snprintf(line1, sizeof(line1), "Suhu: %.1f C", currentTemp);
      lcd.print(line1);
    } else {
      lcd.print("Suhu: SENSOR ERR");
    }

    lcd.setCursor(0, 1);
    lcd.print("Status: " + insulationStatus);
  } else {
    lcd.setCursor(0, 0);
    lcd.print("ID: " + deviceId);

    lcd.setCursor(0, 1);
    String netStr = (WiFi.status() == WL_CONNECTED) ? "ONLINE" : "OFFLINE";
    String line2 = isPaired
      ? ("TERHUBUNG " + netStr)
      : ("PIN:" + pairingPin + " " + netStr);
    lcd.print(line2.substring(0, 16));
  }
}

// ============================================================================
// SETUP & LOOP
// ============================================================================
void setup() {
  Serial.begin(115200);
  pinMode(PIN_BOOT_BTN, INPUT_PULLUP);
  pinMode(PIN_LED_R, OUTPUT);
  pinMode(PIN_LED_G, OUTPUT);
  pinMode(PIN_LED_B, OUTPUT);
  pinMode(PIN_BUZZER, OUTPUT);
  digitalWrite(PIN_BUZZER, LOW);

  lcd.begin(16, 2);
  lcd.clear();
  lcd.setCursor(0, 0);
  lcd.print("Ice-TEMBOX IoT");
  lcd.setCursor(0, 1);
  lcd.print("Inisialisasi...");

  initDeviceIdentity();
  sensors.begin();
  initRtc();
  initMicroSd();

  connectWiFi();

  readTemperatureSensor();
  renderLcdPage();

  lastSensorReadMs = millis();
  lastLcdSwitchMs  = millis();
  lastTelemetryMs  = millis();
}

void loop() {
  unsigned long now = millis();

  // 1. Cek tombol BOOT (GPIO 0) ditahan 5 detik untuk reset Wi-Fi
  handleBootResetButton(now);

  // 2. Rotasi PIN otomatis tiap 5 menit jika belum terkoneksi ke user
  rotatePairingPinIfNeeded();

  // 3. Update indikator LED RGB & Buzzer fisik sesuai status
  updateRgbIndicator(now);
  updateBuzzerIndicator(now);

  // 3b. Auto-reconnect Wi-Fi & Auto-retry MicroSD tiap 30 detik secara non-blocking
  if (now - lastWifiReconnectMs >= RECONNECT_RETRY_INTERVAL_MS) {
    lastWifiReconnectMs = now;
    if (WiFi.status() != WL_CONNECTED) {
      Serial.println("[WiFi] Terputus, mencoba reconnect otomatis...");
      WiFi.reconnect();
    }
  }

  if (!sdAvailable && (now - lastSdRetryMs >= RECONNECT_RETRY_INTERVAL_MS)) {
    lastSdRetryMs = now;
    Serial.println("[SD] Mencoba inisialisasi ulang MicroSD...");
    initMicroSd();
  }

  // 3. Baca sensor suhu DS18B20 tiap 2 detik
  if (now - lastSensorReadMs >= SENSOR_READ_INTERVAL_MS) {
    lastSensorReadMs = now;
    readTemperatureSensor();
  }

  // 4. Pergantian layar LCD 16x2 setiap 4 detik tanpa delay() blocking
  if (now - lastLcdSwitchMs >= LCD_SWITCH_INTERVAL_MS) {
    lastLcdSwitchMs = now;
    lcdPage = (lcdPage + 1) % 2;
    renderLcdPage();
  }

  // 5. Setiap 10 detik: catat ke MicroSD & kirim ke API / sinkronisasi offline queue
  if (now - lastTelemetryMs >= TELEMETRY_INTERVAL_MS) {
    lastTelemetryMs = now;
    String ts = getIsoTimestamp();
    bool wifiOnline = (WiFi.status() == WL_CONNECTED);

    if (!sensorValid) {
      Serial.println("[SENSOR] Peringatan: DS18B20 tidak terbaca (-127 C), tetap kirim status ke server...");
    }

    appendCsvLog(ts, currentTemp, insulationStatus, wifiOnline);

    if (wifiOnline) {
      bool sent = sendTelemetryPayload(currentTemp, ts, insulationStatus, false);
      if (sent) {
        syncOfflineQueue();
      } else {
        enqueueOfflineLog(ts, currentTemp, insulationStatus);
      }
    } else {
      enqueueOfflineLog(ts, currentTemp, insulationStatus);
    }
  }
}

#include <Arduino.h>
#include "soc/soc.h"
#include "soc/rtc_cntl_reg.h"
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <WiFiManager.h>
#include <OneWire.h>
#include <DallasTemperature.h>
#include <Wire.h>
#include <LiquidCrystal_I2C.h>
#include <SPI.h>
#include <SD.h>
#include <ThreeWire.h>
#include <RtcDS1302.h>
#include <ArduinoJson.h>
#include <Preferences.h>
#include <mbedtls/md.h>
#include <mqtt_client.h>
#include <time.h>

// ============================================================================
// KONFIGURASI OPSIONAL WI-FI & KEAMANAN
// ============================================================================
// Isi jika ingin langsung terhubung ke Wi-Fi utama tanpa lewat portal HP.
// Kosongkan ("") untuk langsung menggunakan WiFiManager (AP: TEMBOX-SETUP).
const char* DEFAULT_WIFI_SSID = "";
const char* DEFAULT_WIFI_PASS = "";

// Endpoint telemetri & auto-provisioning TEMBOX
const char* TELEMETRY_URL    = "https://www.ice-tembox.web.id/api/telemetry";
const char* HANDSHAKE_URL    = "https://www.ice-tembox.web.id/api/devices/handshake";
const char* CLAIM_STATUS_URL = "https://www.ice-tembox.web.id/api/devices/claim-status";

// Konfigurasi Broker MQTT (default publik EMQX agar real-time langsung aktif)
const char* MQTT_BROKER_URI = "mqtt://broker.emqx.io:1883";
const char* MQTT_USERNAME   = "";
const char* MQTT_PASSWORD   = "";

// Kosongkan agar ESP32 menggunakan HMAC Secret otomatis dari NVS ("tembox_auth")
const char* HMAC_SECRET = "";

// ============================================================================
// KONFIGURASI PIN HARDWARE (BEBAS BENTROK)
// ============================================================================
// 1. Sensor Suhu DS18B20 (1-Wire)
constexpr uint8_t PIN_DS18B20 = 4;

// 2. LCD 16x2 I2C (Alamat 0x27)
constexpr uint8_t PIN_I2C_SDA = 21;
constexpr uint8_t PIN_I2C_SCL = 22;

// 3. Modul MicroSD (VSPI)
constexpr uint8_t PIN_SD_CS   = 5;
constexpr uint8_t PIN_SD_SCK  = 18;
constexpr uint8_t PIN_SD_MISO = 19;
constexpr uint8_t PIN_SD_MOSI = 23;

// 4. Modul RTC DS1302 (3-Wire)
constexpr uint8_t PIN_RTC_CLK = 16;
constexpr uint8_t PIN_RTC_DAT = 17;
constexpr uint8_t PIN_RTC_RST = 15;

// 5. LED RGB Status (PWM - Common Cathode)
constexpr uint8_t PIN_LED_R = 27;
constexpr uint8_t PIN_LED_G = 13;
constexpr uint8_t PIN_LED_B = 26;
constexpr bool COMMON_ANODE = false;

// 6. Buzzer Alarm Fisik
constexpr uint8_t PIN_BUZZER = 2;

// 7. Sensor Tegangan Baterai 2S (ADC1_CH7 / GPIO 35)
#define PIN_BAT_ADC 35

// 8. Tombol Reset Wi-Fi Fisik (BOOT bawaan ESP32)
constexpr uint8_t PIN_BOOT_BTN = 0;

// ============================================================================
// KONSTANTA OPERASIONAL & AMBANG BATAS SUHU
// ============================================================================
float warnThreshold = 2.0f;
float critThreshold = 4.0f;
constexpr unsigned long LCD_SWITCH_INTERVAL_MS     = 4000;
constexpr unsigned long TELEMETRY_INTERVAL_MS      = 3000;
constexpr unsigned long SENSOR_READ_INTERVAL_MS    = 3000;
constexpr unsigned long HEARTBEAT_INTERVAL_MS      = 10000;
constexpr unsigned long BOOT_HOLD_RESET_MS         = 5000;
constexpr unsigned long WIFI_CONNECT_TIMEOUT_MS    = 8000;
constexpr char LOG_FILE_PATH[]   = "/tembox_log.csv";
constexpr char QUEUE_FILE_PATH[] = "/tembox_queue.csv";
constexpr char QUEUE_JSONL_PATH[] = "/queue.jsonl";

esp_mqtt_client_handle_t mqttClient = nullptr;
volatile bool mqttConnected = false;
volatile int lastAckedMqttMsgId = -1;
bool ntpSynced = false;
uint32_t msgSequence = 0;
uint32_t offlineQueueCount = 0;
unsigned long lastHeartbeatMs = 0;
String mqttStatusTopic = "";
String mqttTelemetryTopic = "";
String mqttSyncTopic = "";
String mqttAlertTopic = "";
String mqttPingTopic = "";
String mqttPongTopic = "";
String mqttCmdTopic = "";
String mqttClientId = "";

// ============================================================================
// OBJEK HARDWARE & GLOBAL STATE
// ============================================================================
OneWire oneWire(PIN_DS18B20);
DallasTemperature sensors(&oneWire);
LiquidCrystal_I2C* lcdPtr = nullptr;
ThreeWire myWire(PIN_RTC_DAT, PIN_RTC_CLK, PIN_RTC_RST);
RtcDS1302<ThreeWire> rtc(myWire);
WiFiManager wm;
Preferences prefs;

String deviceId = "";
String pairingPin = "";
String savedHmacSecret = "";
bool isPaired = false;
bool sdReady = false;
bool isWifiSetupMode = false;
bool buzzerEnabled = true;
bool buzzerMuted = false;
bool wasCriticalCondition = false;

float currentTemp = -127.0f;
bool sensorValid = false;
String insulationStatus = "ERROR";

float batteryVoltage = 0.0f;
int batteryPercent = 0;
String batteryStatus = "BAT";
float prevBatteryVoltage = 0.0f;
unsigned long lastBatteryTrendMs = 0;

unsigned long lastSensorReadMs = 0;
unsigned long lastLcdSwitchMs  = 0;
unsigned long lastTelemetryMs  = 0;
unsigned long lastLedBlinkMs   = 0;
unsigned long lastBuzzerToggleMs = 0;
unsigned long lastPinRotateMs  = 0;
unsigned long lastWifiReconnectMs = 0;
unsigned long lastSdRetryMs    = 0;
unsigned long lastLcdHardResyncMs = 0;
unsigned long lastClaimPollMs  = 0;
unsigned long lastHttpsSyncMs  = 0;
bool handshakeSent             = false;
bool lcdPostBootResyncDone     = false;
unsigned long bootLoopStartMs  = 0;
constexpr unsigned long LCD_HARD_RESYNC_INTERVAL_MS = 16000; // 16 detik auto-resync 4-bit cepat
constexpr unsigned long CLAIM_POLL_INTERVAL_MS      = 4000;  // 4 detik polling claim-status
constexpr unsigned long HTTPS_SYNC_INTERVAL_MS      = 15000; // 15 detik sync HTTPS DB saat MQTT aktif
constexpr char NVS_AUTH_NS[] = "tembox_auth";
uint8_t activeLcdAddr = 0x27;
uint32_t activeI2cFreq = 20000;
String lastLcdLine0 = "";
String lastLcdLine1 = "";
const unsigned long PIN_ROTATE_INTERVAL_MS = 300000; // 5 menit (300.000 ms)
constexpr unsigned long RECONNECT_RETRY_INTERVAL_MS = 30000; // 30 detik
unsigned long bootPressStartMs = 0;
bool bootPressActive = false;
uint8_t lcdPage = 0;
bool ledBlinkState = false;
bool buzzerBeepState = false;

// ============================================================================
// FUNGSI UTILITAS LED RGB (EKSKLUSIF DIGITAL HIGH/LOW)
// ============================================================================
void setRgbColor(uint8_t r, uint8_t g, uint8_t b) {
  bool onR = (r > 0);
  bool onG = (g > 0);
  bool onB = (b > 0);
  digitalWrite(PIN_LED_R, COMMON_ANODE ? (onR ? LOW : HIGH) : (onR ? HIGH : LOW));
  digitalWrite(PIN_LED_G, COMMON_ANODE ? (onG ? LOW : HIGH) : (onG ? HIGH : LOW));
  digitalWrite(PIN_LED_B, COMMON_ANODE ? (onB ? LOW : HIGH) : (onB ? HIGH : LOW));
}

void updateRgbIndicator(unsigned long now) {
  if (isWifiSetupMode) {
    // 1. Mode WiFiManager AP (TEMBOX-SETUP): Biru murni (R=LOW, G=LOW, B=HIGH)
    setRgbColor(0, 0, 1);
  } else if (!sensorValid || currentTemp > critThreshold) {
    // 2. Suhu kritis/bahaya (> critThreshold) atau sensor error: Merah murni (R=HIGH, G=LOW, B=LOW)
    setRgbColor(1, 0, 0);
  } else if (currentTemp > warnThreshold) {
    // 3. Suhu waspada (> warnThreshold): Kuning/Oranye (R=HIGH, G=HIGH, B=LOW)
    setRgbColor(1, 1, 0);
  } else {
    // 4. Suhu aman (<= warnThreshold): Hijau murni (R=LOW, G=HIGH, B=LOW)
    setRgbColor(0, 1, 0);
  }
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
  prefs.begin(NVS_AUTH_NS, false);
  prefs.putBool("is_paired", paired);
  prefs.end();
  Serial.printf("[TEMBOX] Status pairing disimpan ke NVS (%s): %s\n",
                NVS_AUTH_NS, paired ? "TERKONEKSI" : "BELUM PAIRING");
}

void saveHmacSecretToNvs(const String& secret) {
  savedHmacSecret = secret;
  isPaired = true;
  pairingPin = "PAIRED";
  handshakeSent = false;
  prefs.begin(NVS_AUTH_NS, false);
  prefs.putString("hmac_secret", savedHmacSecret);
  prefs.putBool("is_paired", true);
  prefs.end();
  Serial.println("[AUTH] HMAC Secret otomatis disimpan permanen ke NVS (tembox_auth).");
}

void renderLcdPage();
void fastResyncLcd4Bit();
void printLcdLine(uint8_t row, const char* text);
void printLcdLine(uint8_t row, const String& text);

void resetDevicePairing() {
  savedHmacSecret = "";
  isPaired = false;
  handshakeSent = false;
  prefs.begin(NVS_AUTH_NS, false);
  prefs.remove("hmac_secret");
  prefs.putBool("is_paired", false);
  prefs.end();
  generateRandomPairingPin();
  renderLcdPage();
  Serial.println("[AUTH] Perangkat di-unpair dari server, NVS dibersihkan & PIN baru dibuat.");
}

void initDeviceIdentity() {
  uint64_t chipMac = ESP.getEfuseMac();
  uint32_t macLow = static_cast<uint32_t>(chipMac & 0xFFFFFF);
  char idBuf[16];
  snprintf(idBuf, sizeof(idBuf), "TBX-%06lX", static_cast<unsigned long>(macLow));
  deviceId = String(idBuf);

  prefs.begin(NVS_AUTH_NS, true);
  isPaired = prefs.getBool("is_paired", false);
  savedHmacSecret = prefs.getString("hmac_secret", "");
  prefs.end();

  if (savedHmacSecret.length() > 0) {
    isPaired = true;
  } else {
    isPaired = false;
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

bool sendPairingHandshake() {
  if (WiFi.status() != WL_CONNECTED || savedHmacSecret.length() > 0) return false;

  JsonDocument doc;
  doc["deviceCode"] = deviceId;
  doc["pin"] = pairingPin;
  doc["firmwareVersion"] = "v2";
  String body;
  serializeJson(doc, body);

  WiFiClientSecure client;
  client.setInsecure();
  client.setTimeout(8000);
  HTTPClient http;
  http.setFollowRedirects(HTTPC_STRICT_FOLLOW_REDIRECTS);
  http.setConnectTimeout(6000);
  if (!http.begin(client, HANDSHAKE_URL)) return false;

  http.setTimeout(8000);
  http.addHeader("Content-Type", "application/json");
  int code = http.POST(body);
  String resp = http.getString();
  http.end();

  Serial.printf("[HANDSHAKE] POST %s -> %d | %s\n", HANDSHAKE_URL, code, resp.c_str());
  if (code >= 200 && code < 300) {
    handshakeSent = true;
    JsonDocument respDoc;
    if (deserializeJson(respDoc, resp) == DeserializationError::Ok) {
      if (respDoc["alreadyPaired"] | false) {
        setDevicePaired(true);
        pairingPin = "PAIRED";
        Serial.println("[AUTH] Perangkat sudah ter-pairing di server, lewati layar PIN.");
      }
    }
    return true;
  }
  return false;
}

void pollClaimStatus() {
  if (WiFi.status() != WL_CONNECTED || (isPaired && savedHmacSecret.length() > 0)) return;

  if (!handshakeSent) {
    sendPairingHandshake();
    if (isPaired) {
      lcdPage = 0;
      lastLcdSwitchMs = millis();
      renderLcdPage();
      return;
    }
  }

  String url = String(CLAIM_STATUS_URL) + "?deviceCode=" + deviceId;
  WiFiClientSecure client;
  client.setInsecure();
  client.setTimeout(8000);
  HTTPClient http;
  http.setFollowRedirects(HTTPC_STRICT_FOLLOW_REDIRECTS);
  http.setConnectTimeout(6000);
  if (!http.begin(client, url)) return;

  http.setTimeout(8000);
  int code = http.GET();
  String resp = http.getString();
  http.end();

  if (code >= 200 && code < 300) {
    JsonDocument doc;
    if (deserializeJson(doc, resp) == DeserializationError::Ok) {
      bool paired = doc["paired"] | false;
      if (paired && doc["hmacSecret"].is<const char*>()) {
        String sec = String(doc["hmacSecret"].as<const char*>());
        sec.trim();
        if (sec.length() > 0) {
          saveHmacSecretToNvs(sec);
          printLcdLine(0, "Pairing Berhasil");
          printLcdLine(1, "Menghubungkan...");
          delay(1500);
          lcdPage = 0;
          lastLcdSwitchMs = millis();
          renderLcdPage();
        }
      } else if (paired && (doc["alreadyClaimed"] | false)) {
        setDevicePaired(true);
        pairingPin = "PAIRED";
        lcdPage = 0;
        lastLcdSwitchMs = millis();
        renderLcdPage();
        Serial.println("[AUTH] Perangkat sudah terklaim di akun user, masuk ke mode operasional.");
      }
    }
  }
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

void syncNtpAndRtc() {
  if (WiFi.status() != WL_CONNECTED) return;

  configTime(7 * 3600, 0, "pool.ntp.org", "time.nist.gov", "id.pool.ntp.org");

  unsigned long startWait = millis();
  time_t nowSec = time(nullptr);
  while (nowSec <= 1700000000L && (millis() - startWait) < 5000) {
    delay(100);
    nowSec = time(nullptr);
  }

  if (nowSec > 1700000000L) {
    struct tm timeinfo;
    localtime_r(&nowSec, &timeinfo);
    RtcDateTime ntpDt(
      static_cast<uint16_t>(timeinfo.tm_year + 1900),
      static_cast<uint8_t>(timeinfo.tm_mon + 1),
      static_cast<uint8_t>(timeinfo.tm_mday),
      static_cast<uint8_t>(timeinfo.tm_hour),
      static_cast<uint8_t>(timeinfo.tm_min),
      static_cast<uint8_t>(timeinfo.tm_sec)
    );
    rtc.SetIsWriteProtected(false);
    rtc.SetIsRunning(true);
    rtc.SetDateTime(ntpDt);
    ntpSynced = true;
    Serial.printf("[NTP] Waktu sinkron & RTC DS1302 dikalibrasi: %04u-%02u-%02u %02u:%02u:%02u WIB\n",
                  ntpDt.Year(), ntpDt.Month(), ntpDt.Day(),
                  ntpDt.Hour(), ntpDt.Minute(), ntpDt.Second());
  } else {
    Serial.println("[NTP] Peringatan: Sinkronisasi NTP timeout (5 detik), cek koneksi internet.");
  }
}

bool isSystemTimeValid() {
  RtcDateTime dt = rtc.GetDateTime();
  if (dt.Year() >= 2025 && dt.Year() <= 2035) {
    return true;
  }
  return (time(nullptr) > 1700000000L);
}

String getIsoTimestamp() {
  RtcDateTime dt = rtc.GetDateTime();
  char buf[32];

  if (dt.Year() >= 2025 && dt.Year() <= 2035) {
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

  time_t nowSec = time(nullptr);
  if (nowSec > 1700000000L) {
    struct tm timeinfo;
    localtime_r(&nowSec, &timeinfo);
    snprintf(
      buf,
      sizeof(buf),
      "%04d-%02d-%02dT%02d:%02d:%02d+07:00",
      timeinfo.tm_year + 1900,
      timeinfo.tm_mon + 1,
      timeinfo.tm_mday,
      timeinfo.tm_hour,
      timeinfo.tm_min,
      timeinfo.tm_sec
    );
    return String(buf);
  }

  // Fallback sementara sebelum NTP/RTC siap (akan ditahan di antrean offline)
  return String("1970-01-01T00:00:00+07:00");
}

// ============================================================================
// MICROSD LOGGING & OFFLINE QUEUE
// ============================================================================
void initMicroSd() {
  pinMode(PIN_SD_CS, OUTPUT);
  digitalWrite(PIN_SD_CS, HIGH);
  pinMode(PIN_SD_MISO, INPUT_PULLUP);
  delay(50);

  SPI.end();
  delay(20);
  SPI.begin(PIN_SD_SCK, PIN_SD_MISO, PIN_SD_MOSI, PIN_SD_CS);

  const uint32_t sdFreqs[] = {400000, 1000000, 4000000};
  bool mounted = false;
  for (int i = 0; i < 3; i++) {
    mounted = SD.begin(PIN_SD_CS, SPI, sdFreqs[i]);
    if (mounted && SD.cardType() != CARD_NONE) {
      Serial.printf("[SD] Mount berhasil pada frekuensi %lu Hz.\n", static_cast<unsigned long>(sdFreqs[i]));
      break;
    }
    Serial.printf("[SD] Mount %lu Hz gagal, mencoba frekuensi berikutnya...\n", static_cast<unsigned long>(sdFreqs[i]));
    SD.end();
    delay(150);
    mounted = false;
  }

  if (!mounted) {
    sdReady = false;
    Serial.println("[SD] Peringatan: Gagal mount MicroSD (cek VCC=5V modul HW-125 / 3V3, kabel SPI 18/19/23/5, & format FAT32).");
    return;
  }

  uint8_t cardType = SD.cardType();
  if (cardType == CARD_NONE) {
    sdReady = false;
    SD.end();
    Serial.println("[SD] Peringatan: Slot MicroSD kosong (CARD_NONE).");
    return;
  }

  const char* cardTypeStr =
    cardType == CARD_MMC  ? "MMC" :
    cardType == CARD_SD   ? "SDSC" :
    cardType == CARD_SDHC ? "SDHC" : "UNKNOWN";
  uint64_t cardSizeMb = SD.cardSize() / (1024ULL * 1024ULL);

  sdReady = true;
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
  if (!sdReady) return;

  File f = SD.open(LOG_FILE_PATH, FILE_APPEND);
  if (f) {
    f.printf("%s,%s,%.2f,%s,%s\n", timestamp.c_str(), deviceId.c_str(), tempC, statusStr.c_str(), isOnline ? "1" : "0");
    f.close();
  }
}

void enqueueOfflineLog(const String& timestamp, float tempC, const String& statusStr) {
  if (!sdReady) return;

  File q = SD.open(QUEUE_FILE_PATH, FILE_APPEND);
  if (q) {
    q.printf("%s,%.2f,%s\n", timestamp.c_str(), tempC, statusStr.c_str());
    q.close();
  }
}

String buildTelemetryJson(float tempC, const String& timestamp, const String& statusStr, bool isOfflineSync) {
  String msgId = deviceId + "-" + String(millis()) + "-" + String(++msgSequence);
  JsonDocument doc;
  doc["msg_id"] = msgId;
  doc["device_id"] = deviceId;
  doc["device_code"] = deviceId;
  doc["pairing_pin"] = pairingPin;
  doc["temperature"] = serialized(String(tempC, 2));
  doc["temperature_c"] = serialized(String(tempC, 2));
  doc["battery_voltage"] = serialized(String(batteryVoltage, 2));
  doc["battery_pct"] = batteryPercent;
  doc["timestamp"] = timestamp;
  doc["device_timestamp"] = timestamp;
  doc["status"] = statusStr;
  doc["sd_status"] = sdReady ? "OK" : "NO_SD";
  doc["offline_queue_count"] = offlineQueueCount;
  doc["battery_voltage"] = serialized(String(batteryVoltage, 2));
  doc["battery_pct"] = batteryPercent;
  doc["battery_status"] = batteryStatus;
  doc["signal_rssi"] = (WiFi.status() == WL_CONNECTED) ? WiFi.RSSI() : 0;
  doc["is_offline_sync"] = isOfflineSync;

  String out;
  serializeJson(doc, out);
  return out;
}

void enqueueJsonlLog(const String& jsonLine) {
  if (!sdReady || jsonLine.length() == 0) return;

  File q = SD.open(QUEUE_JSONL_PATH, FILE_APPEND);
  if (q) {
    q.println(jsonLine);
    q.close();
    offlineQueueCount++;
  }
}

bool mqttPublishWithAck(const String& topic, const String& payload, int qos, int retain) {
  if (!mqttClient || !mqttConnected) return false;
  lastAckedMqttMsgId = -1;
  int msgId = esp_mqtt_client_publish(mqttClient, topic.c_str(), payload.c_str(), payload.length(), qos, retain);
  if (msgId < 0) return false;
  if (qos == 0) return true;

  unsigned long startWait = millis();
  while (millis() - startWait < 1500) {
    if (lastAckedMqttMsgId == msgId) return true;
    delay(10);
  }
  return false;
}

static void mqttEventHandler(void* handlerArgs, esp_event_base_t base, int32_t eventId, void* eventData) {
  esp_mqtt_event_handle_t event = static_cast<esp_mqtt_event_handle_t>(eventData);
  switch (static_cast<esp_mqtt_event_id_t>(eventId)) {
    case MQTT_EVENT_CONNECTED: {
      mqttConnected = true;
      Serial.println("[MQTT] Terhubung ke broker, mengirim LWT online=true (QoS 1, retain=true)...");
      String onlinePayload = "{\"online\":true,\"rssi\":" + String(WiFi.RSSI()) + "}";
      esp_mqtt_client_publish(mqttClient, mqttStatusTopic.c_str(), onlinePayload.c_str(), onlinePayload.length(), 1, 1);
      esp_mqtt_client_subscribe(mqttClient, mqttPingTopic.c_str(), 0);
      esp_mqtt_client_subscribe(mqttClient, mqttCmdTopic.c_str(), 1);
      break;
    }
    case MQTT_EVENT_DISCONNECTED:
      mqttConnected = false;
      Serial.println("[MQTT] Terputus dari broker.");
      break;
    case MQTT_EVENT_PUBLISHED:
      lastAckedMqttMsgId = event->msg_id;
      break;
    case MQTT_EVENT_DATA: {
      String topic = String(event->topic).substring(0, event->topic_len);
      String data = String(event->data).substring(0, event->data_len);
      if (topic == mqttPingTopic) {
        JsonDocument pingDoc;
        String reqId = data;
        if (deserializeJson(pingDoc, data) == DeserializationError::Ok && pingDoc["req_id"].is<const char*>()) {
          reqId = String(pingDoc["req_id"].as<const char*>());
        }
        JsonDocument pongDoc;
        pongDoc["req_id"] = reqId;
        pongDoc["device_id"] = deviceId;
        pongDoc["ts"] = millis();
        String pongPayload;
        serializeJson(pongDoc, pongPayload);
        esp_mqtt_client_publish(mqttClient, mqttPongTopic.c_str(), pongPayload.c_str(), pongPayload.length(), 0, 0);
      } else if (topic == mqttCmdTopic) {
        JsonDocument cmdDoc;
        if (deserializeJson(cmdDoc, data) == DeserializationError::Ok) {
          const char* action = cmdDoc["action"] | "";
          if (strcmp(action, "MUTE_BUZZER") == 0) {
            buzzerMuted = true;
            digitalWrite(PIN_BUZZER, LOW);
          } else if (strcmp(action, "UPDATE_CONFIG") == 0 && cmdDoc["config"].is<JsonObject>()) {
            JsonObject cfg = cmdDoc["config"];
            if (cfg["buzzerEnabled"].is<bool>()) {
              buzzerEnabled = cfg["buzzerEnabled"].as<bool>();
              if (!buzzerEnabled) digitalWrite(PIN_BUZZER, LOW);
            }
            if (cfg["warnThreshold"].is<float>() || cfg["warnThreshold"].is<int>()) warnThreshold = cfg["warnThreshold"].as<float>();
            if (cfg["critThreshold"].is<float>() || cfg["critThreshold"].is<int>()) critThreshold = cfg["critThreshold"].as<float>();
          }
        }
      }
      break;
    }
    default:
      break;
  }
}

void initMqtt() {
  String prefix      = "icetempbox/v1/" + deviceId;
  mqttStatusTopic    = prefix + "/status";
  mqttTelemetryTopic = prefix + "/telemetry";
  mqttSyncTopic      = prefix + "/sync";
  mqttAlertTopic     = prefix + "/alert";
  mqttPingTopic      = prefix + "/ping";
  mqttPongTopic      = prefix + "/pong";
  mqttCmdTopic       = prefix + "/cmd";

  if (strlen(MQTT_BROKER_URI) == 0) {
    Serial.println("[MQTT] MQTT_BROKER_URI kosong, menggunakan HTTPS telemetri.");
    return;
  }

  char cidBuf[48];
  snprintf(cidBuf, sizeof(cidBuf), "tembox-esp32-%s-%04X",
           deviceId.c_str(),
           static_cast<unsigned int>((ESP.getEfuseMac() ^ esp_random()) & 0xFFFF));
  mqttClientId = String(cidBuf);

  esp_mqtt_client_config_t mqttCfg = {};
  mqttCfg.broker.address.uri = MQTT_BROKER_URI;
  mqttCfg.credentials.client_id = mqttClientId.c_str();
  if (strlen(MQTT_USERNAME) > 0) mqttCfg.credentials.username = MQTT_USERNAME;
  if (strlen(MQTT_PASSWORD) > 0) mqttCfg.credentials.authentication.password = MQTT_PASSWORD;
  mqttCfg.session.last_will.topic = mqttStatusTopic.c_str();
  mqttCfg.session.last_will.msg = "{\"online\":false}";
  mqttCfg.session.last_will.msg_len = 16;
  mqttCfg.session.last_will.qos = 1;
  mqttCfg.session.last_will.retain = 1;
  mqttCfg.network.reconnect_timeout_ms = 3500; // Backoff minimal >3 detik

  mqttClient = esp_mqtt_client_init(&mqttCfg);
  if (mqttClient) {
    esp_mqtt_client_register_event(mqttClient, MQTT_EVENT_ANY, mqttEventHandler, nullptr);
    esp_mqtt_client_start(mqttClient);
    Serial.printf("[MQTT] Klien %s dimulai ke %s (LWT QoS 1, retain=true)\n",
                  mqttClientId.c_str(), MQTT_BROKER_URI);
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
  doc["sd_status"] = sdReady ? "OK" : "NO_SD";
  doc["offline_queue_count"] = offlineQueueCount;
  doc["battery_voltage"] = serialized(String(batteryVoltage, 2));
  doc["battery_pct"] = batteryPercent;
  doc["battery_status"] = batteryStatus;
  doc["signal_rssi"] = WiFi.RSSI();
  doc["is_offline_sync"] = isOfflineSync;

  String jsonPayload;
  serializeJson(doc, jsonPayload);

  WiFiClientSecure client;
  client.setInsecure();
  client.setTimeout(10000);

  HTTPClient http;
  http.setFollowRedirects(HTTPC_STRICT_FOLLOW_REDIRECTS);
  http.setConnectTimeout(8000);
  if (!http.begin(client, TELEMETRY_URL)) {
    return false;
  }

  http.setTimeout(10000);
  http.addHeader("Content-Type", "application/json");
  http.addHeader("X-Device-Timestamp", timestamp);
  http.addHeader("x-tembox-timestamp", timestamp);

  String activeSecret = (strlen(HMAC_SECRET) > 0) ? String(HMAC_SECRET) : savedHmacSecret;
  if (activeSecret.length() > 0) {
    String sig = computeHmacHex(activeSecret, jsonPayload);
    http.addHeader("X-Device-Signature", sig);
    http.addHeader("x-tembox-signature", sig);
  }

  int httpCode = http.POST(jsonPayload);
  String resp = http.getString();
  http.end();

  Serial.printf("[HTTP] POST %s -> %d (%s) | %s\n",
                TELEMETRY_URL, httpCode, http.errorToString(httpCode).c_str(), resp.c_str());

  if (httpCode == 401) {
    JsonDocument errDoc;
    if (deserializeJson(errDoc, resp) == DeserializationError::Ok) {
      if (errDoc["is_paired"].is<bool>() && !errDoc["is_paired"].as<bool>()) {
        resetDevicePairing();
      }
    }
    return false;
  }

  if (httpCode >= 200 && httpCode < 300) {
    JsonDocument respDoc;
    if (deserializeJson(respDoc, resp) == DeserializationError::Ok) {
      if (respDoc["hmac_secret"].is<const char*>()) {
        String newSecret = String(respDoc["hmac_secret"].as<const char*>());
        newSecret.trim();
        if (newSecret.length() > 0 && newSecret != savedHmacSecret) {
          saveHmacSecretToNvs(newSecret);
        }
      }
      if (respDoc["is_paired"].is<bool>() && !respDoc["is_paired"].as<bool>()) {
        resetDevicePairing();
        return false;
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
  if (!sdReady || WiFi.status() != WL_CONNECTED || !SD.exists(QUEUE_FILE_PATH)) return;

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

void syncJsonlQueue() {
  if (!sdReady || WiFi.status() != WL_CONNECTED || !isSystemTimeValid() || !SD.exists(QUEUE_JSONL_PATH)) return;
  if (strlen(MQTT_BROKER_URI) > 0 && !mqttConnected) return;

  File q = SD.open(QUEUE_JSONL_PATH, FILE_READ);
  if (!q) return;

  const char* tempJsonlPath = "/queue_tmp.jsonl";
  if (SD.exists(tempJsonlPath)) SD.remove(tempJsonlPath);
  File tmp = SD.open(tempJsonlPath, FILE_WRITE);

  constexpr int MAX_SYNC_BATCH = 5;
  int syncedCount = 0;
  uint32_t remainingCount = 0;
  bool keepRemaining = false;

  while (q.available()) {
    String line = q.readStringUntil('\n');
    line.trim();
    if (line.length() == 0) continue;

    if (!keepRemaining && syncedCount < MAX_SYNC_BATCH) {
      bool acked = false;
      if (mqttConnected) {
        acked = mqttPublishWithAck(mqttSyncTopic, line, 1, 0);
      }
      JsonDocument doc;
      if (deserializeJson(doc, line) == DeserializationError::Ok) {
        float t = doc["temperature_c"] | -127.0f;
        String ts = String(doc["timestamp"] | "");
        String st = String(doc["status"] | "ERR");
        if (sendTelemetryPayload(t, ts, st, true)) {
          acked = true;
        }
      }

      if (acked) {
        syncedCount++;
        continue; // Hanya hapus dari antrean setelah ACK berhasil
      } else {
        keepRemaining = true;
      }
    }

    if (tmp) {
      tmp.println(line);
      remainingCount++;
    }
  }
  offlineQueueCount = remainingCount;

  q.close();
  if (tmp) tmp.close();

  SD.remove(QUEUE_JSONL_PATH);
  if (SD.exists(tempJsonlPath)) {
    File check = SD.open(tempJsonlPath, FILE_READ);
    bool hasRemaining = check && check.size() > 0;
    if (check) check.close();
    if (hasRemaining) {
      SD.rename(tempJsonlPath, QUEUE_JSONL_PATH);
    } else {
      SD.remove(tempJsonlPath);
    }
  }

  if (syncedCount > 0) {
    Serial.printf("[SD-SYNC] %d baris dari /queue.jsonl berhasil dikirim & di-ACK.\n", syncedCount);
  }
}

// ============================================================================
// WI-FI OTOMATIS + WIFIMANAGER + RESET TOMBOL BOOT 5 DETIK
// ============================================================================
void onWiFiEvent(WiFiEvent_t event, WiFiEventInfo_t info) {
  switch (event) {
    case ARDUINO_EVENT_WIFI_STA_GOT_IP:
      Serial.printf("[WiFi] Terhubung! IP: %s | RSSI: %d dBm\n",
                    WiFi.localIP().toString().c_str(), WiFi.RSSI());
      break;
    case ARDUINO_EVENT_WIFI_STA_DISCONNECTED:
      Serial.printf("[WiFi] Terputus (reason: %u), auto-reconnect aktif...\n",
                    static_cast<unsigned int>(info.wifi_sta_disconnected.reason));
      break;
    default:
      break;
  }
}

void connectWiFi() {
  // Inisialisasi Wi-Fi stabil (matikan autoReconnect saat WiFiManager mencoba konek agar tidak bentrok)
  WiFi.onEvent(onWiFiEvent);
  WiFi.mode(WIFI_STA);
  WiFi.setSleep(false);
  WiFi.setAutoReconnect(false);
  WiFi.setTxPower(WIFI_POWER_15dBm);
  delay(200);

  printLcdLine(0, "ICE-TEMBOX v2.0");
  printLcdLine(1, "Konek Wi-Fi...");

  // 1. Jika DEFAULT_WIFI_SSID diisi, coba koneksi langsung selama 8 detik
  if (strlen(DEFAULT_WIFI_SSID) > 0) {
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

  // 2. WiFiManager dengan Portal Timeout 300 detik (AP: TEMBOX-SETUP)
  wm.setCleanConnect(false);
  wm.setConnectRetries(3);
  wm.setConfigPortalTimeout(300);
  wm.setConnectTimeout(15);
  wm.setAPCallback([](WiFiManager* myWiFiManager) {
    isWifiSetupMode = true;
    setRgbColor(0, 0, 1);
    delay(150); // Tunggu lonjakan arus awal SoftAP reda sebelum menulis ke LCD
    fastResyncLcd4Bit();
    printLcdLine(0, "Setup Wi-Fi Dulu");
    printLcdLine(1, "AP: TEMBOX-SETUP");
    Serial.println("[WiFiManager] Hubungkan HP ke Wi-Fi TEMBOX-SETUP lalu buka 192.168.4.1");
  });

  bool connected = wm.autoConnect("TEMBOX-SETUP");
  isWifiSetupMode = false;

  if (connected) {
    WiFi.setSleep(false);
    WiFi.setAutoReconnect(true);
    WiFi.setTxPower(WIFI_POWER_15dBm);
    Serial.printf("[WiFiManager] Terhubung! IP: %s\n", WiFi.localIP().toString().c_str());
  } else {
    Serial.println("[WiFiManager] Timeout 120s. Lanjut mode Offline MicroSD Logging.");
  }
}

void handleBootResetButton(unsigned long now) {
  if (digitalRead(PIN_BOOT_BTN) == LOW) {
    if (!bootPressActive) {
      bootPressActive = true;
      bootPressStartMs = now;
    } else if (now - bootPressStartMs >= BOOT_HOLD_RESET_MS) {
      if (lcdPtr) {
        lcdPtr->clear();
        lcdPtr->setCursor(0, 0);
        lcdPtr->print("Reset Wi-Fi...");
        lcdPtr->setCursor(0, 1);
        lcdPtr->print("Restart ESP32");
      }
      setRgbColor(0, 0, 255);
      prefs.begin(NVS_AUTH_NS, false);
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
  float t = DEVICE_DISCONNECTED_C;

  for (int attempt = 1; attempt <= 3; attempt++) {
    sensors.requestTemperatures();
    t = sensors.getTempCByIndex(0);

    bool isDisconnected = (t == DEVICE_DISCONNECTED_C || t < -55.0f || t > 125.0f);
    bool isPowerOnReset = (fabsf(t - 85.0f) < 0.01f);

    if (!isDisconnected && !isPowerOnReset) {
      break;
    }
    if (attempt < 3) {
      delay(50);
    }
  }

  if (fabsf(t - 85.0f) < 0.01f) {
    Serial.println("[DS18B20] Nilai power-on reset 85.0 C terdeteksi, diabaikan.");
    return;
  }

  if (t == DEVICE_DISCONNECTED_C || t < -55.0f || t > 125.0f) {
    sensorValid = false;
    currentTemp = -127.0f;
    insulationStatus = "ERR";
    Serial.printf("[DS18B20] Error pembacaan suhu (%.2f C) setelah 3 percobaan.\n", t);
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
    Serial.printf("[DS18B20] Suhu: %.2f C | Status: %s\n", currentTemp, insulationStatus.c_str());
  }
}

void readBatterySensor() {
  uint32_t sumMv = 0;
  for (int i = 0; i < 16; i++) {
    sumMv += analogReadMilliVolts(PIN_BAT_ADC);
  }
  float avgMv = static_cast<float>(sumMv) / 16.0f;
  batteryVoltage = (avgMv / 1000.0f) * 3.0f;

  // Hitung persentase Li-Ion 2S (6.40V = 0%, 8.40V = 100%)
  float pct = ((batteryVoltage - 6.40f) / (8.40f - 6.40f)) * 100.0f;
  if (pct < 0.0f) pct = 0.0f;
  if (pct > 100.0f) pct = 100.0f;
  batteryPercent = static_cast<int>(roundf(pct));

  unsigned long now = millis();
  if (batteryVoltage >= 8.32f) {
    batteryStatus = "FULL";
    prevBatteryVoltage = batteryVoltage;
    lastBatteryTrendMs = now;
  } else if (lastBatteryTrendMs == 0) {
    batteryStatus = "BAT";
    prevBatteryVoltage = batteryVoltage;
    lastBatteryTrendMs = now;
  } else if (now - lastBatteryTrendMs >= 12000) {
    float delta = batteryVoltage - prevBatteryVoltage;
    if (delta >= 0.025f) {
      batteryStatus = "CHG";
    } else if (delta <= -0.015f) {
      batteryStatus = "BAT";
    }
    prevBatteryVoltage = batteryVoltage;
    lastBatteryTrendMs = now;
  }

  Serial.printf("[BAT] Tegangan: %.2fV | %d%% | Status: %s\n",
                batteryVoltage, batteryPercent, batteryStatus.c_str());
}

String sanitizeAsciiLcd(const String& text) {
  String clean = "";
  clean.reserve(text.length());
  for (size_t i = 0; i < text.length(); i++) {
    unsigned char c = static_cast<unsigned char>(text[i]);
    if (c >= 32 && c <= 126) {
      clean += static_cast<char>(c);
    }
  }
  return clean;
}

void printLcdLine(uint8_t row, const char* text) {
  if (!lcdPtr) return;
  String clean = sanitizeAsciiLcd(text ? String(text) : String(""));
  char buf[17];
  snprintf(buf, sizeof(buf), "%-16.16s", clean.c_str());
  if (row == 0) {
    if (lastLcdLine0 == String(buf)) return;
    lastLcdLine0 = String(buf);
  } else {
    if (lastLcdLine1 == String(buf)) return;
    lastLcdLine1 = String(buf);
  }
  lcdPtr->setCursor(0, row);
  lcdPtr->print(buf);
  delay(2);
}

void printLcdLine(uint8_t row, const String& text) {
  printLcdLine(row, text.c_str());
}

void renderLcdPage() {
  if (!lcdPtr) return;
  lcdPtr->display();
  lcdPtr->backlight();

  // Tahap 4A: Mode Pairing (tampilkan Device ID & PIN hanya jika Wi-Fi terhubung & handshake sukses)
  if (!isPaired) {
    if (WiFi.status() != WL_CONNECTED) {
      printLcdLine(0, "Wi-Fi Belum Set");
      printLcdLine(1, "Tahan BOOT 5 dtk");
    } else if (!handshakeSent) {
      printLcdLine(0, "Wi-Fi Terhubung");
      printLcdLine(1, "Konek Server...");
    } else {
      printLcdLine(0, "ID: " + deviceId);
      printLcdLine(1, "PIN: " + pairingPin);
    }
    return;
  }

  // Tahap 4B: Mode Operasional Utama (rotasi 2 halaman presisi 16 karakter)
  if (lcdPage == 0) {
    if (sensorValid) {
      char line1[17];
      snprintf(line1, sizeof(line1), "Suhu: %+.1f C", currentTemp);
      printLcdLine(0, String(line1));
    } else {
      printLcdLine(0, "Suhu: SENSOR ERR");
    }
    printLcdLine(1, "Status: " + insulationStatus);
  } else {
    char timeLine[17];
    String sdStr = sdReady ? "SD:OK" : "SD:NO";
    RtcDateTime dt = rtc.GetDateTime();
    if (dt.Year() >= 2025 && dt.Year() <= 2035) {
      snprintf(timeLine, sizeof(timeLine), "%02u:%02u WIB %s", dt.Hour(), dt.Minute(), sdStr.c_str());
    } else {
      time_t nowSec = time(nullptr);
      if (nowSec > 1700000000L) {
        struct tm timeinfo;
        localtime_r(&nowSec, &timeinfo);
        snprintf(timeLine, sizeof(timeLine), "%02d:%02d WIB %s", timeinfo.tm_hour, timeinfo.tm_min, sdStr.c_str());
      } else {
        snprintf(timeLine, sizeof(timeLine), "--:-- WIB %s", sdStr.c_str());
      }
    }
    printLcdLine(0, String(timeLine));

    char batLine[17];
    snprintf(batLine, sizeof(batLine), "Bat: %.1fV (%d%%)", batteryVoltage, batteryPercent);
    printLcdLine(1, String(batLine));
  }
}

// ============================================================================
// LAYAR SAMBUTAN (WELCOME SCREEN)
// ============================================================================
void printCenteredLcd(uint8_t row, const String& text) {
  if (!lcdPtr) return;
  String clipped = sanitizeAsciiLcd(text);
  if (clipped.length() > 16) clipped = clipped.substring(0, 16);
  uint8_t padLeft = (16 - clipped.length()) / 2;
  String fullLine = "";
  for (uint8_t i = 0; i < padLeft; i++) fullLine += ' ';
  fullLine += clipped;
  while (fullLine.length() < 16) fullLine += ' ';
  lcdPtr->setCursor(0, row);
  lcdPtr->print(fullLine);
}

void showWelcomeScreen() {
  if (!lcdPtr) return;

  // Layar 1 (~1.8 detik): Biru lembut + bip singkat 80 ms
  lcdPtr->clear();
  printCenteredLcd(0, "SELAMAT DATANG");
  printCenteredLcd(1, "Ice-TEMBOX IoT");
  setRgbColor(0, 120, 255);
  digitalWrite(PIN_BUZZER, HIGH);
  delay(80);
  digitalWrite(PIN_BUZZER, LOW);
  delay(1720);

  // Layar 2 (~1.3 detik): Hijau lembut
  lcdPtr->clear();
  printCenteredLcd(0, "Smart Cold-Chain");
  printCenteredLcd(1, "Memuat Sistem...");
  setRgbColor(0, 220, 120);
  delay(1300);

  setRgbColor(0, 0, 0);
}

void sendLcdI2cResetNibble(uint8_t addr, uint8_t nibble) {
  const uint8_t bl = 0x08; // Backlight bit
  const uint8_t en = 0x04; // Enable bit
  uint8_t data = (nibble & 0xF0) | bl;
  Wire.beginTransmission(addr);
  Wire.write(data);
  Wire.endTransmission();
  delayMicroseconds(10);
  Wire.beginTransmission(addr);
  Wire.write(data | en);
  Wire.endTransmission();
  delayMicroseconds(50);
  Wire.beginTransmission(addr);
  Wire.write(data);
  Wire.endTransmission();
}

void hardResyncLcd4Bit() {
  for (int i = 0; i < 3; i++) {
    sendLcdI2cResetNibble(activeLcdAddr, 0x30);
    delay(5);
  }
  sendLcdI2cResetNibble(activeLcdAddr, 0x20);
  delay(5);
}

void fastResyncLcd4Bit() {
  if (!lcdPtr) return;
  Wire.setClock(activeI2cFreq);
  Wire.setTimeOut(150);
  hardResyncLcd4Bit();
  lcdPtr->command(0x28); // 4-bit, 2-line, 5x8
  lcdPtr->command(0x0C); // Display ON, cursor OFF
  lcdPtr->command(0x06); // Entry mode increment
  lcdPtr->backlight();
  lastLcdLine0 = "";
  lastLcdLine1 = "";
}

void initLcdSafe() {
  if (!lcdPtr) return;
  lcdPtr->init(); // Inisialisasi state internal library 1x
  Wire.begin(PIN_I2C_SDA, PIN_I2C_SCL);
  Wire.setClock(activeI2cFreq);
  Wire.setTimeOut(150);
  delay(20);
  hardResyncLcd4Bit();
  lcdPtr->command(0x28); // 4-bit, 2-line, 5x8
  lcdPtr->command(0x0C); // Display ON, cursor OFF
  lcdPtr->command(0x06); // Entry mode increment
  lcdPtr->backlight();
  lcdPtr->clear();
  lastLcdLine0 = "";
  lastLcdLine1 = "";
  delay(20);
}

// ============================================================================
// SETUP & LOOP
// ============================================================================
void setup() {
  // Amankan pin boot & nonaktifkan brownout detector agar tidak boot-loop saat startup
  WRITE_PERI_REG(RTC_CNTL_BROWN_OUT_REG, 0);
  pinMode(PIN_BUZZER, OUTPUT);
  digitalWrite(PIN_BUZZER, LOW);
  pinMode(PIN_LED_R, OUTPUT);
  pinMode(PIN_LED_G, OUTPUT);
  pinMode(PIN_LED_B, OUTPUT);
  digitalWrite(PIN_LED_R, LOW);
  digitalWrite(PIN_LED_G, LOW);
  digitalWrite(PIN_LED_B, LOW);

  Serial.begin(115200);
  delay(50);
  Serial.printf("[BOOT] Reset reason: %d\n", static_cast<int>(esp_reset_reason()));

  pinMode(PIN_BOOT_BTN, INPUT_PULLUP);
  pinMode(PIN_BAT_ADC, INPUT);

  // Jeda stabilisasi daya baterai & step-down LM2596 sebelum inisialisasi I2C LCD
  delay(1500);

  Wire.begin(PIN_I2C_SDA, PIN_I2C_SCL);
  const uint32_t i2cFreqs[] = {20000, 40000, 100000};
  uint8_t lcdAddr = 0x27;
  bool found0x27 = false;
  bool found0x3F = false;
  uint8_t fallbackAddr = 0;
  uint8_t i2cCount = 0;

  for (int attempt = 0; attempt < 3 && i2cCount == 0; attempt++) {
    if (attempt > 0) delay(250);
    for (int fIdx = 0; fIdx < 3; fIdx++) {
      Wire.setClock(i2cFreqs[fIdx]);
      Wire.setTimeOut(150);
      delay(20);
      Serial.printf("[I2C] Memindai perangkat I2C (%lu Hz): ", static_cast<unsigned long>(i2cFreqs[fIdx]));
      for (uint8_t addr = 1; addr < 127; addr++) {
        Wire.beginTransmission(addr);
        if (Wire.endTransmission() == 0) {
          Serial.printf("0x%02X ", addr);
          i2cCount++;
          if (addr == 0x27) found0x27 = true;
          else if (addr == 0x3F) found0x3F = true;
          else if (fallbackAddr == 0 && ((addr >= 0x20 && addr <= 0x27) || (addr >= 0x38 && addr <= 0x3F))) {
            fallbackAddr = addr;
          }
        }
      }
      Serial.println();
      if (i2cCount > 0) {
        activeI2cFreq = i2cFreqs[fIdx];
        break;
      }
    }
  }

  if (i2cCount == 0) {
    Serial.println("[I2C] PERINGATAN: Tidak ada perangkat I2C terdeteksi! Cek VCC=5V, GND, SDA=21, SCL=22.");
  }

  if (found0x27) {
    lcdAddr = 0x27;
  } else if (found0x3F) {
    lcdAddr = 0x3F;
  } else if (fallbackAddr != 0) {
    lcdAddr = fallbackAddr;
  }
  activeLcdAddr = lcdAddr;
  Serial.printf("[LCD] Menggunakan alamat I2C: 0x%02X\n", activeLcdAddr);

  lcdPtr = new LiquidCrystal_I2C(activeLcdAddr, 16, 2);
  initLcdSafe();

  // Tahap 1: Layar Selamat Datang Instan (2 detik) + progres booting
  printLcdLine(0, "Selamat Datang");
  printLcdLine(1, "di ICE-TEMBOX");
  setRgbColor(0, 1, 0);
  digitalWrite(PIN_BUZZER, HIGH);
  delay(80);
  digitalWrite(PIN_BUZZER, LOW);
  delay(1920);
  setRgbColor(0, 0, 0);

  printLcdLine(0, "ICE-TEMBOX v2.0");
  printLcdLine(1, "Menyiapkan...");

  initDeviceIdentity();
  sensors.begin();
  sensors.setResolution(12);
  uint8_t dsCount = sensors.getDeviceCount();
  Serial.printf("[DS18B20] Jumlah sensor terdeteksi: %u\n", dsCount);
  if (dsCount == 0) {
    Serial.println("[DS18B20] Peringatan: Sensor belum terdeteksi di GPIO 4 (cek pull-up 4.7kOhm ke 3V3).");
  }
  initRtc();
  initMicroSd();

  // Tahap 2: Koneksi Wi-Fi & Panduan Setup Otomatis
  connectWiFi();
  initLcdSafe();

  readTemperatureSensor();
  readBatterySensor();

  // Tahap 3: Sinkronisasi Waktu NTP & Validasi Status HMAC
  if (WiFi.status() == WL_CONNECTED) {
    printLcdLine(0, "Wi-Fi Terhubung");
    printLcdLine(1, "Sinkron Waktu...");
    syncNtpAndRtc();

    printLcdLine(0, "Wi-Fi Terhubung");
    printLcdLine(1, "Validasi HMAC...");
    if (savedHmacSecret.length() > 0) {
      sendTelemetryPayload(currentTemp, getIsoTimestamp(), insulationStatus, false);
    }

    if (savedHmacSecret.length() == 0) {
      sendPairingHandshake();
    }
  }

  initMqtt();
  delay(150);
  renderLcdPage();

  lastSensorReadMs    = millis();
  lastLcdSwitchMs     = millis();
  lastTelemetryMs     = millis();
  lastLcdHardResyncMs = millis();
  bootLoopStartMs     = millis();
}

void loop() {
  unsigned long now = millis();

  // 0. Auto-recovery LCD 1x setelah 5 detik masuk loop() (setelah lonjakan arus awal Wi-Fi/MQTT reda)
  if (!lcdPostBootResyncDone && (now - bootLoopStartMs >= 5000)) {
    lcdPostBootResyncDone = true;
    initLcdSafe();
    renderLcdPage();
  }

  // 1. Cek tombol BOOT (GPIO 0) ditahan 5 detik untuk reset Wi-Fi
  handleBootResetButton(now);

  // 2. Rotasi PIN otomatis tiap 5 menit & polling claim-status tiap 4 detik jika belum paired
  rotatePairingPinIfNeeded();
  if (!isPaired && WiFi.status() == WL_CONNECTED && (now - lastClaimPollMs >= CLAIM_POLL_INTERVAL_MS)) {
    lastClaimPollMs = now;
    pollClaimStatus();
  }

  // 3. Update indikator LED RGB & Buzzer fisik sesuai status
  updateRgbIndicator(now);
  updateBuzzerIndicator(now);

  // 3b. Auto-reconnect Wi-Fi, NTP sync & Auto-retry MicroSD tiap 30 detik secara non-blocking
  if (now - lastWifiReconnectMs >= RECONNECT_RETRY_INTERVAL_MS) {
    lastWifiReconnectMs = now;
    if (WiFi.status() != WL_CONNECTED) {
      Serial.println("[WiFi] Terputus, mencoba reconnect otomatis...");
      WiFi.reconnect();
    } else if (!ntpSynced) {
      syncNtpAndRtc();
    }
  }

  if (!sdReady && (now - lastSdRetryMs >= RECONNECT_RETRY_INTERVAL_MS)) {
    lastSdRetryMs = now;
    Serial.println("[SD] Mencoba inisialisasi ulang MicroSD...");
    initMicroSd();
  }

  // 3. Baca sensor suhu DS18B20 & baterai 2S tiap 2 detik
  if (now - lastSensorReadMs >= SENSOR_READ_INTERVAL_MS) {
    lastSensorReadMs = now;
    readTemperatureSensor();
    readBatterySensor();
  }

  // 4. Pergantian layar LCD 16x2 setiap 4 detik tanpa delay() blocking (2 halaman)
  if (now - lastLcdSwitchMs >= LCD_SWITCH_INTERVAL_MS) {
    lastLcdSwitchMs = now;
    lcdPage = (lcdPage + 1) % 2;
    renderLcdPage();
  }

  // 4a. Fast-resync 4-bit LCD setiap 30 detik (<30 ms, non-blocking) agar bebas karakter acak
  if (lcdPtr && (now - lastLcdHardResyncMs >= LCD_HARD_RESYNC_INTERVAL_MS)) {
    lastLcdHardResyncMs = now;
    fastResyncLcd4Bit();
    renderLcdPage();
  }

  // 4b. Heartbeat MQTT status setiap 10 detik (QoS 1, retain=true)
  if (mqttConnected && (now - lastHeartbeatMs >= HEARTBEAT_INTERVAL_MS)) {
    lastHeartbeatMs = now;
    String hbPayload = "{\"online\":true,\"rssi\":" + String(WiFi.RSSI()) + "}";
    esp_mqtt_client_publish(mqttClient, mqttStatusTopic.c_str(), hbPayload.c_str(), hbPayload.length(), 1, 1);
  }

  // 5. Setiap 3 detik: catat ke MicroSD & kirim dual-mode (MQTT QoS 1 + HTTPS) atau antre ke /queue.jsonl
  if (now - lastTelemetryMs >= TELEMETRY_INTERVAL_MS) {
    lastTelemetryMs = now;
    String ts = getIsoTimestamp();
    bool wifiOnline = (WiFi.status() == WL_CONNECTED);

    if (!sensorValid) {
      Serial.println("[SENSOR] Peringatan: DS18B20 tidak terbaca (-127 C), tetap kirim status ke server...");
    }

    appendCsvLog(ts, currentTemp, insulationStatus, wifiOnline);

    bool timeOk = isSystemTimeValid();
    bool mqttSent = false;
    bool httpSent = false;
    if (wifiOnline && timeOk) {
      if (mqttConnected) {
        String liveJson = buildTelemetryJson(currentTemp, ts, insulationStatus, false);
        mqttSent = mqttPublishWithAck(mqttTelemetryTopic, liveJson, 1, 0);
        if (mqttSent && insulationStatus == "BAHAYA") {
          mqttPublishWithAck(mqttAlertTopic, liveJson, 1, 0);
        }
      }
      // Saat MQTT aktif, sinkronkan HTTPS ke DB tiap 15 detik agar TLS tidak membebani Wi-Fi tiap 3 detik
      if (!mqttConnected || (now - lastHttpsSyncMs >= HTTPS_SYNC_INTERVAL_MS)) {
        lastHttpsSyncMs = now;
        httpSent = sendTelemetryPayload(currentTemp, ts, insulationStatus, false);
      }
    } else if (wifiOnline && !timeOk) {
      Serial.println("[NTP] Menunggu waktu valid sebelum kirim ke server, data disimpan ke /queue.jsonl...");
    }

    bool sent = mqttSent || httpSent;
    if (sent) {
      syncJsonlQueue();
      syncOfflineQueue();
    } else {
      String queuedJson = buildTelemetryJson(currentTemp, ts, insulationStatus, true);
      enqueueJsonlLog(queuedJson);
    }
  }
}

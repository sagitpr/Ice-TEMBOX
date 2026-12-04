<div align="center">
  <img src="apps/web/public/LogoTembox-Horizontal.png" alt="Ice-TEMBOX Logo" width="340" />

  <h3>Smart Maritime Cold-Chain IoT & Real-Time Temperature Monitoring</h3>

  <p>
    Sistem pemantauan suhu palka dan coolbox kapal nelayan berbasis <strong>ESP32</strong>, <strong>MQTT</strong>, dan <strong>Next.js + Supabase</strong> untuk menjaga kualitas es dan kesegaran hasil tangkapan hingga Tempat Pelelangan Ikan (TPI).
  </p>

  <p>
    <a href="https://www.ice-tembox.web.id">
      <img src="https://img.shields.io/badge/Live%20App-ice--tembox.web.id-0ea5e9?style=for-the-badge&logo=vercel&logoColor=white" alt="Live App" />
    </a>
    <img src="https://img.shields.io/badge/Hardware-ESP32%20DevKit-e7352c?style=for-the-badge&logo=espressif&logoColor=white" alt="ESP32" />
    <img src="https://img.shields.io/badge/Frontend-Next.js%2015-000000?style=for-the-badge&logo=nextdotjs&logoColor=white" alt="Next.js 15" />
    <img src="https://img.shields.io/badge/Database-Supabase-3ecf8e?style=for-the-badge&logo=supabase&logoColor=white" alt="Supabase" />
    <img src="https://img.shields.io/badge/Protocol-MQTT%20%2B%20HTTPS-660066?style=for-the-badge&logo=eclipse-mosquitto&logoColor=white" alt="MQTT" />
  </p>
</div>

---

## Masalah di Lapangan

Nelayan sering kali baru menyadari es balok di dalam palka telah mencair ketika kapal hampir bersandar. Dampaknya:
- **Penurunan Mutu & Risiko Histamin:** Ikan cepat hangat dan memicu pembentukan racun histamin.
- **Harga Jual Anjlok di TPI:** Kualitas tangkapan dinilai rendah saat pelelangan.
- **Pemborosan Energi Pendingin:** ABK harus berulang kali membuka tutup palka untuk memeriksa kondisi es, sehingga udara dingin keluar.

**Ice-TEMBOX** memantau suhu palka secara otomatis, real-time, dan tahan kondisi tanpa sinyal di tengah laut tanpa perlu membongkar palka secara manual.

---

## Fitur Utama

- **Auto-Provisioning & Keamanan HMAC-SHA256:**
  - Perangkat baru otomatis melakukan handshake (`POST /api/devices/handshake`) dan menampilkan `Device ID` (`TBX-XXXXXX`) beserta `PIN` 6 digit di LCD 16x2.
  - Setelah diklaim dari dashboard web, `hmac_secret` disimpan permanen di NVS ESP32 (`Preferences` namespace `tembox_auth`) untuk menandatangani setiap payload telemetri.
- **Dual-Mode Telemetri & Offline Logging (MicroSD):**
  - Pengiriman data real-time melalui **MQTT** (QoS 1 + Last Will & Testament) dan sinkronisasi **HTTPS** ke database.
  - Saat sinyal di laut terputus, data tetap dicatat ke MicroSD (`/tembox_log.csv` & `/queue.jsonl`) dengan stempel waktu **RTC DS1302** yang terkalibrasi NTP (`WIB / UTC+7`), lalu otomatis disinkronkan saat online kembali.
- **Klasifikasi Cold-Chain Dinamis:**
  - `<= 0.0°C` — **Optimal** (*Beku Padat*)
  - `> 0.0°C s.d. warn_threshold` — **Aman** (*Padat Terjaga*)
  - `> warn_threshold s.d. crit_threshold` — **Waspada** (*Mulai Melunak*)
  - `> crit_threshold` — **Bahaya** (*Mencair Cepat*)
- **Indikator Lapangan & Stabilitas Daya Baterai:**
  - **LCD 16x2 I2C** (`10 kHz` + HD44780 4-bit hard resync) menampilkan panduan setup Wi-Fi, kode pairing, suhu, status, waktu WIB, SD card, dan tegangan baterai Li-Ion 2S.
  - **LED RGB Eksklusif:** Biru (Mode Setup AP), Merah (Bahaya / Sensor Error), Kuning (Waspada), Hijau (Aman).
  - **Buzzer Alarm** dengan fitur *remote mute* & pengaturan ambang batas langsung dari web.

---

## Arsitektur Sistem

```mermaid
flowchart LR
  subgraph Vessel["Unit Palka Kapal (ESP32)"]
    DS["DS18B20 (Suhu)"] --> ESP["ESP32 Firmware"]
    RTC["RTC DS1302"] --> ESP
    BAT["ADC Baterai 2S"] --> ESP
    ESP --> LCD["LCD 16x2 + LED RGB + Buzzer"]
    ESP <--> SD["MicroSD Offline Queue"]
  end

  subgraph Cloud["Cloud & Backend"]
    ESP -- "MQTT QoS 1" --> MQTT["EMQX Broker"]
    ESP -- "HTTPS + HMAC-SHA256" --> API["Next.js API Routes"]
    MQTT --> WEB["Ice-TEMBOX Web App"]
    API <--> DB["Supabase PostgreSQL"]
    DB --> WEB
  end
```

---

## Pemetaan Pin Hardware (ESP32)

| Komponen | Pin ESP32 | Keterangan |
| :--- | :--- | :--- |
| **Sensor Suhu DS18B20** | `GPIO 4` | 1-Wire (dengan resistor pull-up `4.7 kOhm` ke `3V3`) |
| **LCD 16x2 I2C** | `GPIO 21` (SDA), `GPIO 22` (SCL) | Alamat `0x27` / `0x3F`, clock `10 kHz` |
| **Modul MicroSD (VSPI)** | `CS=5`, `SCK=18`, `MISO=19`, `MOSI=23` | Format FAT32 untuk log & antrean offline |
| **Modul RTC DS1302** | `CLK=16`, `DAT=17`, `RST=15` | Penjaga waktu saat offline |
| **LED RGB Status** | `R=27`, `G=13`, `B=26` | Common Cathode (`COMMON_ANODE = false`) |
| **Buzzer Alarm** | `GPIO 2` | Aktif saat suhu melewati batas kritis |
| **Sensor Baterai 2S** | `GPIO 35` (`ADC1_CH7`) | Pembacaan tegangan Li-Ion 2S (`6.4V - 8.4V`) |
| **Tombol Reset Wi-Fi** | `GPIO 0` (`BOOT`) | Tahan 5 detik untuk reset Wi-Fi & NVS pairing |

---

## Struktur Proyek

```text
Ice-TEMBOX/
├── apps/
│   └── web/                  # Next.js 15 App Router, Dashboard, API Routes & UI
├── firmware/
│   └── tembox_esp32/         # Project PlatformIO & sketch Arduino ESP32
│       ├── platformio.ini    # Konfigurasi board esp32dev & library
│       ├── tembox_esp32.ino  # Source utama firmware
│       └── src/main.cpp      # Salinan identik untuk build PlatformIO
├── hardware/                 # Skematik, BOM, dan model 3D casing
├── packages/                 # Shared packages
├── server/                   # Layanan pendukung backend
├── scripts/                  # Utilitas skrip proyek
└── docs/                     # Dokumentasi API, arsitektur, dan panduan pengguna
```

---

## Memulai (Quick Start)

### 1. Menjalankan Web Dashboard (Next.js)

```bash
# Install dependencies dari root workspace
npm install

# Salin konfigurasi environment dan isi kredensial Supabase / MQTT / SMTP
cp apps/web/.env.example apps/web/.env.local

# Jalankan development server
npm run dev
```

### 2. Kompilasi & Upload Firmware (PlatformIO)

```bash
cd firmware/tembox_esp32

# Build firmware
python -m platformio run

# Upload ke board ESP32
python -m platformio run -t upload
```

### 3. Alur Pairing Perangkat Baru

1. Nyalakan perangkat Ice-TEMBOX. LCD akan menampilkan layar sambutan lalu mencoba terhubung ke Wi-Fi.
2. Jika belum ada Wi-Fi tersimpan, LCD menampilkan `Setup Wi-Fi Dulu` / `AP: TEMBOX-SETUP`. Hubungkan ponsel ke Wi-Fi **`TEMBOX-SETUP`** dan buka `192.168.4.1` untuk memilih jaringan Wi-Fi kapal/pelabuhan.
3. Setelah Wi-Fi & waktu NTP tersinkron, LCD menampilkan **`ID: TBX-XXXXXX`** dan **`PIN: XXXXXX`**.
4. Buka halaman **Pengaturan** di dashboard web, klik **Tambah Perangkat**, lalu masukkan `Device ID` dan `PIN` tersebut.
5. Perangkat akan otomatis menerima kunci HMAC, menyimpannya ke NVS, dan langsung masuk ke mode pemantauan suhu real-time.

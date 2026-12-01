import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '../../../../modules/supabase/supabaseAdmin';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface DiagnosticRule {
  errorCode: string;
  symptomTitle: string;
  hardwareComponent: string;
  rootCause: string;
  resolutionSteps: string[];
}

const STATIC_DIAGNOSTIC_KNOWLEDGE: DiagnosticRule[] = [
  {
    errorCode: 'DS18B20_DISCONNECTED',
    symptomTitle: 'Sensor Suhu Menampilkan -127.0°C / Kabel Terputus',
    hardwareComponent: 'DS18B20',
    rootCause: 'Kabel data probe DS18B20 terlepas dari terminal GPIO 4, korosi air garam pada konektor, atau resistor pull-up 4.7kΩ lepas.',
    resolutionSteps: [
      'Periksa sambungan kabel probe sensor suhu pada terminal blok sekrup ESP32 (pin GPIO 4).',
      'Pastikan resistor pull-up 4.7kΩ terpasang kokoh di antara pin DATA dan pin 3.3V.',
      'Bersihkan sisa garam pada ujung konektor dengan cairan contact cleaner atau lap kering.',
      'Ganti probe DS18B20 jika selongsong stainless steel penyok atau kabel tertekan balok es.',
    ],
  },
  {
    errorCode: 'DS18B20_POWER_ON_RESET',
    symptomTitle: 'Sensor Suhu Menampilkan Nilai Konstan +85.0°C',
    hardwareComponent: 'DS18B20',
    rootCause: 'Nilai default reset chip Dallas OneWire terbaca sebelum konversi ADC 12-bit selesai, atau tegangan VCC drop di bawah 3.0V.',
    resolutionSteps: [
      'Pastikan firmware menyisipkan jeda konversi minimal 750ms sebelum membaca register scratchpad.',
      'Periksa voltase baterai ESP32; pastikan catu daya regulator tidak drop saat transmisi data.',
      'Klik tombol "Restart Telemetri" untuk melakukan inisialisasi ulang jalur OneWire.',
    ],
  },
  {
    errorCode: 'SD_CARD_MOUNT_ERROR',
    symptomTitle: 'Modul MicroSD Gagal Mount (Inisialisasi SPI Gagal)',
    hardwareComponent: 'MicroSD',
    rootCause: 'Kartu memori belum diformat ke FAT32 (misal format exFAT/NTFS) atau pin SPI (MISO/MOSI/SCK/CS GPIO 5) terkena karat/embun laut.',
    resolutionSteps: [
      'Keluarkan kartu MicroSD dari modul, bersihkan pelat tembaga dengan kain halus kering.',
      'Format kartu MicroSD di komputer menggunakan sistem FAT32 (Cluster size 32KB).',
      'Gunakan kartu MicroSD kelas industri (Sandisk Industrial Class 10 kapasitas 16GB atau 32GB).',
      'Pasang kembali kartu sampai terdengar bunyi "klik" pengunci pegas.',
    ],
  },
  {
    errorCode: 'RTC_TIME_LOST',
    symptomTitle: 'Jam RTC DS3231 Kembali ke Tahun 2000 / Jam Berantakan',
    hardwareComponent: 'RTC DS3231',
    rootCause: 'Baterai koin CR2032 pada modul DS3231 habis voltasenya (< 2.4V) saat perangkat dimatikan di dermaga.',
    resolutionSteps: [
      'Ganti baterai koin CR2032 pada wadah modul RTC DS3231 dengan baterai lithium 3V baru.',
      'Sambungkan ESP32 ke jaringan seluler/Wi-Fi agar jam tersinkronisasi otomatis via server NTP.',
      'Tekan tombol "Paksa Sync MicroSD & RTC" di web portal untuk menyuntikkan waktu WIB server.',
    ],
  },
  {
    errorCode: 'DEVICE_OFFLINE_OR_UNSYNCED',
    symptomTitle: 'Perangkat Belum Mengirim Telemetri / Gagal Autentikasi HMAC',
    hardwareComponent: 'Wi-Fi / HTTPS Telemetry',
    rootCause: 'ESP32 belum terhubung ke jaringan Wi-Fi, berada di zona tanpa sinyal laut, atau gagal autentikasi PIN/HMAC-SHA256 saat POST ke /api/telemetry.',
    resolutionSteps: [
      'Pastikan ESP32 terhubung ke Wi-Fi 2.4 GHz (indikator LCD Layar 2 menampilkan ONLINE).',
      'Jika baru saja di-pair atau PIN berubah, pastikan perangkat mengirim payload dengan PIN terbaru atau lakukan Re-Pair.',
      'Jika sedang di tengah laut tanpa sinyal, data tetap aman tercatat di kartu MicroSD dan akan tersinkronisasi otomatis saat kembali online.',
    ],
  },
  {
    errorCode: 'BUZZER_TEMP_ALERT',
    symptomTitle: 'Buzzer Fisik Berbunyi Nyaring di Palka',
    hardwareComponent: 'ESP32',
    rootCause: 'Suhu palka telah melampaui batas kritis yang ditentukan (misal > 4.0°C).',
    resolutionSteps: [
      'Segera buka palka dan periksa kondisi tumpukan es yang menyelimuti ikan hasil tangkapan.',
      'Tambahkan es curai atau es balok baru untuk menurunkan suhu ruang palka kembali di bawah 2.0°C.',
      'Jika perlu membisukan alarm saat penataan es, nonaktifkan toggle "Buzzer Alarm Fisik" di portal web.',
    ],
  },
];

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const query = typeof body.query === 'string' ? body.query.trim() : '';
    const deviceId = typeof body.device_id === 'string' ? body.device_id.trim() : '';
    let currentTemp = typeof body.current_temp === 'number' ? body.current_temp : null;
    let currentSdStatus = typeof body.sd_status === 'string' ? body.sd_status : null;
    let currentStatus = typeof body.current_status === 'string' ? body.current_status : null;
    let lastSeenAt: string | null = null;
    let latestAuthError: string | null = null;

    const hasSupabase = Boolean(
      process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY
    );

    if (hasSupabase && deviceId) {
      try {
        const admin = getSupabaseAdmin();
        const [{ data: dev }, { data: latestLog }, { data: latestConnErr }] = await Promise.all([
          admin
            .from('devices')
            .select('id, status, last_temperature_c, last_seen_at')
            .eq('id', deviceId)
            .maybeSingle(),
          admin
            .from('telemetry_logs')
            .select('sd_status, temperature_c')
            .eq('device_id', deviceId)
            .order('recorded_at', { ascending: false })
            .limit(1)
            .maybeSingle(),
          admin
            .from('activity_logs')
            .select('title, description, created_at')
            .eq('device_id', deviceId)
            .eq('category', 'Koneksi')
            .eq('status', 'Peringatan')
            .order('created_at', { ascending: false })
            .limit(1)
            .maybeSingle(),
        ]);

        if (dev) {
          lastSeenAt = dev.last_seen_at || null;
          if (dev.last_temperature_c !== null && dev.last_temperature_c !== undefined) {
            currentTemp = Number(dev.last_temperature_c);
          }
          const isRecent = dev.last_seen_at
            ? Date.now() - new Date(dev.last_seen_at).getTime() < 30000
            : false;
          currentStatus = isRecent ? (dev.status === 'warning' ? 'warning' : 'online') : 'offline';
        }

        if (latestLog?.sd_status) {
          currentSdStatus = latestLog.sd_status;
        }

        if (latestConnErr?.description) {
          latestAuthError = `${latestConnErr.title}: ${latestConnErr.description}`;
        }
      } catch {
        // Fallback to request body metrics
      }
    }

    // 1. Automatic Heuristic Problem Detection
    const detectedAnomalies: DiagnosticRule[] = [];

    if (currentStatus === 'offline' || !lastSeenAt) {
      const offlineRule = { ...STATIC_DIAGNOSTIC_KNOWLEDGE[4] };
      if (latestAuthError) {
        offlineRule.rootCause = latestAuthError;
      }
      detectedAnomalies.push(offlineRule);
    }

    if (currentTemp !== null) {
      if (currentTemp <= -120) {
        detectedAnomalies.push(STATIC_DIAGNOSTIC_KNOWLEDGE[0]); // DS18B20_DISCONNECTED
      } else if (currentTemp >= 84 && currentTemp <= 86) {
        detectedAnomalies.push(STATIC_DIAGNOSTIC_KNOWLEDGE[1]); // DS18B20_POWER_ON_RESET
      } else if (currentTemp >= 4.0) {
        detectedAnomalies.push(STATIC_DIAGNOSTIC_KNOWLEDGE[5]); // BUZZER_TEMP_ALERT
      }
    }

    if (currentSdStatus && currentSdStatus !== 'OK' && currentSdStatus !== 'OK_SYNCED') {
      detectedAnomalies.push(STATIC_DIAGNOSTIC_KNOWLEDGE[2]); // SD_CARD_MOUNT_ERROR
    }

    // 2. Query Search: Search through Knowledge Base
    let searchResults: DiagnosticRule[] = [];

    if (query) {
      const q = query.toLowerCase();
      searchResults = STATIC_DIAGNOSTIC_KNOWLEDGE.filter((item) => {
        return (
          item.symptomTitle.toLowerCase().includes(q) ||
          item.rootCause.toLowerCase().includes(q) ||
          item.hardwareComponent.toLowerCase().includes(q) ||
          item.errorCode.toLowerCase().includes(q) ||
          item.resolutionSteps.some((step) => step.toLowerCase().includes(q))
        );
      });

      // If no direct keyword match, perform fuzzy token matching
      if (searchResults.length === 0) {
        const tokens: string[] = q.split(/\s+/).filter((t: string) => t.length > 2);
        searchResults = STATIC_DIAGNOSTIC_KNOWLEDGE.filter((item) => {
          return tokens.some(
            (tok: string) =>
              item.symptomTitle.toLowerCase().includes(tok) ||
              item.rootCause.toLowerCase().includes(tok) ||
              item.hardwareComponent.toLowerCase().includes(tok)
          );
        });
      }
    }

    let vectorSearched = false;
    if (hasSupabase && query) {
      try {
        const admin = getSupabaseAdmin();
        const { data: sopHits } = await admin
          .from('field_diagnostics_sop')
          .select('id, symptom_title, error_code, hardware_component, root_cause, resolution_steps')
          .ilike('symptom_title', `%${query}%`)
          .limit(3);

        if (sopHits && sopHits.length > 0) {
          vectorSearched = true;
          sopHits.forEach((hit: {
            error_code?: string;
            symptom_title: string;
            hardware_component: string;
            root_cause: string;
            resolution_steps?: string[];
          }) => {
            if (!searchResults.some((r) => r.errorCode === hit.error_code)) {
              searchResults.push({
                errorCode: hit.error_code || 'SOP_DIAG',
                symptomTitle: hit.symptom_title,
                hardwareComponent: hit.hardware_component,
                rootCause: hit.root_cause,
                resolutionSteps: hit.resolution_steps || [],
              });
            }
          });
        }
      } catch (err) {
        // Fallback gracefully to static rule base
      }
    }

    return NextResponse.json({
      success: true,
      hasAnomalies: detectedAnomalies.length > 0,
      detectedAnomalies,
      searchResults: searchResults.length > 0 ? searchResults : detectedAnomalies.length > 0 ? [] : STATIC_DIAGNOSTIC_KNOWLEDGE.slice(0, 3),
      allTopicsCount: STATIC_DIAGNOSTIC_KNOWLEDGE.length,
      vectorSearched,
    });
  } catch (error) {
    return NextResponse.json(
      { success: false, error: (error as Error).message },
      { status: 500 }
    );
  }
}

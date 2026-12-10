import { NextResponse } from 'next/server';
import crypto from 'crypto';
import { getSupabaseAdmin } from '../../../modules/supabase/supabaseAdmin';
import { requireServerAuth, verifyServerSession } from '../../../modules/auth/serverAuth';
import { sendCriticalThermalAlertEmail } from '../../../modules/email/email.service';
import { decryptDeviceSecret } from '../../../modules/auth/deviceCrypto';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const SAFE_CODE_REGEX = /^[A-Za-z0-9_-]{1,64}$/;

function hashSha256(text: string): string {
  return crypto.createHash('sha256').update(text.trim()).digest('hex');
}

function deriveHmacSecret(deviceId: string): string {
  const masterKey = process.env.IOT_HMAC_MASTER_KEY || process.env.JWT_SECRET;
  if (!masterKey) {
    throw new Error('FATAL: IOT_HMAC_MASTER_KEY atau JWT_SECRET belum dikonfigurasi.');
  }
  return crypto.createHmac('sha256', masterKey).update(deviceId.trim().toUpperCase()).digest('hex');
}

async function logActivityIfNotSpam(params: {
  admin: ReturnType<typeof getSupabaseAdmin>;
  userId: string;
  deviceId: string;
  deviceCode: string;
  category: string;
  title: string;
  description: string;
  status: string;
  metadata?: Record<string, unknown>;
  alsoNotify?: {
    severity: 'warning' | 'critical' | 'info';
    triggerValue?: string;
    actionType?: string;
    channelSent?: string;
  };
}) {
  const fiveMinutesAgo = new Date(Date.now() - 5 * 60 * 1000).toISOString();
  const { data: recent } = await params.admin
    .from('activity_logs')
    .select('id')
    .eq('device_id', params.deviceId)
    .eq('title', params.title)
    .gte('created_at', fiveMinutesAgo)
    .limit(1);

  if (recent && recent.length > 0) {
    return;
  }

  await params.admin.from('activity_logs').insert({
    user_id: params.userId,
    device_id: params.deviceId,
    device_code: params.deviceCode,
    category: params.category,
    title: params.title,
    description: params.description,
    source: 'ESP32',
    status: params.status,
    metadata: params.metadata || {},
  });

  if (params.alsoNotify) {
    await params.admin.from('notifications').insert({
      user_id: params.userId,
      device_id: params.deviceId,
      device_name: params.deviceCode,
      title: params.title,
      message: params.description,
      severity: params.alsoNotify.severity,
      category: 'warning',
      trigger_value: params.alsoNotify.triggerValue || null,
      action_type: params.alsoNotify.actionType || 'view_diagnostics',
      channel_sent: params.alsoNotify.channelSent || 'Dashboard Only',
      is_read: false,
    });
  }
}

export async function POST(request: Request) {
  try {
    const rawBodyText = await request.text();
    let body: Record<string, unknown> = {};
    try {
      body = JSON.parse(rawBodyText);
    } catch {
      return NextResponse.json(
        { success: false, error: 'Payload bukan format JSON yang valid.' },
        { status: 400 }
      );
    }

    const deviceCode = typeof body.device_code === 'string' && body.device_code.trim()
      ? body.device_code.trim().toUpperCase()
      : typeof body.device_id === 'string' && body.device_id.trim()
        ? body.device_id.trim().toUpperCase()
        : '';

    if (!deviceCode || !SAFE_CODE_REGEX.test(deviceCode)) {
      return NextResponse.json(
        { success: false, error: 'device_code atau device_id valid wajib disertakan.' },
        { status: 400 }
      );
    }

    const hasSupabase = Boolean(
      process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY
    );

    const admin = hasSupabase ? getSupabaseAdmin() : null;

    // Look up device first so we can verify PIN/HMAC and log auth errors
    let device: Record<string, any> | null = null;
    if (admin) {
      const { data: devWithMute, error: devErr } = await admin
        .from('devices')
        .select('id, user_id, device_code, device_name, status, is_paired, pairing_pin_hash, pin_expires_at, hmac_secret_hash, warn_threshold, crit_threshold, buzzer_enabled, buzzer_muted')
        .eq('device_code', deviceCode)
        .maybeSingle();

      if (devErr) {
        // Fallback if buzzer_muted column is not yet migrated
        const { data: devFallback } = await admin
          .from('devices')
          .select('id, user_id, device_code, device_name, status, is_paired, pairing_pin_hash, pin_expires_at, hmac_secret_hash, warn_threshold, crit_threshold, buzzer_enabled')
          .eq('device_code', deviceCode)
          .maybeSingle();
        device = devFallback;
      } else {
        device = devWithMute;
      }
    }

    // 1. Zero-Trust Authentication: HMAC-SHA256, Webhook Secret, Initial PIN Auto-Provisioning, or User Session
    const signatureHeader =
      request.headers.get('x-device-signature') ||
      request.headers.get('x-tembox-signature') ||
      (body.signature as string | undefined);
    const webhookSecretEnv = process.env.MQTT_WEBHOOK_SECRET?.trim();
    const incomingWebhookSecret = request.headers.get('x-webhook-secret') || '';
    const incomingPin = typeof body.pairing_pin === 'string'
      ? body.pairing_pin.trim()
      : typeof body.pairing_pin === 'number'
        ? String(body.pairing_pin)
        : '';
    const rtcTimestampHeader =
      request.headers.get('x-device-timestamp') ||
      request.headers.get('x-tembox-timestamp') ||
      (body.device_timestamp as string | undefined);

    let isAuthorizedDevice = false;
    let authenticatedOwnerId: string | null = null;
    let provisionedHmacSecret: string | null = null;
    let authFailureReason = 'Unauthorized: Diperlukan signature HMAC-SHA256 perangkat atau sesi login yang sah.';

    // If device is explicitly unpaired/deleted in DB, return 401 { is_paired: false } so ESP32 resets NVS
    if (admin && (!device || device.is_paired === false)) {
      if (signatureHeader || incomingPin) {
        return NextResponse.json(
          {
            success: false,
            is_paired: false,
            error: 'Perangkat belum ter-pairing atau telah dihapus dari akun.',
          },
          { status: 401 }
        );
      }
    }

    if (signatureHeader) {
      const decryptedSecret = decryptDeviceSecret(device?.hmac_secret_hash);
      const candidateSecrets = [decryptedSecret, deriveHmacSecret(deviceCode)].filter(
        (s): s is string => Boolean(s)
      );

      const sigBuf = Buffer.from(signatureHeader.trim(), 'hex');
      let matchedSig = false;
      for (const secret of candidateSecrets) {
        const computedSig = crypto.createHmac('sha256', secret).update(rawBodyText).digest('hex');
        const compBuf = Buffer.from(computedSig, 'hex');
        if (sigBuf.length === compBuf.length && crypto.timingSafeEqual(sigBuf, compBuf)) {
          matchedSig = true;
          break;
        }
      }

      if (!matchedSig) {
        authFailureReason = 'Signature HMAC-SHA256 tidak valid atau kunci pairing tidak cocok.';
        if (admin && device) {
          await logActivityIfNotSpam({
            admin,
            userId: device.user_id,
            deviceId: device.id,
            deviceCode,
            category: 'Koneksi',
            title: 'Gagal Autentikasi HMAC Perangkat',
            description: authFailureReason,
            status: 'Peringatan',
          });
        }
        return NextResponse.json(
          { success: false, is_paired: Boolean(device?.is_paired), error: authFailureReason },
          { status: 401 }
        );
      }
      isAuthorizedDevice = true;
    } else if (webhookSecretEnv && incomingWebhookSecret && incomingWebhookSecret === webhookSecretEnv) {
      isAuthorizedDevice = true;
    } else if (device && incomingPin && /^\d{6}$/.test(incomingPin) && device.pairing_pin_hash) {
      // Auto-provisioning fallback: verify 6-digit pairing_pin from LCD 1602
      const incomingPinHash = hashSha256(incomingPin);
      const pinBuf = Buffer.from(incomingPinHash, 'hex');
      const storedBuf = Buffer.from(device.pairing_pin_hash, 'hex');
      const isPinNotExpired = !device.pin_expires_at || Date.now() <= new Date(device.pin_expires_at).getTime();

      if (pinBuf.length === storedBuf.length && crypto.timingSafeEqual(pinBuf, storedBuf) && isPinNotExpired) {
        isAuthorizedDevice = true;
        provisionedHmacSecret = deriveHmacSecret(deviceCode);
      } else {
        authFailureReason = isPinNotExpired
          ? 'PIN pairing dari ESP32 tidak cocok dengan database.'
          : 'PIN pairing pada perangkat sudah kedaluwarsa. Lakukan Re-Pair dari dashboard.';
      }
    } else {
      const session = await verifyServerSession(request);
      if (session.authenticated && session.user) {
        authenticatedOwnerId = session.user.id;
      }
    }

    if (!isAuthorizedDevice && !authenticatedOwnerId) {
      if (admin && device) {
        await logActivityIfNotSpam({
          admin,
          userId: device.user_id,
          deviceId: device.id,
          deviceCode,
          category: 'Koneksi',
          title: 'Gagal Autentikasi Perangkat (401)',
          description: authFailureReason,
          status: 'Peringatan',
        });
      }
      return NextResponse.json({ success: false, error: authFailureReason }, { status: 401 });
    }

    if (rtcTimestampHeader) {
      const rtcTime = new Date(rtcTimestampHeader).getTime();
      if (isNaN(rtcTime)) {
        return NextResponse.json(
          { success: false, error: 'Timestamp RTC tidak valid.' },
          { status: 400 }
        );
      }
      const diffHours = Math.abs(Date.now() - rtcTime) / (1000 * 60 * 60);
      if (diffHours > 720 && !body.is_offline_sync) {
        return NextResponse.json(
          { success: false, error: 'Timestamp RTC melebihi toleransi drift waktu sistem.' },
          { status: 400 }
        );
      }
    }

    const tempRaw = body.temperature_c ?? body.temperature ?? body.temp;
    const temperatureC = typeof tempRaw === 'number'
      ? Number(tempRaw.toFixed(2))
      : parseFloat(String(tempRaw || '0')) || 0;

    const humidityPct = body.humidity_pct !== undefined ? Number(body.humidity_pct) : null;
    const batteryPct = body.battery_pct !== undefined ? Number(body.battery_pct) : null;
    const signalRssi = body.signal_rssi !== undefined
      ? Number(body.signal_rssi)
      : body.rssi !== undefined
        ? Number(body.rssi)
        : -65;
    const pingMs = body.ping_ms !== undefined ? Number(body.ping_ms) : null;
    const sdStatus = typeof body.sd_status === 'string' ? body.sd_status.trim() : 'OK';
    const offlineQueueCount = typeof body.offline_queue_count === 'number' ? body.offline_queue_count : 0;
    const isOfflineSync = Boolean(body.is_offline_sync);
    const recordedAt = body.recorded_at ? new Date(String(body.recorded_at)).toISOString() : new Date().toISOString();
    const deviceTimestamp = rtcTimestampHeader ? new Date(rtcTimestampHeader).toISOString() : recordedAt;

    if (!device) {
      return NextResponse.json(
        { success: false, error: `Perangkat ${deviceCode} belum terdaftar. Silakan lakukan pairing terlebih dahulu.` },
        { status: 404 }
      );
    }

    if (authenticatedOwnerId && device.user_id !== authenticatedOwnerId) {
      return NextResponse.json(
        { success: false, error: 'Forbidden: Anda tidak memiliki akses ke perangkat ini.' },
        { status: 403 }
      );
    }

    let savedRecord = null;
    let dbStatus = 'unconfigured';
    const warnThreshold = Number(device.warn_threshold ?? 2.0);
    const critThreshold = Number(device.crit_threshold ?? 4.0);
    const buzzerEnabled = device.buzzer_enabled !== undefined ? Boolean(device.buzzer_enabled) : true;
    let effectiveBuzzerMuted = Boolean(device.buzzer_muted ?? false);

    if (admin && device) {
      const isSensorError = temperatureC <= -120 || String(body.status || '').toUpperCase() === 'ERR';
      const isCriticalDanger = !isSensorError && temperatureC > critThreshold;
      const isMicroSdError = sdStatus === 'NO_SD' || sdStatus === 'ERROR';
      const nextStatus: 'online' | 'warning' = isSensorError || temperatureC > warnThreshold ? 'warning' : 'online';

      // Auto-unmute buzzer if temperature returns to safe level
      if (!isSensorError && !isCriticalDanger && effectiveBuzzerMuted) {
        effectiveBuzzerMuted = false;
      }

      const deviceUpdatePayload: Record<string, unknown> = {
        status: nextStatus,
        connection_status: 'online',
        is_paired: true,
        last_temperature_c: temperatureC,
        last_seen_at: new Date().toISOString(),
        ...(device.buzzer_muted !== undefined ? { buzzer_muted: effectiveBuzzerMuted } : {}),
      };

      if (provisionedHmacSecret) {
        const secretHash = hashSha256(provisionedHmacSecret);
        deviceUpdatePayload.hmac_secret_hash = secretHash;
        deviceUpdatePayload.mqtt_token_hash = secretHash;
      }

      await admin
        .from('devices')
        .update(deviceUpdatePayload)
        .eq('id', device.id);

      const logPayloadWithExtensions: Record<string, unknown> = {
        device_id: device.id,
        temperature_c: temperatureC,
        humidity_pct: humidityPct,
        battery_pct: batteryPct,
        signal_rssi: signalRssi,
        ping_ms: pingMs,
        sd_status: sdStatus,
        offline_queue_count: offlineQueueCount,
        device_timestamp: deviceTimestamp,
        is_offline_sync: isOfflineSync,
        recorded_at: recordedAt,
      };

      const { data: inserted, error: insertErr } = await admin
        .from('telemetry_logs')
        .insert(logPayloadWithExtensions)
        .select()
        .maybeSingle();

      if (insertErr) {
        const basePayload = {
          device_id: device.id,
          temperature_c: temperatureC,
          humidity_pct: humidityPct,
          battery_pct: batteryPct,
          signal_rssi: signalRssi,
          is_offline_sync: isOfflineSync,
          recorded_at: recordedAt,
        };
        const { data: baseInserted } = await admin
          .from('telemetry_logs')
          .insert(basePayload)
          .select()
          .maybeSingle();
        savedRecord = baseInserted;
      } else {
        savedRecord = inserted;
      }

      // Critical Thermal Danger (> crit_threshold): notify + dispatch real alert email
      if (isCriticalDanger) {
        const fiveMinutesAgo = new Date(Date.now() - 5 * 60 * 1000).toISOString();
        const critTitle = 'Peringatan Bahaya: Suhu Palka Melewati Batas Kritis';
        const { data: recentCrit } = await admin
          .from('activity_logs')
          .select('id')
          .eq('device_id', device.id)
          .eq('title', critTitle)
          .gte('created_at', fiveMinutesAgo)
          .limit(1);

        if (!recentCrit || recentCrit.length === 0) {
          let channelSent = 'Dashboard Only (Email belum dikonfigurasi)';
          const { data: ownerProfile } = await admin
            .from('profiles')
            .select('email, full_name')
            .eq('id', device.user_id)
            .maybeSingle();

          if (ownerProfile?.email) {
            const emailRes = await sendCriticalThermalAlertEmail({
              toEmail: ownerProfile.email,
              recipientName: ownerProfile.full_name,
              deviceName: String(device.device_name || deviceCode),
              deviceCode,
              temperatureC,
              critThreshold,
            });
            channelSent = emailRes.channel;
          }

          await logActivityIfNotSpam({
            admin,
            userId: device.user_id,
            deviceId: device.id,
            deviceCode,
            category: 'Peringatan',
            title: critTitle,
            description: `Suhu pada ${device.device_name || deviceCode} mencapai ${temperatureC.toFixed(1)}°C (melewati batas kritis ${critThreshold.toFixed(1)}°C). Segera periksa kondisi es palka.`,
            status: 'Peringatan',
            metadata: { temperature_c: temperatureC, crit_threshold: critThreshold, channel_sent: channelSent },
            alsoNotify: {
              severity: 'critical',
              triggerValue: `${temperatureC.toFixed(1)}°C`,
              actionType: 'mute_buzzer',
              channelSent,
            },
          });
        }
      } else if (!isSensorError && temperatureC > warnThreshold && temperatureC <= critThreshold) {
        await logActivityIfNotSpam({
          admin,
          userId: device.user_id,
          deviceId: device.id,
          deviceCode,
          category: 'Peringatan',
          title: 'Peringatan Waspada: Suhu Palka Mendekati Batas',
          description: `Suhu pada ${device.device_name || deviceCode} mencapai ${temperatureC.toFixed(1)}°C (melewati batas waspada ${warnThreshold.toFixed(1)}°C).`,
          status: 'Waspada',
          metadata: { temperature_c: temperatureC, warn_threshold: warnThreshold },
          alsoNotify: {
            severity: 'warning',
            triggerValue: `${temperatureC.toFixed(1)}°C`,
            actionType: 'view_diagnostics',
            channelSent: 'Dashboard Only',
          },
        });
      }

      // Hardware error tracking with 5-minute anti-spam deduplication
      if (isSensorError) {
        await logActivityIfNotSpam({
          admin,
          userId: device.user_id,
          deviceId: device.id,
          deviceCode,
          category: 'Peringatan',
          title: 'Sensor Suhu DS18B20 Error (-127°C)',
          description: `Sensor suhu DS18B20 pada ${deviceCode} tidak terbaca (${temperatureC}°C). Periksa kabel DATA di pin GPIO 4 (D4) dan resistor pull-up 4.7kΩ.`,
          status: 'Peringatan',
          metadata: { temperature_c: temperatureC, sd_status: sdStatus },
          alsoNotify: {
            severity: 'warning',
            triggerValue: `${temperatureC}°C`,
            actionType: 'view_diagnostics',
            channelSent: 'Dashboard Only',
          },
        });
      }

      if (isMicroSdError) {
        await logActivityIfNotSpam({
          admin,
          userId: device.user_id,
          deviceId: device.id,
          deviceCode,
          category: 'MicroSD Sync',
          title: 'Modul MicroSD Tidak Terdeteksi (NO_SD)',
          description: `Modul MicroSD pada ${deviceCode} gagal mount (${sdStatus}). Periksa pin SPI CS=GPIO 5 (D5), daya VCC 5V, dan pastikan kartu berformat FAT32.`,
          status: 'Peringatan',
          metadata: { sd_status: sdStatus },
        });
      }

      dbStatus = 'persisted';
    }

    return NextResponse.json({
      success: true,
      message: 'Data telemetri berhasil diterima dan diverifikasi.',
      status: 'success',
      dbStatus,
      is_paired: true,
      buzzer_enabled: buzzerEnabled,
      buzzer_muted: effectiveBuzzerMuted,
      mute_buzzer: effectiveBuzzerMuted,
      warn_threshold: warnThreshold,
      crit_threshold: critThreshold,
      ...(provisionedHmacSecret ? { hmac_secret: provisionedHmacSecret } : {}),
      data: {
        deviceCode,
        temperatureC,
        humidityPct,
        signalRssi,
        pingMs,
        sdStatus,
        offlineQueueCount,
        deviceTimestamp,
        recordedAt,
        recordId: savedRecord ? (savedRecord as { id?: number }).id : null,
      },
    });
  } catch (err: unknown) {
    console.error('[Telemetry API Error]:', err);
    const message = err instanceof Error ? err.message : 'Gagal memproses telemetri.';
    return NextResponse.json(
      { success: false, error: message },
      { status: 500 }
    );
  }
}

export async function GET(request: Request) {
  try {
    const authResult = await requireServerAuth(request);
    if (authResult.response) {
      return authResult.response;
    }

    const { searchParams } = new URL(request.url);
    const range = searchParams.get('range') || '';
    const defaultLimit = range === '24h' || range === '7d' || range === '30d' ? 500 : range ? 180 : 30;
    const limit = Math.min(1000, Math.max(5, Number(searchParams.get('limit') || defaultLimit)));
    const deviceCode = (searchParams.get('device_code') || '').trim().toUpperCase();

    // Compute time-range boundaries in WIB (UTC+7)
    const nowMs = Date.now();
    const wibOffsetMs = 7 * 60 * 60 * 1000;
    const wibNow = new Date(nowMs + wibOffsetMs);
    const startOfTodayWibMs =
      Date.UTC(wibNow.getUTCFullYear(), wibNow.getUTCMonth(), wibNow.getUTCDate()) - wibOffsetMs;

    let fromIso: string | null = null;
    let toIso: string | null = null;

    if (range === 'today') {
      fromIso = new Date(startOfTodayWibMs).toISOString();
    } else if (range === 'yesterday') {
      fromIso = new Date(startOfTodayWibMs - 24 * 60 * 60 * 1000).toISOString();
      toIso = new Date(startOfTodayWibMs).toISOString();
    } else if (range === '24h') {
      fromIso = new Date(nowMs - 24 * 60 * 60 * 1000).toISOString();
    } else if (range === '7d') {
      fromIso = new Date(nowMs - 7 * 24 * 60 * 60 * 1000).toISOString();
    } else if (range === '30d') {
      fromIso = new Date(nowMs - 30 * 24 * 60 * 60 * 1000).toISOString();
    }

    const hasSupabase = Boolean(
      process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY
    );

    if (hasSupabase) {
      try {
        const admin = getSupabaseAdmin();
        let devQuery = admin
          .from('devices')
          .select('id, user_id')
          .eq('user_id', authResult.user.id);

        if (deviceCode) {
          devQuery = devQuery.or(`device_code.eq.${deviceCode},serial_number.eq.${deviceCode}`);
        } else {
          devQuery = devQuery.limit(1);
        }

        const { data: device } = await devQuery.maybeSingle();

        if (device) {
          let logsQuery = admin
            .from('telemetry_logs')
            .select('*')
            .eq('device_id', device.id);

          if (fromIso) {
            logsQuery = logsQuery.gte('recorded_at', fromIso);
          }
          if (toIso) {
            logsQuery = logsQuery.lt('recorded_at', toIso);
          }

          const { data: logs } = await logsQuery
            .order('recorded_at', { ascending: false })
            .limit(limit);

          if (logs && logs.length > 0) {
            return NextResponse.json({
              success: true,
              source: 'supabase',
              count: logs.length,
              logs,
            });
          }
        }
      } catch (dbErr) {
        console.warn('[Telemetry GET] Supabase lookup error:', dbErr);
      }
    }

    return NextResponse.json({
      success: true,
      source: 'empty',
      count: 0,
      logs: [],
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Gagal mengambil log telemetri.';
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}

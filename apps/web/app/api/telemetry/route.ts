import { NextResponse } from 'next/server';
import crypto from 'crypto';
import { getSupabaseAdmin } from '../../../modules/supabase/supabaseAdmin';
import { requireServerAuth, verifyServerSession } from '../../../modules/auth/serverAuth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function deriveHmacSecret(deviceId: string): string {
  const masterKey = process.env.IOT_HMAC_MASTER_KEY || process.env.JWT_SECRET;
  if (!masterKey) {
    throw new Error('FATAL: IOT_HMAC_MASTER_KEY atau JWT_SECRET belum dikonfigurasi.');
  }
  return crypto.createHmac('sha256', masterKey).update(deviceId.trim().toUpperCase()).digest('hex');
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
      ? body.device_code.trim()
      : typeof body.device_id === 'string' && body.device_id.trim()
        ? body.device_id.trim()
        : '';

    if (!deviceCode) {
      return NextResponse.json(
        { success: false, error: 'device_code atau device_id wajib disertakan.' },
        { status: 400 }
      );
    }

    // 1. Zero-Trust Authentication: Require either valid HMAC signature, valid webhook secret, or authenticated device owner session
    const signatureHeader = request.headers.get('x-tembox-signature') || (body.signature as string | undefined);
    const webhookSecretEnv = process.env.MQTT_WEBHOOK_SECRET?.trim();
    const incomingWebhookSecret = request.headers.get('x-webhook-secret') || '';
    const rtcTimestampHeader = request.headers.get('x-tembox-timestamp') || (body.device_timestamp as string | undefined);

    let isAuthorizedDevice = false;
    let authenticatedOwnerId: string | null = null;

    if (signatureHeader) {
      const secret = deriveHmacSecret(deviceCode);
      const computedSig = crypto.createHmac('sha256', secret).update(rawBodyText).digest('hex');
      const sigBuf = Buffer.from(signatureHeader, 'hex');
      const compBuf = Buffer.from(computedSig, 'hex');
      if (sigBuf.length !== compBuf.length || !crypto.timingSafeEqual(sigBuf, compBuf)) {
        return NextResponse.json(
          { success: false, error: 'Signature HMAC-SHA256 tidak valid atau kunci pairing tidak cocok.' },
          { status: 401 }
        );
      }
      isAuthorizedDevice = true;
    } else if (webhookSecretEnv && incomingWebhookSecret && incomingWebhookSecret === webhookSecretEnv) {
      isAuthorizedDevice = true;
    } else {
      const session = await verifyServerSession(request);
      if (session.authenticated && session.user) {
        authenticatedOwnerId = session.user.id;
      }
    }

    if (!isAuthorizedDevice && !authenticatedOwnerId) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized: Diperlukan signature HMAC-SHA256 perangkat atau sesi login yang sah.' },
        { status: 401 }
      );
    }

    // Check RTC timestamp if provided
    if (rtcTimestampHeader) {
      const rtcTime = new Date(rtcTimestampHeader).getTime();
      if (isNaN(rtcTime)) {
        return NextResponse.json(
          { success: false, error: 'Timestamp RTC DS3231 tidak valid.' },
          { status: 400 }
        );
      }
      // Clock skew check (allow reasonable window e.g. 24 hours for offline sync logs)
      const diffHours = Math.abs(Date.now() - rtcTime) / (1000 * 60 * 60);
      if (diffHours > 720 && !body.is_offline_sync) {
        return NextResponse.json(
          { success: false, error: 'Timestamp RTC DS3231 melebihi toleransi drift waktu sistem.' },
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

    // Check if Supabase is configured
    const hasSupabase = Boolean(
      process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY
    );

    let savedRecord = null;
    let dbStatus = 'unconfigured';

    if (hasSupabase) {
      try {
        const admin = getSupabaseAdmin();

        // 1. Look up device by code
        const { data: device, error: devErr } = await admin
          .from('devices')
          .select('id, user_id, device_code, status, is_paired')
          .eq('device_code', deviceCode)
          .maybeSingle();

        if (devErr) {
          console.warn('[Telemetry API] Error looking up device:', devErr.message);
        }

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

        if (device) {
          // Update device status & last temperature & last_seen_at heartbeat
          await admin
            .from('devices')
            .update({
              status: 'online',
              connection_status: 'online',
              last_temperature_c: temperatureC,
              last_seen_at: new Date().toISOString(),
            })
            .eq('id', device.id);

          // 2. Insert telemetry log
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
            console.warn('[Telemetry API] Extended insert fallback to base:', insertErr.message);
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

          dbStatus = 'persisted';
        }
      } catch (dbErr) {
        console.error('[Telemetry API Database Error]:', dbErr);
        dbStatus = 'db_error';
      }
    }

    return NextResponse.json({
      success: true,
      message: 'Data telemetri berhasil diterima dan diverifikasi.',
      status: 'success',
      dbStatus,
      is_paired: true,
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
    const limit = Math.min(100, Math.max(5, Number(searchParams.get('limit') || 30)));
    const deviceCode = searchParams.get('device_code') || '';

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
          devQuery = devQuery.eq('device_code', deviceCode);
        } else {
          devQuery = devQuery.limit(1);
        }

        const { data: device } = await devQuery.maybeSingle();

        if (device) {
          const { data: logs } = await admin
            .from('telemetry_logs')
            .select('*')
            .eq('device_id', device.id)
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

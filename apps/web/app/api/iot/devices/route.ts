import { NextResponse } from 'next/server';
import crypto from 'crypto';
import { getSupabaseAdmin } from '../../../../modules/supabase/supabaseAdmin';
import { requireServerAuth } from '../../../../modules/auth/serverAuth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token.trim()).digest('hex');
}

/**
 * GET /api/iot/devices
 * Lists devices safely for the authenticated user ONLY.
 */
export async function GET(request: Request) {
  try {
    const authResult = await requireServerAuth(request);
    if (authResult.response) {
      return authResult.response;
    }

    const hasSupabase = Boolean(
      process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY
    );

    if (!hasSupabase) {
      return NextResponse.json({
        success: true,
        devices: [],
      });
    }

    const { searchParams } = new URL(request.url);
    const filterTarget =
      searchParams.get('device_id')?.trim() || searchParams.get('device_code')?.trim() || '';

    const admin = getSupabaseAdmin();
    let devicesQuery = admin
      .from('devices')
      .select(`
        id,
        device_code,
        device_name,
        serial_number,
        placement,
        status,
        telemetry_interval_sec,
        sd_interval_sec,
        temp_offset,
        warn_threshold,
        crit_threshold,
        buzzer_enabled,
        firmware_esp32,
        firmware_ds18b20,
        last_temperature_c,
        last_seen_at,
        is_paired
      `)
      .eq('user_id', authResult.user.id)
      .eq('is_paired', true)
      .order('last_seen_at', { ascending: false, nullsFirst: false });

    if (filterTarget) {
      devicesQuery = devicesQuery.or(
        `id.eq.${filterTarget},device_code.eq.${filterTarget},serial_number.eq.${filterTarget}`
      );
    }

    const { data: devices, error } = await devicesQuery;

    if (error) {
      return NextResponse.json(
        { success: false, error: error.message },
        { status: 500 }
      );
    }

    // Fetch latest telemetry metadata (ping_ms, signal_rssi, sd_status, offline_queue_count) per device
    const deviceIds = (devices || []).map((d) => d.id);
    const latestMetaMap = new Map<
      string,
      { pingMs: number | null; rssi: number | null; sdStatus: string | null; offlineQueueCount: number }
    >();
    if (deviceIds.length > 0) {
      const { data: recentLogs } = await admin
        .from('telemetry_logs')
        .select('device_id, ping_ms, signal_rssi, sd_status, offline_queue_count, recorded_at')
        .in('device_id', deviceIds)
        .order('recorded_at', { ascending: false })
        .limit(50);

      for (const row of recentLogs || []) {
        if (row.device_id && !latestMetaMap.has(row.device_id)) {
          latestMetaMap.set(row.device_id, {
            pingMs: typeof row.ping_ms === 'number' ? row.ping_ms : null,
            rssi: typeof row.signal_rssi === 'number' ? row.signal_rssi : null,
            sdStatus: typeof row.sd_status === 'string' ? row.sd_status : null,
            offlineQueueCount: typeof row.offline_queue_count === 'number' ? row.offline_queue_count : 0,
          });
        }
      }
    }

    // Sanitize output: ensure NO token or hash field is present
    const sanitized = (devices || []).map((dev) => {
      // Honest connection check: online ONLY if status !== 'offline' AND last_seen_at is less than 30s ago
      const isRecentlySeen = dev.last_seen_at
        ? (Date.now() - new Date(dev.last_seen_at).getTime() < 30000)
        : false;
      const honestStatus: 'online' | 'offline' =
        dev.status !== 'offline' && isRecentlySeen ? 'online' : 'offline';
      const meta = latestMetaMap.get(dev.id);
      const realPingMs = honestStatus === 'online' ? (meta?.pingMs ?? null) : null;

      return {
        id: dev.id,
        name: dev.device_name,
        device_name: dev.device_name,
        device_code: dev.device_code,
        serial_number: dev.serial_number || dev.device_code,
        serialNumber: dev.serial_number || dev.device_code,
        placement: dev.placement,
        status: honestStatus,
        connection_status: honestStatus,
        isPaired: Boolean(dev.is_paired),
        telemetryIntervalSec: dev.telemetry_interval_sec ?? 30,
        sdIntervalSec: dev.sd_interval_sec ?? 15,
        tempOffset: Number(dev.temp_offset ?? 0),
        warnThreshold: Number(dev.warn_threshold ?? 2.0),
        critThreshold: Number(dev.crit_threshold ?? 4.0),
        buzzerEnabled: Boolean(dev.buzzer_enabled ?? true),
        firmwareEsp32: dev.firmware_esp32,
        firmwareDs18b20: dev.firmware_ds18b20,
        mqttTopicTelemetry: `icetempbox/v1/${dev.serial_number || dev.device_code}/telemetry`,
        mqttTopicCmd: `icetempbox/v1/${dev.serial_number || dev.device_code}/cmd`,
        lastTemperatureC: dev.last_temperature_c ? Number(dev.last_temperature_c) : null,
        lastPingMs: realPingMs,
        signalRssi: meta?.rssi ?? null,
        sdStatus: meta?.sdStatus ?? null,
        offlineQueueCount: meta?.offlineQueueCount ?? 0,
        lastSeenAt: dev.last_seen_at || null,
        lastSyncAt: dev.last_seen_at ? new Date(dev.last_seen_at).toLocaleString('id-ID') : 'Belum pernah terhubung',
      };
    });

    return NextResponse.json({
      success: true,
      devices: sanitized,
    });
  } catch (err) {
    return NextResponse.json(
      { success: false, error: (err as Error).message },
      { status: 500 }
    );
  }
}

/**
 * POST /api/iot/devices
 * Provisions a new device.
 * Stores ONLY the SHA-256 hash in database.
 * Returns raw mqtt_token ONLY ONCE in the response.
 */
export async function POST(request: Request) {
  try {
    const authResult = await requireServerAuth(request);
    if (authResult.response) {
      return authResult.response;
    }

    const body = await request.json().catch(() => ({}));

    const cleanName = typeof body.name === 'string' ? body.name.trim() : '';
    const cleanSerial = typeof body.serialNumber === 'string' ? body.serialNumber.trim() : '';
    const allowedPlacements = ['Palka Kiri', 'Palka Kanan', 'Palka Utama'];
    const rawPlacement = typeof body.placement === 'string' ? body.placement.trim() : '';
    const placement = allowedPlacements.includes(rawPlacement) ? rawPlacement : 'Palka Utama';

    if (!cleanName) {
      return NextResponse.json({ success: false, error: 'Nama perangkat wajib diisi.' }, { status: 400 });
    }
    if (!cleanSerial) {
      return NextResponse.json({ success: false, error: 'Serial number / MAC ID wajib diisi.' }, { status: 400 });
    }

    // 1. Generate one-time raw token
    const oneTimeRawToken = `tbk_live_${crypto.randomBytes(12).toString('hex')}`;
    const tokenHash = hashToken(oneTimeRawToken);

    const hasSupabase = Boolean(
      process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY
    );

    let createdId = cleanSerial;

    if (hasSupabase) {
      const admin = getSupabaseAdmin();
      const userId = authResult.user.id;

      // Insert device with SHA-256 hash
      const { data: inserted, error } = await admin
        .from('devices')
        .insert({
          user_id: userId,
          device_code: cleanSerial,
          device_name: cleanName,
          serial_number: cleanSerial,
          placement: placement,
          mqtt_token_hash: tokenHash,
          telemetry_interval_sec: 30,
          sd_interval_sec: 15,
          temp_offset: 0.0,
          warn_threshold: 2.0,
          crit_threshold: 4.0,
          buzzer_enabled: true,
          status: 'offline',
          connection_status: 'offline',
        })
        .select('id')
        .single();

      if (error) {
        return NextResponse.json({ success: false, error: error.message }, { status: 500 });
      }

      if (inserted) {
        createdId = inserted.id;
      }
    }

    return NextResponse.json({
      success: true,
      deviceId: createdId,
      name: cleanName,
      serialNumber: cleanSerial,
      placement,
      mqttBroker: {
        host: 'mqtt.tembox.id',
        port: 8883,
        protocol: 'mqtts',
        telemetryTopic: `tembox/${cleanSerial}/telemetry`,
        cmdTopic: `tembox/${cleanSerial}/cmd`,
      },
      // DISPLAYED ONLY ONCE:
      oneTimeProvisioningToken: oneTimeRawToken,
      securityNotice: 'PERINGATAN: Token otentikasi MQTT ini hanya ditampilkan satu kali saat registrasi. Simpan token ini sekarang di tempat aman.',
    });
  } catch (err) {
    return NextResponse.json(
      { success: false, error: (err as Error).message },
      { status: 500 }
    );
  }
}

import { NextRequest, NextResponse } from 'next/server';
import { runColdChainML, TelemetryPoint } from '../../../../modules/analytics/coldChainML.service';
import { getSupabaseAdmin } from '../../../../modules/supabase/supabaseAdmin';
import { requireServerAuth } from '../../../../modules/auth/serverAuth';

export const dynamic = 'force-dynamic';

const SAFE_ID_REGEX = /^[A-Za-z0-9_-]{1,64}$/;

export async function POST(req: NextRequest) {
  try {
    const authResult = await requireServerAuth(req);
    if (authResult.response) {
      return authResult.response;
    }

    const userId = authResult.user.id;
    const body = await req.json().catch(() => ({}));
    const { deviceId, deviceCode, ambientTemp, telemetryPoints } = body;

    // 1. If client provided telemetry points directly, run ML directly
    if (Array.isArray(telemetryPoints) && telemetryPoints.length > 0) {
      const prediction = runColdChainML(telemetryPoints, typeof ambientTemp === 'number' ? ambientTemp : 30.0);
      return NextResponse.json({ success: true, prediction });
    }

    // 2. Otherwise query latest telemetry logs strictly for devices owned by the authenticated user
    let points: TelemetryPoint[] = [];
    const supabase = getSupabaseAdmin();

    let targetDeviceId: string | null = null;
    if (typeof deviceId === 'string' && SAFE_ID_REGEX.test(deviceId.trim())) {
      const { data: dev } = await supabase
        .from('devices')
        .select('id, user_id')
        .eq('id', deviceId.trim())
        .maybeSingle();

      if (!dev) {
        return NextResponse.json({ success: false, error: 'Perangkat tidak ditemukan.' }, { status: 404 });
      }
      if (dev.user_id !== userId) {
        return NextResponse.json({ success: false, error: 'Forbidden.' }, { status: 403 });
      }
      targetDeviceId = dev.id;
    } else if (typeof deviceCode === 'string' && SAFE_ID_REGEX.test(deviceCode.trim())) {
      const cleanCode = deviceCode.trim();
      const { data: dev } = await supabase
        .from('devices')
        .select('id, user_id')
        .or(`device_code.eq.${cleanCode},serial_number.eq.${cleanCode}`)
        .maybeSingle();

      if (!dev) {
        return NextResponse.json({ success: false, error: 'Perangkat tidak ditemukan.' }, { status: 404 });
      }
      if (dev.user_id !== userId) {
        return NextResponse.json({ success: false, error: 'Forbidden.' }, { status: 403 });
      }
      targetDeviceId = dev.id;
    } else {
      const { data: userDevices } = await supabase
        .from('devices')
        .select('id')
        .eq('user_id', userId)
        .limit(1);
      targetDeviceId = userDevices?.[0]?.id || null;
    }

    if (targetDeviceId) {
      const { data: logs, error } = await supabase
        .from('telemetry_logs')
        .select('id, temperature_c, recorded_at, ping_ms, signal_rssi, sd_status')
        .eq('device_id', targetDeviceId)
        .order('recorded_at', { ascending: false })
        .limit(30);

      if (!error && Array.isArray(logs)) {
        points = logs.map((l) => ({
          id: l.id,
          temperature_c: Number(l.temperature_c),
          recorded_at: l.recorded_at,
          ping_ms: l.ping_ms,
          signal_rssi: l.signal_rssi,
          sd_status: l.sd_status,
        }));
      }
    }

    const prediction = runColdChainML(points, typeof ambientTemp === 'number' ? ambientTemp : 30.0);
    return NextResponse.json({ success: true, prediction });
  } catch (error: unknown) {
    return NextResponse.json(
      { success: false, error: error instanceof Error ? error.message : 'Gagal memproses prediksi ML cold-chain' },
      { status: 500 }
    );
  }
}

export async function GET(req: NextRequest) {
  try {
    const authResult = await requireServerAuth(req);
    if (authResult.response) {
      return authResult.response;
    }

    const userId = authResult.user.id;
    const { searchParams } = new URL(req.url);
    const deviceId = searchParams.get('deviceId') || undefined;
    const deviceCode = searchParams.get('deviceCode') || undefined;
    const ambientParam = searchParams.get('ambientTemp');
    const ambientTemp = ambientParam ? parseFloat(ambientParam) : 30.0;

    const supabase = getSupabaseAdmin();
    let targetDeviceId: string | null = null;

    if (deviceId && SAFE_ID_REGEX.test(deviceId.trim())) {
      const { data: dev } = await supabase
        .from('devices')
        .select('id, user_id')
        .eq('id', deviceId.trim())
        .maybeSingle();
      if (!dev) {
        return NextResponse.json({ success: false, error: 'Perangkat tidak ditemukan.' }, { status: 404 });
      }
      if (dev.user_id !== userId) {
        return NextResponse.json({ success: false, error: 'Forbidden.' }, { status: 403 });
      }
      targetDeviceId = dev.id;
    } else if (deviceCode && SAFE_ID_REGEX.test(deviceCode.trim())) {
      const cleanCode = deviceCode.trim();
      const { data: dev } = await supabase
        .from('devices')
        .select('id, user_id')
        .or(`device_code.eq.${cleanCode},serial_number.eq.${cleanCode}`)
        .maybeSingle();
      if (!dev) {
        return NextResponse.json({ success: false, error: 'Perangkat tidak ditemukan.' }, { status: 404 });
      }
      if (dev.user_id !== userId) {
        return NextResponse.json({ success: false, error: 'Forbidden.' }, { status: 403 });
      }
      targetDeviceId = dev.id;
    } else {
      const { data: userDevices } = await supabase
        .from('devices')
        .select('id')
        .eq('user_id', userId)
        .limit(1);
      targetDeviceId = userDevices?.[0]?.id || null;
    }

    let points: TelemetryPoint[] = [];
    if (targetDeviceId) {
      const { data: logs, error } = await supabase
        .from('telemetry_logs')
        .select('id, temperature_c, recorded_at, ping_ms, signal_rssi, sd_status')
        .eq('device_id', targetDeviceId)
        .order('recorded_at', { ascending: false })
        .limit(30);

      if (!error && Array.isArray(logs)) {
        points = logs.map((l) => ({
          id: l.id,
          temperature_c: Number(l.temperature_c),
          recorded_at: l.recorded_at,
          ping_ms: l.ping_ms,
          signal_rssi: l.signal_rssi,
          sd_status: l.sd_status,
        }));
      }
    }

    const prediction = runColdChainML(points, isNaN(ambientTemp) ? 30.0 : ambientTemp);
    return NextResponse.json({ success: true, prediction });
  } catch (error: unknown) {
    return NextResponse.json(
      { success: false, error: error instanceof Error ? error.message : 'Gagal memproses prediksi ML cold-chain' },
      { status: 500 }
    );
  }
}

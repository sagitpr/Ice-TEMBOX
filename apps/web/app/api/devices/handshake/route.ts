import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '../../../../modules/supabase/supabaseAdmin';
import { getHandshakeCache, hashSha256 } from '../../../../modules/auth/deviceCrypto';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const SAFE_DEVICE_CODE_REGEX = /^[A-Za-z0-9_-]{3,64}$/;

/**
 * POST /api/devices/handshake
 * Called by ESP32 on startup when hmac_secret is empty in NVS.
 * Registers a temporary 15-minute pairing PIN for deviceCode.
 */
export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const rawCode = typeof body.deviceCode === 'string'
      ? body.deviceCode
      : typeof body.device_code === 'string'
        ? body.device_code
        : '';
    const deviceCode = rawCode.trim().toUpperCase();
    const pin = typeof body.pin === 'string' ? body.pin.trim() : String(body.pin || '').trim();
    const firmwareVersion = typeof body.firmwareVersion === 'string' ? body.firmwareVersion.trim() : 'v2';

    if (!deviceCode || !SAFE_DEVICE_CODE_REGEX.test(deviceCode)) {
      return NextResponse.json(
        { success: false, error: 'deviceCode valid wajib disertakan.' },
        { status: 400 }
      );
    }

    if (!/^\d{6}$/.test(pin)) {
      return NextResponse.json(
        { success: false, error: 'pin harus 6 digit angka.' },
        { status: 400 }
      );
    }

    const pinHash = hashSha256(pin);
    const pinExpiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();

    const cache = getHandshakeCache();
    const prev = cache.get(deviceCode);
    if (prev?.isPaired) {
      return NextResponse.json({ success: true, alreadyPaired: true, deviceCode });
    }

    cache.set(deviceCode, {
      deviceCode,
      pinHash,
      pinExpiresAt,
      firmwareVersion,
      isPaired: false,
    });

    const hasSupabase = Boolean(
      process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY
    );

    if (hasSupabase) {
      const admin = getSupabaseAdmin();

      // 1. Try dedicated device_pairing_sessions table if present
      try {
        await admin.from('device_pairing_sessions').upsert(
          {
            device_code: deviceCode,
            pending_pin_hash: pinHash,
            pin_expires_at: pinExpiresAt,
            firmware_version: firmwareVersion,
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'device_code' }
        );
      } catch {
        // Table optional
      }

      // 2. Also update devices row if it already exists and is not paired
      const { data: existingDev } = await admin
        .from('devices')
        .select('id, is_paired')
        .or(`device_code.eq.${deviceCode},serial_number.eq.${deviceCode}`)
        .maybeSingle();

      if (existingDev) {
        if (existingDev.is_paired) {
          return NextResponse.json({ success: true, alreadyPaired: true, deviceCode });
        }
        await admin
          .from('devices')
          .update({
            pairing_pin_hash: pinHash,
            pin_expires_at: pinExpiresAt,
            firmware_esp32: firmwareVersion,
          })
          .eq('id', existingDev.id);
      }
    }

    return NextResponse.json({
      success: true,
      deviceCode,
      expiresAt: pinExpiresAt,
    });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Handshake gagal.' },
      { status: 500 }
    );
  }
}

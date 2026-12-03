import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '../../../../modules/supabase/supabaseAdmin';
import { requireServerAuth } from '../../../../modules/auth/serverAuth';
import {
  encryptDeviceSecret,
  generateRandomHmacSecret,
  getHandshakeCache,
  hashSha256,
} from '../../../../modules/auth/deviceCrypto';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const SAFE_DEVICE_CODE_REGEX = /^[A-Za-z0-9_-]{3,64}$/;

/**
 * POST /api/devices/pair
 * Validates deviceCode + 6-digit PIN from Web Modal, binds device to logged-in user,
 * generates 32-byte hex hmac_secret, and marks secret_claimed = false for one-time ESP32 claim.
 */
export async function POST(request: Request) {
  try {
    const authResult = await requireServerAuth(request);
    if (authResult.response) {
      return authResult.response;
    }

    const userId = authResult.user.id;
    const body = await request.json().catch(() => ({}));
    const rawCode = typeof body.deviceCode === 'string'
      ? body.deviceCode
      : typeof body.deviceId === 'string'
        ? body.deviceId
        : '';
    const deviceCode = rawCode.trim().toUpperCase();
    const boxName =
      typeof body.boxName === 'string' && body.boxName.trim()
        ? body.boxName.trim()
        : typeof body.name === 'string' && body.name.trim()
          ? body.name.trim()
          : deviceCode;
    const pin = typeof body.pin === 'string' ? body.pin.trim() : String(body.pin || '').trim();

    if (!deviceCode || !SAFE_DEVICE_CODE_REGEX.test(deviceCode)) {
      return NextResponse.json(
        { success: false, error: 'Device ID valid (contoh: TBX-D82240) wajib diisi.' },
        { status: 400 }
      );
    }

    if (!/^\d{6}$/.test(pin)) {
      return NextResponse.json(
        { success: false, error: 'PIN verifikasi harus berupa 6 digit angka dari layar LCD.' },
        { status: 400 }
      );
    }

    const pinHash = hashSha256(pin);
    const cache = getHandshakeCache();
    const cachedHandshake = cache.get(deviceCode);

    const hasSupabase = Boolean(
      process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY
    );

    let verifiedFromDb = false;
    let existingDev: Record<string, any> | null = null;

    if (hasSupabase) {
      const admin = getSupabaseAdmin();

      const { data: devRow } = await admin
        .from('devices')
        .select('id, user_id, device_code, is_paired, pairing_pin_hash, pin_expires_at')
        .or(`device_code.eq.${deviceCode},serial_number.eq.${deviceCode}`)
        .maybeSingle();

      existingDev = devRow;

      if (existingDev?.is_paired && existingDev.user_id && existingDev.user_id !== userId) {
        return NextResponse.json(
          { success: false, error: 'Perangkat ini sudah terhubung dengan akun pengguna lain.' },
          { status: 403 }
        );
      }

      if (existingDev?.pairing_pin_hash) {
        if (existingDev.pairing_pin_hash !== pinHash) {
          return NextResponse.json(
            { success: false, error: 'PIN tidak cocok dengan kode pada layar LCD perangkat.' },
            { status: 401 }
          );
        }
        if (
          existingDev.pin_expires_at &&
          Date.now() > new Date(existingDev.pin_expires_at).getTime()
        ) {
          return NextResponse.json(
            { success: false, error: 'PIN sudah kedaluwarsa. Silakan restart atau tunggu PIN baru.' },
            { status: 401 }
          );
        }
        verifiedFromDb = true;
      } else {
        // Check device_pairing_sessions table if present
        try {
          const { data: sessRow } = await admin
            .from('device_pairing_sessions')
            .select('pending_pin_hash, pin_expires_at')
            .eq('device_code', deviceCode)
            .maybeSingle();

          if (sessRow?.pending_pin_hash) {
            if (sessRow.pending_pin_hash !== pinHash) {
              return NextResponse.json(
                { success: false, error: 'PIN tidak cocok dengan kode pada layar LCD perangkat.' },
                { status: 401 }
              );
            }
            if (sessRow.pin_expires_at && Date.now() > new Date(sessRow.pin_expires_at).getTime()) {
              return NextResponse.json(
                { success: false, error: 'PIN sudah kedaluwarsa.' },
                { status: 401 }
              );
            }
            verifiedFromDb = true;
          }
        } catch {}
      }
    }

    if (!verifiedFromDb && cachedHandshake) {
      if (cachedHandshake.pinHash !== pinHash) {
        return NextResponse.json(
          { success: false, error: 'PIN tidak cocok dengan kode pada layar LCD perangkat.' },
          { status: 401 }
        );
      }
      if (Date.now() > new Date(cachedHandshake.pinExpiresAt).getTime()) {
        return NextResponse.json(
          { success: false, error: 'PIN sudah kedaluwarsa.' },
          { status: 401 }
        );
      }
      verifiedFromDb = true;
    }

    if (!verifiedFromDb && !existingDev) {
      return NextResponse.json(
        {
          success: false,
          error: `Perangkat ${deviceCode} belum terdeteksi online. Pastikan Device ID sama persis dengan layar LCD (misal TBX-D82240) dan alat sudah terhubung Wi-Fi.`,
        },
        { status: 404 }
      );
    }

    const plainHmacSecret = generateRandomHmacSecret();
    const encryptedSecret = encryptDeviceSecret(plainHmacSecret);
    const nowIso = new Date().toISOString();

    // Mark unclaimed in memory cache (for instant /claim-status)
    cache.set(deviceCode, {
      deviceCode,
      pinHash,
      pinExpiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
      firmwareVersion: cachedHandshake?.firmwareVersion || 'v2',
      hmacSecretEnc: encryptedSecret,
      secretClaimed: false,
      isPaired: true,
      userId,
      boxName,
    });

    let finalDbId = existingDev?.id || deviceCode;

    if (hasSupabase) {
      const admin = getSupabaseAdmin();
      const allowedPlacements = ['Palka Kiri', 'Palka Kanan', 'Palka Utama'];
      const placement = allowedPlacements.includes(boxName) ? boxName : 'Palka Utama';

      if (existingDev) {
        await admin
          .from('devices')
          .update({
            user_id: userId,
            device_name: boxName,
            is_paired: true,
            pairing_pin_hash: pinHash,
            hmac_secret_hash: encryptedSecret,
            // Prefix 'claim:' in mqtt_token_hash indicates secret_claimed = false until ESP32 fetches /claim-status
            mqtt_token_hash: `claim:${encryptedSecret}`,
            status: 'online',
            connection_status: 'online',
            last_seen_at: nowIso,
          })
          .eq('id', existingDev.id);
      } else {
        const { data: inserted, error: insErr } = await admin
          .from('devices')
          .insert({
            user_id: userId,
            device_code: deviceCode,
            serial_number: deviceCode,
            device_name: boxName,
            placement,
            is_paired: true,
            pairing_pin_hash: pinHash,
            pin_expires_at: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
            hmac_secret_hash: encryptedSecret,
            mqtt_token_hash: `claim:${encryptedSecret}`,
            telemetry_interval_sec: 3,
            sd_interval_sec: 3,
            temp_offset: 0.0,
            warn_threshold: 2.0,
            crit_threshold: 4.0,
            buzzer_enabled: true,
            status: 'online',
            connection_status: 'online',
            last_seen_at: nowIso,
          })
          .select('id')
          .single();

        if (insErr) {
          return NextResponse.json(
            { success: false, error: `Gagal menyimpan perangkat: ${insErr.message}` },
            { status: 500 }
          );
        }
        finalDbId = inserted?.id || deviceCode;
      }
    }

    return NextResponse.json({
      success: true,
      message: `Perangkat ${boxName} (${deviceCode}) berhasil di-pairing.`,
      deviceId: finalDbId,
      deviceCode,
      boxName,
      isPaired: true,
    });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Gagal memproses pairing.' },
      { status: 500 }
    );
  }
}

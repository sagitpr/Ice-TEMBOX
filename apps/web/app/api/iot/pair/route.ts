import { NextResponse } from 'next/server';
import crypto from 'crypto';
import { getSupabaseAdmin } from '../../../../modules/supabase/supabaseAdmin';
import { requireServerAuth } from '../../../../modules/auth/serverAuth';
import { getHandshakeCache } from '../../../../modules/auth/deviceCrypto';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const SAFE_DEVICE_ID_REGEX = /^[A-Za-z0-9_-]{1,64}$/;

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

/**
 * POST /api/iot/pair
 * Handles LCD 1602 ID + 6-digit PIN pairing, PIN rotation, and unpairing.
 * Strictly requires authenticated session and enforces device ownership.
 */
export async function POST(request: Request) {
  try {
    const authResult = await requireServerAuth(request);
    if (authResult.response) {
      return authResult.response;
    }

    const userId = authResult.user.id;
    const body = await request.json().catch(() => ({}));
    const action = body.action || 'pair';

    const hasSupabase = Boolean(
      process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY
    );

    // 1. Rotate PIN
    if (action === 'rotate_pin') {
      const deviceId = typeof body.deviceId === 'string' ? body.deviceId.trim().toUpperCase() : '';
      if (!deviceId || !SAFE_DEVICE_ID_REGEX.test(deviceId)) {
        return NextResponse.json(
          { success: false, error: 'Device ID valid wajib disertakan untuk rotasi PIN.' },
          { status: 400 }
        );
      }

      // Generate 6-digit numeric PIN using CSPRNG
      const newPin = crypto.randomInt(100000, 1000000).toString();
      const pinHash = hashSha256(newPin);
      const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString(); // 15 minutes

      if (hasSupabase) {
        const admin = getSupabaseAdmin();
        const { data: targetDev } = await admin
          .from('devices')
          .select('id, user_id')
          .or(`device_code.eq.${deviceId},serial_number.eq.${deviceId}`)
          .maybeSingle();

        if (!targetDev) {
          return NextResponse.json(
            { success: false, error: 'Perangkat tidak ditemukan.' },
            { status: 404 }
          );
        }

        if (targetDev.user_id && targetDev.user_id !== userId) {
          return NextResponse.json(
            { success: false, error: 'Forbidden: Anda tidak memiliki akses ke perangkat ini.' },
            { status: 403 }
          );
        }

        const { error: updateErr } = await admin
          .from('devices')
          .update({
            pairing_pin_hash: pinHash,
            pin_expires_at: expiresAt,
          })
          .eq('id', targetDev.id);

        if (updateErr) {
          return NextResponse.json(
            { success: false, error: `Gagal memperbarui PIN: ${updateErr.message}` },
            { status: 500 }
          );
        }
      }

      return NextResponse.json({
        success: true,
        message: 'PIN baru berhasil dibuat. Masukkan PIN ini pada layar LCD 1602 perangkat.',
        deviceId,
        newPin,
        expiresAt,
      });
    }

    // 2. Unpair
    if (action === 'unpair') {
      const deviceId = typeof body.deviceId === 'string' ? body.deviceId.trim().toUpperCase() : '';
      if (!deviceId || !SAFE_DEVICE_ID_REGEX.test(deviceId)) {
        return NextResponse.json(
          { success: false, error: 'Device ID valid wajib disertakan.' },
          { status: 400 }
        );
      }

      if (hasSupabase) {
        const admin = getSupabaseAdmin();
        const { data: targetDev } = await admin
          .from('devices')
          .select('id, user_id, device_code, serial_number')
          .or(`id.eq.${deviceId},device_code.eq.${deviceId},serial_number.eq.${deviceId}`)
          .maybeSingle();

        if (!targetDev) {
          return NextResponse.json(
            { success: false, error: 'Perangkat tidak ditemukan.' },
            { status: 404 }
          );
        }

        if (targetDev.user_id && targetDev.user_id !== userId) {
          return NextResponse.json(
            { success: false, error: 'Forbidden: Anda tidak berhak memutuskan perangkat ini.' },
            { status: 403 }
          );
        }

        const { error: unpairErr } = await admin
          .from('devices')
          .update({
            user_id: null,
            is_paired: false,
            hmac_secret_hash: null,
            mqtt_token_hash: null,
            status: 'offline',
            connection_status: 'offline',
          })
          .eq('id', targetDev.id);

        if (unpairErr) {
          // Fallback if user_id has a NOT NULL constraint in Supabase
          const { error: fallbackErr } = await admin
            .from('devices')
            .update({
              is_paired: false,
              hmac_secret_hash: null,
              mqtt_token_hash: null,
              status: 'offline',
              connection_status: 'offline',
            })
            .eq('id', targetDev.id);

          if (fallbackErr) {
            return NextResponse.json(
              { success: false, error: `Gagal memutuskan perangkat: ${fallbackErr.message}` },
              { status: 500 }
            );
          }
        }

        const cache = getHandshakeCache();
        if (targetDev.device_code) cache.delete(String(targetDev.device_code).toUpperCase());
        if (targetDev.serial_number) cache.delete(String(targetDev.serial_number).toUpperCase());
      }

      return NextResponse.json({
        success: true,
        message: `Perangkat ${deviceId} berhasil diputuskan.`,
      });
    }

    // 3. Pair (LCD 1602)
    const boxName = typeof body.boxName === 'string' ? body.boxName.trim() : typeof body.name === 'string' ? body.name.trim() : '';
    const rawDeviceId = typeof body.deviceId === 'string' ? body.deviceId.trim() : '';
    const cleanDeviceId = rawDeviceId.toUpperCase();
    const pin = typeof body.pin === 'string' ? body.pin.trim() : String(body.pin || '').trim();

    if (!boxName) {
      return NextResponse.json(
        { success: false, error: 'Nama Box / Palka wajib diisi (misal: Box 01 atau Palka Utama).' },
        { status: 400 }
      );
    }

    if (!cleanDeviceId || !SAFE_DEVICE_ID_REGEX.test(cleanDeviceId)) {
      return NextResponse.json(
        { success: false, error: 'Device ID valid dari layar LCD 1602 wajib diisi (contoh: TBX-9F8A21).' },
        { status: 400 }
      );
    }

    if (!/^\d{6}$/.test(pin)) {
      return NextResponse.json(
        { success: false, error: 'PIN verifikasi harus berupa 6 digit angka dari layar LCD 1602.' },
        { status: 400 }
      );
    }

    const pinHash = hashSha256(pin);
    const hmacSecret = deriveHmacSecret(cleanDeviceId);
    const hmacSecretHash = hashSha256(hmacSecret);

    let matchedDeviceId = cleanDeviceId;

    if (hasSupabase) {
      const admin = getSupabaseAdmin();

      // Check if device exists
      const { data: existingDevice } = await admin
        .from('devices')
        .select('id, device_code, pairing_pin_hash, pin_expires_at, is_paired, user_id')
        .or(`device_code.eq.${cleanDeviceId},serial_number.eq.${cleanDeviceId}`)
        .maybeSingle();

      if (existingDevice) {
        if (existingDevice.is_paired && existingDevice.user_id && existingDevice.user_id !== userId) {
          return NextResponse.json(
            { success: false, error: 'Perangkat ini sudah terhubung dengan akun pengguna lain.' },
            { status: 403 }
          );
        }

        matchedDeviceId = existingDevice.id;

        // If a specific pairing PIN hash was set and hasn't expired, verify it
        if (existingDevice.pairing_pin_hash) {
          if (existingDevice.pairing_pin_hash !== pinHash) {
            return NextResponse.json(
              { success: false, error: 'PIN tidak cocok dengan kode yang tampil di layar LCD 1602.' },
              { status: 401 }
            );
          }

          if (existingDevice.pin_expires_at) {
            const expiry = new Date(existingDevice.pin_expires_at).getTime();
            if (Date.now() > expiry) {
              return NextResponse.json(
                { success: false, error: 'PIN sudah kedaluwarsa. Silakan lakukan rotasi PIN baru.' },
                { status: 401 }
              );
            }
          }
        }

        // Update device pairing state (keep pairing_pin_hash temporarily for ESP32 auto-provisioning)
        const pinExpiry = new Date(Date.now() + 30 * 60 * 1000).toISOString();
        const { error: updateErr } = await admin
          .from('devices')
          .update({
            device_name: boxName,
            user_id: userId,
            is_paired: true,
            pairing_pin_hash: pinHash,
            pin_expires_at: pinExpiry,
            hmac_secret_hash: hmacSecretHash,
            mqtt_token_hash: hmacSecretHash,
            status: 'online',
            connection_status: 'online',
            last_seen_at: new Date().toISOString(),
          })
          .eq('id', existingDevice.id);

        if (updateErr) {
          return NextResponse.json(
            { success: false, error: `Gagal menyimpan pairing: ${updateErr.message}` },
            { status: 500 }
          );
        }
      } else {
        const allowedPlacements = ['Palka Kiri', 'Palka Kanan', 'Palka Utama'];
        const normalizedPlacement = allowedPlacements.includes(boxName) ? boxName : 'Palka Utama';
        const pinExpiry = new Date(Date.now() + 30 * 60 * 1000).toISOString();

        // Pre-insert new device matching LCD 1602 credentials
        const { data: newDev, error: insertErr } = await admin
          .from('devices')
          .insert({
            user_id: userId,
            device_code: cleanDeviceId,
            device_name: boxName,
            serial_number: cleanDeviceId,
            placement: normalizedPlacement,
            is_paired: true,
            pairing_pin_hash: pinHash,
            pin_expires_at: pinExpiry,
            hmac_secret_hash: hmacSecretHash,
            mqtt_token_hash: hmacSecretHash,
            status: 'online',
            connection_status: 'online',
            telemetry_interval_sec: 30,
            sd_interval_sec: 15,
            temp_offset: 0.0,
            warn_threshold: 2.0,
            crit_threshold: 4.0,
            buzzer_enabled: true,
            last_seen_at: new Date().toISOString(),
          })
          .select('id')
          .single();

        if (insertErr) {
          return NextResponse.json(
            { success: false, error: `Gagal mendaftarkan perangkat: ${insertErr.message}` },
            { status: 500 }
          );
        }
        if (newDev) {
          matchedDeviceId = newDev.id;
        }
      }
    }

    return NextResponse.json({
      success: true,
      message: `Perangkat ${boxName} (${cleanDeviceId}) berhasil dihubungkan!`,
      deviceId: matchedDeviceId,
      deviceCode: cleanDeviceId,
      boxName,
      hmacSecret, // Provided once to the IoT client/device
      isPaired: true,
    });
  } catch (err) {
    return NextResponse.json(
      { success: false, error: (err as Error).message },
      { status: 500 }
    );
  }
}

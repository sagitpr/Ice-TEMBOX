import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '../../../../modules/supabase/supabaseAdmin';
import { decryptDeviceSecret, getHandshakeCache } from '../../../../modules/auth/deviceCrypto';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const SAFE_DEVICE_CODE_REGEX = /^[A-Za-z0-9_-]{3,64}$/;

/**
 * GET /api/devices/claim-status?deviceCode=TBX-D82240
 * Polled every 4s by ESP32 while waiting for pairing.
 * Returns { paired: true, hmacSecret } ONCE if secret_claimed === false,
 * then immediately marks secret_claimed = true so it cannot be re-claimed.
 */
export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const rawCode =
      searchParams.get('deviceCode') || searchParams.get('device_code') || '';
    const deviceCode = rawCode.trim().toUpperCase();

    if (!deviceCode || !SAFE_DEVICE_CODE_REGEX.test(deviceCode)) {
      return NextResponse.json({ paired: false, error: 'deviceCode tidak valid.' }, { status: 400 });
    }

    const cache = getHandshakeCache();
    const cached = cache.get(deviceCode);

    const hasSupabase = Boolean(
      process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY
    );

    if (hasSupabase) {
      const admin = getSupabaseAdmin();
      const { data: dev } = await admin
        .from('devices')
        .select('id, is_paired, hmac_secret_hash, mqtt_token_hash')
        .or(`device_code.eq.${deviceCode},serial_number.eq.${deviceCode}`)
        .maybeSingle();

      if (dev && dev.is_paired) {
        const tokenField = typeof dev.mqtt_token_hash === 'string' ? dev.mqtt_token_hash : '';
        if (tokenField.startsWith('claim:')) {
          const encPayload = tokenField.slice('claim:'.length);
          const plainSecret = decryptDeviceSecret(encPayload);
          if (plainSecret) {
            // Atomically mark secret_claimed = true so it cannot be retrieved again
            await admin
              .from('devices')
              .update({
                mqtt_token_hash: 'claimed',
              })
              .eq('id', dev.id);

            if (cached) {
              cached.secretClaimed = true;
              cached.hmacSecretEnc = undefined;
            }

            return NextResponse.json({
              paired: true,
              hmacSecret: plainSecret,
            });
          }
        }

        // Already claimed earlier
        return NextResponse.json({
          paired: true,
          alreadyClaimed: true,
        });
      }
    }

    if (cached?.isPaired && !cached.secretClaimed && cached.hmacSecretEnc) {
      const plainSecret = decryptDeviceSecret(cached.hmacSecretEnc);
      cached.secretClaimed = true;
      cached.hmacSecretEnc = undefined;
      if (plainSecret) {
        return NextResponse.json({
          paired: true,
          hmacSecret: plainSecret,
        });
      }
    }

    return NextResponse.json({
      paired: Boolean(cached?.isPaired),
    });
  } catch (err: unknown) {
    return NextResponse.json(
      { paired: false, error: err instanceof Error ? err.message : 'Gagal memeriksa status claim.' },
      { status: 500 }
    );
  }
}

import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { signUserJwt, verifyUserJwt } from '../../../../modules/auth/jwt';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/auth/session
 * Cryptographically verifies current HTTP-Only session cookie and slides expiration forward.
 */
export async function GET() {
  try {
    const cookieStore = await cookies();
    const token = cookieStore.get('tembox_auth_token')?.value;

    if (!token) {
      return NextResponse.json({ authenticated: false, user: null });
    }

    const payload = await verifyUserJwt(token);
    if (!payload || !payload.sub || !payload.email) {
      return NextResponse.json({ authenticated: false, user: null });
    }

    const user = {
      id: payload.sub,
      email: payload.email,
      name: payload.name,
      role: payload.role || 'user',
    };

    const response = NextResponse.json({
      authenticated: true,
      user,
    });

    // Sliding expiration: refresh cookie if issued more than 1 day ago
    const issuedAtSec = typeof payload.iat === 'number' ? payload.iat : 0;
    const ageSec = Math.floor(Date.now() / 1000) - issuedAtSec;
    if (ageSec > 24 * 60 * 60) {
      const refreshedToken = await signUserJwt({
        sub: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        expiresIn: '30d',
      });
      response.cookies.set('tembox_auth_token', refreshedToken, {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        path: '/',
        maxAge: 30 * 24 * 60 * 60,
      });
    }

    return response;
  } catch {
    return NextResponse.json({ authenticated: false, user: null });
  }
}

/**
 * DELETE /api/auth/session
 * Logs out user by removing the secure HTTP-Only session cookie.
 */
export async function DELETE() {
  const response = NextResponse.json({
    success: true,
    message: 'Sesi berhasil diakhiri.',
  });

  response.cookies.set('tembox_auth_token', '', {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: 0,
  });

  return response;
}

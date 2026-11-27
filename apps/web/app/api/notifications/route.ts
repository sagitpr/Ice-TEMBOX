import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '../../../modules/supabase/supabaseAdmin';
import { requireServerAuth } from '../../../modules/auth/serverAuth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/notifications
 * Lists cold-chain notifications strictly for the authenticated user.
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
      return NextResponse.json({ success: true, notifications: [] });
    }

    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('notifications')
      .select('*')
      .eq('user_id', authResult.user.id)
      .order('created_at', { ascending: false });

    if (error) {
      return NextResponse.json({ success: false, error: error.message }, { status: 500 });
    }

    return NextResponse.json({
      success: true,
      notifications: data || [],
    });
  } catch (err) {
    return NextResponse.json({ success: false, error: (err as Error).message }, { status: 500 });
  }
}

/**
 * PATCH /api/notifications
 * Marks notifications belonging to the authenticated user as read.
 */
export async function PATCH(request: Request) {
  try {
    const authResult = await requireServerAuth(request);
    if (authResult.response) {
      return authResult.response;
    }

    const hasSupabase = Boolean(
      process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY
    );

    if (!hasSupabase) {
      return NextResponse.json({ success: true, updated: 0 });
    }

    const admin = getSupabaseAdmin();
    const body = await request.json().catch(() => ({}));
    const { id } = body;

    let query = admin
      .from('notifications')
      .update({ is_read: true })
      .eq('user_id', authResult.user.id);

    if (id && typeof id === 'string') {
      query = query.eq('id', id);
    } else {
      query = query.eq('is_read', false);
    }

    const { error } = await query;
    if (error) {
      return NextResponse.json({ success: false, error: error.message }, { status: 500 });
    }

    return NextResponse.json({ success: true, message: 'Notifikasi berhasil ditandai telah dibaca.' });
  } catch (err) {
    return NextResponse.json({ success: false, error: (err as Error).message }, { status: 500 });
  }
}

/**
 * DELETE /api/notifications
 * Clears read notifications strictly for the authenticated user.
 */
export async function DELETE(request: Request) {
  try {
    const authResult = await requireServerAuth(request);
    if (authResult.response) {
      return authResult.response;
    }

    const hasSupabase = Boolean(
      process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY
    );

    if (!hasSupabase) {
      return NextResponse.json({ success: true, deleted: 0 });
    }

    const admin = getSupabaseAdmin();
    const { error } = await admin
      .from('notifications')
      .delete()
      .eq('user_id', authResult.user.id)
      .eq('is_read', true);

    if (error) {
      return NextResponse.json({ success: false, error: error.message }, { status: 500 });
    }

    return NextResponse.json({ success: true, message: 'Notifikasi yang telah dibaca berhasil dibersihkan.' });
  } catch (err) {
    return NextResponse.json({ success: false, error: (err as Error).message }, { status: 500 });
  }
}

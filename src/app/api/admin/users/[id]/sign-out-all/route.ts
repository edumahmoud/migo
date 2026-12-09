import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';
import { forgetUserAuthCache } from '@/lib/auth-session-cache';

/**
 * POST /api/admin/users/[id]/sign-out-all
 *
 * Signs an account out of every device it is open on.
 *
 * How it works: `users.sessions_revoked_at` is stamped with the current time.
 * authenticateRequest refuses any access token issued before that stamp, so every
 * open session (phone, second browser, an old tab) is rejected on its next request
 * — this is real session revocation, not a UI-only logout. The account signs in
 * again normally and works as before; nothing else about it changes.
 *
 * Guards: never your own account (use the normal sign-out), never a superadmin,
 * and an admin may not sign out another admin — only the platform owner can.
 */
export async function POST(request: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const auth = await requireAdmin(request);
  if (!auth.success) return authErrorResponse(auth);
  const { id } = await ctx.params;

  if (id === auth.user.id) {
    return NextResponse.json(
      { success: false, error: 'استخدم «تسجيل الخروج» العادي لحسابك' },
      { status: 403 },
    );
  }

  const [{ data: target }, { data: actor }] = await Promise.all([
    supabaseServer.from('users').select('id, email, name, role').eq('id', id).maybeSingle(),
    supabaseServer.from('users').select('role').eq('id', auth.user.id).maybeSingle(),
  ]);
  if (!target) return NextResponse.json({ success: false, error: 'المستخدم غير موجود' }, { status: 404 });
  if (target.role === 'superadmin') {
    return NextResponse.json({ success: false, error: 'لا يمكن تسجيل خروج مدير المنصة' }, { status: 403 });
  }
  if (target.role === 'admin' && actor?.role !== 'superadmin') {
    return NextResponse.json(
      { success: false, error: 'فقط مدير المنصة يمكنه تسجيل خروج المشرفين' },
      { status: 403 },
    );
  }

  const revokedAt = new Date().toISOString();
  const { error } = await supabaseServer
    .from('users')
    .update({ sessions_revoked_at: revokedAt })
    .eq('id', id);
  if (error) {
    console.error('[admin/sign-out-all] update failed:', error.message);
    return NextResponse.json({ success: false, error: 'تعذّر تسجيل الخروج' }, { status: 500 });
  }

  // The role/status cache would keep letting this user through for a few more
  // seconds; drop it so the very next request is checked.
  forgetUserAuthCache(id);

  try {
    await supabaseServer.from('audit_events').insert({
      category: 'users',
      action: 'admin_sign_out_all',
      severity: 'notice',
      actor_id: auth.user.id,
      actor_email: auth.user.email ?? null,
      target_type: 'user',
      target_id: id,
      target_label: `${target.name ?? target.email ?? id}`,
      after_data: { sessions_revoked_at: revokedAt, role: target.role },
      source: 'api',
    });
  } catch (auditError) {
    // The revocation stands even if the audit write fails; log loudly instead.
    console.error('[admin/sign-out-all] audit write failed:', auditError);
  }

  return NextResponse.json({ success: true, revoked_at: revokedAt });
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as GET, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as HEAD, apiNotFound as OPTIONS };

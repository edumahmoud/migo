import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { supabaseServer } from '@/lib/supabase-server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';

/**
 * POST /api/admin/users/[id]/status   body: { status: 'active' | 'pending' }
 *
 * Sets users.account_status from the admin user card.
 *   active  : normal access.
 *   pending : STUDENTS only. The student is sent back to the activation page.
 * BLOCKED is the existing ban (POST /api/admin/ban-user, with its cascade and
 * notifications); this route does not duplicate it. Changes are written to
 * audit_events by the users-table trigger (actor comes from the session).
 *
 * Guards: not your own account, never a superadmin, admins only by a
 * superadmin, pending only for students and never for a blocked user.
 */
const Schema = z.object({ status: z.enum(['active', 'pending']) });

export async function POST(request: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const auth = await requireAdmin(request);
  if (!auth.success) return authErrorResponse(auth);
  const { id } = await ctx.params;

  const parsed = Schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ success: false, error: 'الحالة غير صالحة' }, { status: 400 });
  const { status } = parsed.data;

  if (id === auth.user.id) {
    return NextResponse.json({ success: false, error: 'لا يمكنك تغيير حالة حسابك بنفسك' }, { status: 403 });
  }

  const [{ data: target }, { data: actor }] = await Promise.all([
    supabaseServer.from('users').select('id, email, role, account_status').eq('id', id).maybeSingle(),
    supabaseServer.from('users').select('role').eq('id', auth.user.id).maybeSingle(),
  ]);
  if (!target) return NextResponse.json({ success: false, error: 'المستخدم غير موجود' }, { status: 404 });
  if (target.role === 'superadmin') {
    return NextResponse.json({ success: false, error: 'لا يمكن تغيير حالة مدير المنصة' }, { status: 403 });
  }
  if (target.role === 'admin' && actor?.role !== 'superadmin') {
    return NextResponse.json({ success: false, error: 'فقط مدير المنصة يمكنه تغيير حالة المشرفين' }, { status: 403 });
  }

  if (status === 'pending') {
    if (target.role !== 'student') {
      return NextResponse.json({ success: false, error: 'حالة "قيد الانتظار" للطلاب فقط' }, { status: 400 });
    }
    const { data: ban } = await supabaseServer
      .from('banned_users').select('is_active, ban_until').eq('email', target.email).maybeSingle();
    const banned = !!ban && ban.is_active !== false && (!ban.ban_until || new Date(ban.ban_until as string) > new Date());
    if (banned) {
      return NextResponse.json({ success: false, error: 'المستخدم محظور. ألغِ الحظر أولاً' }, { status: 409 });
    }
  }

  if (target.account_status === status) {
    return NextResponse.json({ success: true, status, unchanged: true });
  }
  const { error } = await supabaseServer
    .from('users')
    .update({ account_status: status, updated_at: new Date().toISOString() })
    .eq('id', id);
  if (error) return NextResponse.json({ success: false, error: 'تعذر تحديث الحالة' }, { status: 500 });
  return NextResponse.json({ success: true, status, previous: target.account_status });
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as GET, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as HEAD, apiNotFound as OPTIONS };

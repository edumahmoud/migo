import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { supabaseServer } from '@/lib/supabase-server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';
import { logPaymentEvent } from '@/lib/payment/logger';

interface RouteContext { params: Promise<{ id: string }> }

/**
 * number: fixed amount (EGP) deducted from the teacher on every payment (new subscription and
 *         renewal), on top of the percentage. 0 = none.
 * null:   clears the teacher's own value, so the global default (commission_rates.fixed_amount) applies.
 */
const BodySchema = z.object({
  commission_fixed_amount: z.union([z.number().finite().min(0).max(100000), z.null()]),
});

/**
 * PATCH /api/admin/teachers/[id]/fixed-fee
 *
 * Sets or clears the per-teacher fixed amount. Only users.commission_fixed_amount changes.
 * Existing financial_ledger rows are never touched: the split is calculated on the server when a
 * payment is activated, and past payments keep their recorded split.
 */
export async function PATCH(request: NextRequest, ctx: RouteContext) {
  const auth = await requireAdmin(request);
  if (!auth.success) return authErrorResponse(auth);
  const { id: teacherId } = await ctx.params;

  let body: unknown;
  try { body = await request.json(); } catch {
    return NextResponse.json({ success: false, error: 'صيغة JSON غير صالحة' }, { status: 400 });
  }
  const parsed = BodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { success: false, error: 'المبلغ الثابت يجب أن يكون رقمًا من 0 إلى 100000 أو فارغًا' },
      { status: 400 },
    );
  }
  const value = parsed.data.commission_fixed_amount === null
    ? null
    : Math.round(parsed.data.commission_fixed_amount * 100) / 100;

  const { data: teacher } = await supabaseServer
    .from('users')
    .select('id, role, commission_fixed_amount')
    .eq('id', teacherId)
    .maybeSingle();
  if (!teacher) {
    return NextResponse.json({ success: false, error: 'المدرس غير موجود' }, { status: 404 });
  }
  if ((teacher as { role: string }).role !== 'teacher') {
    return NextResponse.json({ success: false, error: 'المستخدم المحدد ليس مدرس' }, { status: 400 });
  }
  const old = (teacher as { commission_fixed_amount: number | string | null }).commission_fixed_amount;
  const oldNum = old === null || old === undefined ? null : Number(old);
  if (oldNum === value) {
    return NextResponse.json({ success: true, commission_fixed_amount: value, unchanged: true });
  }

  const { error } = await supabaseServer
    .from('users')
    .update({ commission_fixed_amount: value, updated_at: new Date().toISOString() })
    .eq('id', teacherId);
  if (error) {
    logPaymentEvent({
      level: 'error', operation: 'gatewayManagement', success: false,
      message: `Admin ${auth.user.id} FAILED to set commission_fixed_amount for teacher ${teacherId}: ${error.message}`,
    });
    return NextResponse.json({ success: false, error: 'فشل التحديث' }, { status: 500 });
  }
  logPaymentEvent({
    level: 'info', operation: 'gatewayManagement', success: true,
    message: `Admin ${auth.user.id} set commission_fixed_amount=${value} for teacher ${teacherId} (was ${oldNum}). Applies to new payments only.`,
  });
  return NextResponse.json({ success: true, commission_fixed_amount: value });
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as GET, apiNotFound as POST, apiNotFound as PUT, apiNotFound as DELETE, apiNotFound as HEAD, apiNotFound as OPTIONS };

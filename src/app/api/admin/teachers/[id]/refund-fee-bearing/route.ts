import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { supabaseServer } from '@/lib/supabase-server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';
import { logPaymentEvent } from '@/lib/payment/logger';

interface RouteContext { params: Promise<{ id: string }> }

const BodySchema = z.object({
  /** true: this teacher bears the gateway fee on refunds of their sales. */
  bears_refund_gateway_fee: z.boolean(),
});

/**
 * PATCH /api/admin/teachers/[id]/refund-fee-bearing
 *
 * Sets whether this teacher bears the payment-gateway fee when one of their
 * sales is refunded — an agreement between the teacher and the platform, not a
 * consequence of who pressed the refund button. When false (the default) the
 * platform bears the fee for both platform- and teacher-performed refunds.
 *
 * HISTORICAL SAFETY: this updates ONLY users.bears_refund_gateway_fee.
 *  - Refunds already created keep the split recorded on their row.
 *  - Existing teacher_debits rows are never recalculated or deleted.
 *  - Only refunds created after this change read the new value.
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
    return NextResponse.json({ success: false, error: 'القيمة يجب أن تكون صحيحًا أو خطأً' }, { status: 400 });
  }
  const value = parsed.data.bears_refund_gateway_fee;

  const { data: teacher } = await supabaseServer
    .from('users')
    .select('id, role, bears_refund_gateway_fee')
    .eq('id', teacherId)
    .maybeSingle();
  if (!teacher) {
    return NextResponse.json({ success: false, error: 'المعلم غير موجود' }, { status: 404 });
  }
  if ((teacher as { role: string }).role !== 'teacher') {
    return NextResponse.json({ success: false, error: 'المستخدم المحدد ليس معلم' }, { status: 400 });
  }
  const old = Boolean((teacher as { bears_refund_gateway_fee?: boolean | null }).bears_refund_gateway_fee);
  if (old === value) {
    return NextResponse.json({ success: true, bears_refund_gateway_fee: value, unchanged: true });
  }

  const { error } = await supabaseServer
    .from('users')
    .update({ bears_refund_gateway_fee: value, updated_at: new Date().toISOString() })
    .eq('id', teacherId);
  if (error) {
    console.error('[teacher/refund-fee-bearing] update failed:', error.message);
    return NextResponse.json({ success: false, error: 'تعذّر حفظ الإعداد' }, { status: 500 });
  }

  logPaymentEvent({
    level: 'info',
    operation: 'teacher_refund_fee_bearing',
    success: true,
    message: `teacher ${teacherId} bears_refund_gateway_fee: ${old} → ${value}`,
  });

  return NextResponse.json({
    success: true,
    teacher_id: teacherId,
    bears_refund_gateway_fee: value,
    historical_note: 'الاسترجاعات السابقة لا يُعاد حسابها، وديون الرسوم القائمة تبقى كما هي.',
  });
}

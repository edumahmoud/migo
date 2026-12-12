import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { requireEligibleStudent, authErrorResponse } from '@/lib/auth-helpers';
import { checkRateLimitDistributed } from '@/lib/rate-limit-server';

interface RouteContext { params: Promise<{ id: string }> }

/**
 * POST /api/student/orders/[id]/close-checkout
 *
 * The student closed the checkout form. The gateway session dies with the form,
 * so the stored session is dropped here: the next press of «ادفع» starts from a
 * clean order instead of resuming a page that is already dead.
 *
 * Clears the session URL and the attempt timestamp only. `provider_order_ref`
 * stays: it is what tells the pay route that this order may already be paid,
 * and losing it would let a second session be opened for a paid order.
 */
export async function POST(request: NextRequest, ctx: RouteContext) {
  const rl = await checkRateLimitDistributed(request, { maxRequests: 60, windowMs: 10 * 60_000, scope: 'student-orders-close-checkout' });
  if (!rl.allowed) {
    return NextResponse.json(
      { success: false, error: 'محاولات كثيرة، حاول بعد قليل' },
      { status: 429, headers: { 'Retry-After': String(Math.ceil(rl.retryAfterMs / 1000) || 60) } },
    );
  }

  const auth = await requireEligibleStudent(request);
  if (!auth.success) return authErrorResponse(auth);

  const { id: orderId } = await ctx.params;

  const { data: order } = await supabaseServer
    .from('orders')
    .select('id, student_id, status')
    .eq('id', orderId)
    .maybeSingle();

  if (!order || (order as { student_id: string }).student_id !== auth.user.id) {
    return NextResponse.json({ success: false, error: 'الطلب غير موجود' }, { status: 404 });
  }

  // A paid or activated order is not touched: there is nothing to reopen, and
  // clearing its session would only confuse the record of how it was paid.
  const status = String((order as { status?: string }).status ?? '');
  if (status !== 'pending') {
    return NextResponse.json({ success: true, cleared: false, status });
  }

  const { error } = await supabaseServer
    .from('orders')
    .update({
      payment_checkout_url: null,
      payment_attempt_at: null,
      payment_attempt_method: null,
      updated_at: new Date().toISOString(),
    })
    .eq('id', orderId)
    .eq('student_id', auth.user.id)
    .eq('status', 'pending');

  if (error) {
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }

  return NextResponse.json({ success: true, cleared: true });
}

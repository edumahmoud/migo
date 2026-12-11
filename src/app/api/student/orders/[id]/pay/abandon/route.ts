import { NextRequest, NextResponse } from 'next/server';
import { checkRateLimitDistributed } from '@/lib/rate-limit-server';
import { supabaseServer } from '@/lib/supabase-server';
import { requireEligibleStudent, authErrorResponse } from '@/lib/auth-helpers';

/**
 * POST /api/student/orders/[id]/pay/abandon
 *
 * The student closed the card sheet without paying. The gateway session we
 * stored for that attempt (the checkout URL with its public key and client
 * secret) is dead weight from that moment on: Paymob expires an intention
 * quickly, and reusing one is what put students on a form that could never
 * draw. Clearing it means the next open asks the gateway for a fresh intention,
 * which is what the student expects from closing and reopening the sheet.
 *
 * Paymob only. A Paymob intention is short-lived and the order keeps its
 * `provider_order_ref`, so the next attempt can ask Paymob about it. Kashier
 * does not cancel a session when our sheet closes and its sessions stay payable,
 * so clearing one there would risk a second chargeable session for the same
 * order: for any other gateway this endpoint does nothing.
 *
 * What this never touches:
 *   - `provider_order_ref` — the webhook matches a real payment on it, so a
 *     payment that is still being confirmed keeps its reference even if the
 *     sheet closed in the same second.
 *   - Any order that is no longer `pending` — a paid or activated order has
 *     nothing left to abandon.
 *
 * Idempotent: a second call with nothing stored is a success.
 */

interface RouteContext { params: Promise<{ id: string }> }

/** Only a Paymob session is dropped here; see the note at the top. */
function isPaymobCheckoutUrl(url: string | null): boolean {
  if (!url) return false;
  try {
    return new URL(url).hostname.toLowerCase().endsWith('paymob.com');
  } catch {
    return false;
  }
}

export async function POST(request: NextRequest, ctx: RouteContext) {
  const rl = await checkRateLimitDistributed(request, { maxRequests: 30, windowMs: 10 * 60_000, scope: 'student-orders-pay-abandon' });
  if (!rl.allowed) {
    return NextResponse.json({ success: false, error: 'محاولات كثيرة، حاول بعد قليل' }, { status: 429 });
  }

  const auth = await requireEligibleStudent(request);
  if (!auth.success) return authErrorResponse(auth);

  const { id: orderId } = await ctx.params;

  const { data: order, error: orderErr } = await supabaseServer
    .from('orders')
    .select('id, student_id, status, payment_checkout_url, payment_attempt_at, payment_attempt_method')
    .eq('id', orderId)
    .maybeSingle();

  if (orderErr || !order) {
    return NextResponse.json({ success: false, error: 'الطلب غير موجود' }, { status: 404 });
  }

  const o = order as {
    id: string;
    student_id: string;
    status: string;
    payment_checkout_url: string | null;
    payment_attempt_at: string | null;
    payment_attempt_method: string | null;
  };

  if (o.student_id !== auth.user.id) {
    return NextResponse.json({ success: false, error: 'غير مصرح' }, { status: 403 });
  }

  // A payment that already went through keeps everything it stored. Only the
  // unpaid attempt is dropped.
  if (o.status !== 'pending') {
    return NextResponse.json({ success: true, cleared: false, reason: 'order-not-pending' });
  }

  if (!o.payment_checkout_url && !o.payment_attempt_at) {
    return NextResponse.json({ success: true, cleared: false, reason: 'nothing-stored' });
  }

  if (!isPaymobCheckoutUrl(o.payment_checkout_url)) {
    return NextResponse.json({ success: true, cleared: false, reason: 'gateway-not-paymob' });
  }

  // The attempt row is kept and marked closed: dropping the session from the
  // order must not erase the only pointer to it.
  await supabaseServer
    .from('order_payment_attempts')
    .update({ state: 'closed', superseded_at: new Date().toISOString() })
    .eq('order_id', orderId)
    .eq('state', 'active');

  const { error: updateErr } = await supabaseServer
    .from('orders')
    .update({
      payment_checkout_url: null,
      payment_attempt_at: null,
      payment_attempt_method: null,
    })
    .eq('id', orderId)
    .eq('status', 'pending');

  if (updateErr) {
    return NextResponse.json({ success: false, error: 'تعذّر إلغاء الجلسة المحفوظة' }, { status: 500 });
  }

  return NextResponse.json({ success: true, cleared: true });
}

import { NextRequest, NextResponse } from 'next/server';
import { authenticateRequest, authErrorResponse } from '@/lib/auth-helpers';
import { supabaseServer } from '@/lib/supabase-server';
import { creditFromPayment, getBalance } from '@/lib/coins/service';
import { verifyCoinPayment } from '@/lib/coins/provider';

/**
 * POST /api/coins/verify — settle one coin top-up from the provider's own read-back.
 *
 * The in-app sheet calls this when the gateway says the buyer paid. Nothing the browser says is
 * trusted: the provider is asked directly, and the credit happens only when the provider itself
 * reports a paid session whose amount and currency match what the order snapshotted. The credit
 * is idempotent on the order, so a repeated call credits once.
 *
 * Coins only: it reads coin_orders and never touches `orders`, the ledger or the activation RPC.
 */
export async function POST(request: NextRequest) {
  const auth = await authenticateRequest(request);
  if (!auth.success) return authErrorResponse(auth);

  let body: { orderId?: string } = {};
  try { body = (await request.json()) as typeof body; } catch { /* an empty body is refused below */ }
  const orderId = String(body.orderId ?? '');
  if (!orderId) return NextResponse.json({ success: false, error: 'الطلب مطلوب' }, { status: 400 });

  const { data } = await supabaseServer
    .from('coin_orders')
    .select('id, user_id, status, provider, provider_order_ref, provider_payment_ref, gateway_id, price_egp, currency')
    .eq('id', orderId)
    .maybeSingle();

  const order = data as {
    id: string; user_id: string; status: string; provider: string;
    provider_order_ref: string | null; provider_payment_ref: string | null;
    gateway_id: string | null; price_egp: number; currency: string;
  } | null;

  // Another account's order is not "forbidden" to this caller — it simply does not exist for them.
  if (!order || order.user_id !== auth.user.id) {
    return NextResponse.json({ success: false, error: 'الطلب غير موجود' }, { status: 404 });
  }

  if (order.status === 'credited') {
    return NextResponse.json({ success: true, credited: false, balance: await getBalance(order.user_id) });
  }
  if (order.provider === 'sandbox' || order.provider === 'manual') {
    return NextResponse.json({ success: false, error: 'لا يمكن التحقق من هذا الطلب لدى البوابة' }, { status: 409 });
  }
  if (!order.provider_order_ref) {
    return NextResponse.json({ success: false, error: 'الطلب بلا مرجع لدى البوابة' }, { status: 409 });
  }

  let answer: Awaited<ReturnType<typeof verifyCoinPayment>> = null;
  try {
    answer = await verifyCoinPayment({
      provider: order.provider,
      paymentReference: order.provider_payment_ref ?? order.provider_order_ref,
      providerOrderReference: order.provider_order_ref,
      gatewayId: order.gateway_id,
    });
  } catch {
    return NextResponse.json({ success: false, error: 'تعذّر التحقق من البوابة الآن' }, { status: 502 });
  }

  if (!answer) {
    return NextResponse.json({ success: false, error: 'تعذّر التحقق من البوابة الآن' }, { status: 502 });
  }
  if (answer.status !== 'paid' || !answer.transactionId) {
    return NextResponse.json({ success: false, status: answer.status ?? 'pending' }, { status: 200 });
  }
  // The provider's number must match the snapshot, never the browser's.
  if (Number(answer.amount) !== Number(order.price_egp) || answer.currency !== order.currency) {
    return NextResponse.json({ success: false, error: 'المبلغ أو العملة لا يطابقان الطلب' }, { status: 409 });
  }

  try {
    const result = await creditFromPayment({ coinOrderId: order.id, providerTxnId: answer.transactionId });
    return NextResponse.json({ success: true, credited: result.credited, balance: result.balance });
  } catch (error) {
    return NextResponse.json(
      { success: false, error: error instanceof Error ? error.message : 'تعذّر إضافة الرصيد' },
      { status: 409 },
    );
  }
}

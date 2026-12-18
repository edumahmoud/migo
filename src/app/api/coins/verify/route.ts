import { NextRequest, NextResponse } from 'next/server';
import { authenticateRequest, authErrorResponse } from '@/lib/auth-helpers';
import { loadCoinOrder, settleCoinOrder } from '@/lib/coins/settle';

/**
 * POST /api/coins/verify — settle one coin top-up from the provider's own read-back.
 *
 * The in-app sheet calls this when the gateway says the buyer paid. Nothing the browser says is
 * trusted: settleCoinOrder asks the provider directly (retrying a couple of times, because a
 * gateway that has just taken the money often answers "pending" for a moment), checks the amount
 * and currency against the order snapshot, and credits exactly once.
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

  const order = await loadCoinOrder(orderId);
  // Another account's order is not "forbidden" to this caller — it simply does not exist for them.
  if (!order || order.user_id !== auth.user.id) {
    return NextResponse.json({ success: false, error: 'الطلب غير موجود' }, { status: 404 });
  }

  const settlement = await settleCoinOrder(order);
  switch (settlement.outcome) {
    case 'credited':
      return NextResponse.json({ success: true, credited: settlement.credited, balance: settlement.balance });
    case 'pending':
      return NextResponse.json({ success: false, status: settlement.status }, { status: 200 });
    case 'cancelled':
      // A cancelled top-up is not settled from the buyer's side; support re-asks the gateway and
      // delivers it if the payment exists (see the admin verify route).
      return NextResponse.json(
        { success: false, error: 'هذا الطلب ملغي. لو تم خصم المبلغ تواصل مع الدعم لتسليم الكوينز.', code: 'ORDER_CANCELLED' },
        { status: 409 },
      );
    case 'mismatch':
      return NextResponse.json({ success: false, error: 'المبلغ أو العملة لا يطابقان الطلب' }, { status: 409 });
    case 'failed':
      return NextResponse.json({ success: false, error: settlement.error }, { status: 409 });
    default:
      return NextResponse.json({ success: false, error: 'لا يمكن التحقق من هذا الطلب لدى البوابة' }, { status: 409 });
  }
}

import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';
import { loadCoinOrder, settleCoinOrder } from '@/lib/coins/settle';
import { recordCoinOrderFee } from '@/lib/coins/fees';

/**
 * POST /api/admin/coins/orders/[id]/verify — re-ask the gateway about one coin order.
 *
 * The support path for a top-up the automatic rail could not settle: the provider is asked
 * directly (never a reference typed by an admin), the amount and currency are checked against the
 * snapshot, and the credit is exact-once. It is the same settlement the buyer's own confirmation
 * uses — this only lets an admin run it for someone else, which the buyer-scoped endpoint cannot.
 *
 * It is also the recovery for a cancelled-but-paid top-up. `allowCancelled` lets a cancelled order
 * be settled, and only here: the credit still requires the gateway itself to report a paid
 * transaction whose amount and currency match the order, so this cannot mint coins from nothing.
 * The order's ledger row is keyed on the order, so running it twice credits once.
 */
export async function POST(request: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const auth = await requireAdmin(request);
  if (!auth.success) return authErrorResponse(auth);

  const { id } = await ctx.params;
  const order = await loadCoinOrder(id);
  if (!order) return NextResponse.json({ success: false, error: 'الطلب غير موجود' }, { status: 404 });

  const settlement = await settleCoinOrder(order, { allowCancelled: true });
  switch (settlement.outcome) {
    case 'credited': {
      // An order that is already credited still gets its fee read here: the gateway's own figure
      // is what the coin revenue is netted by, and a provider that was down when the credit landed
      // must not leave the top-up looking fee-free until the next daily reconcile. The reason is
      // returned, not swallowed, so a support person can see why a fee is still missing.
      const fee = await recordCoinOrderFee({
        orderId: order.id,
        provider: order.provider,
        gatewayId: order.gateway_id,
        providerTxnId: order.provider_txn_id ?? null,
        priceEgp: Number(order.price_egp),
      });
      return NextResponse.json({
        success: true,
        credited: settlement.credited,
        balance: settlement.balance,
        fee,
        order: { id: order.id, user_id: order.user_id },
      });
    }
    case 'pending':
      return NextResponse.json({ success: false, status: settlement.status }, { status: 200 });
    case 'cancelled':
      // Unreachable with allowCancelled; kept so the switch stays exhaustive if the option changes.
      return NextResponse.json({ success: false, error: 'الطلب ملغي', status: 'cancelled' }, { status: 409 });
    case 'mismatch':
      return NextResponse.json({ success: false, error: 'المبلغ أو العملة لا يطابقان الطلب' }, { status: 409 });
    case 'failed':
      return NextResponse.json({ success: false, error: settlement.error }, { status: 409 });
    default:
      return NextResponse.json({ success: false, error: 'لا يمكن التحقق من هذا الطلب لدى البوابة' }, { status: 409 });
  }
}

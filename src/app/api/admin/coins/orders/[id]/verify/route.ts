import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';
import { loadCoinOrder, settleCoinOrder } from '@/lib/coins/settle';

/**
 * POST /api/admin/coins/orders/[id]/verify — re-ask the gateway about one coin order.
 *
 * The support path for a top-up the automatic rail could not settle: the provider is asked
 * directly (never a reference typed by an admin), the amount and currency are checked against the
 * snapshot, and the credit is exact-once. It is the same settlement the buyer's own confirmation
 * uses — this only lets an admin run it for someone else, which the buyer-scoped endpoint cannot.
 */
export async function POST(request: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const auth = await requireAdmin(request);
  if (!auth.success) return authErrorResponse(auth);

  const { id } = await ctx.params;
  const order = await loadCoinOrder(id);
  if (!order) return NextResponse.json({ success: false, error: 'الطلب غير موجود' }, { status: 404 });

  const settlement = await settleCoinOrder(order);
  switch (settlement.outcome) {
    case 'credited':
      return NextResponse.json({ success: true, credited: settlement.credited, balance: settlement.balance, order: { id: order.id, user_id: order.user_id } });
    case 'pending':
      return NextResponse.json({ success: false, status: settlement.status }, { status: 200 });
    case 'mismatch':
      return NextResponse.json({ success: false, error: 'المبلغ أو العملة لا يطابقان الطلب' }, { status: 409 });
    case 'failed':
      return NextResponse.json({ success: false, error: settlement.error }, { status: 409 });
    default:
      return NextResponse.json({ success: false, error: 'لا يمكن التحقق من هذا الطلب لدى البوابة' }, { status: 409 });
  }
}

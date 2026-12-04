/**
 * Keep `payments` and `orders` in step with a completed refund.
 *
 * A refund finishes inside the `finalize_refund` RPC, which flips the ledger row
 * to `refunded` when the whole amount came back. The gateway payment and the
 * order never followed, so a fully refunded purchase still read as "paid" on
 * every invoice and admin screen.
 *
 * Rules:
 *  - An order is `refunded` only when every piastre of its ledger row came back.
 *  - A payment is `refunded` only when every order it paid is refunded. One
 *    checkout can pay several courses, and refunding one course must not touch
 *    the others.
 *  - A partial refund leaves the order `paid`: `orders.status` has no partial
 *    value (CHECK: pending | paid | failed | cancelled | refunded) and adding one
 *    is a schema decision, not a side effect of this fix. The refunds table
 *    already carries the partial amount and its split.
 */
import { supabaseServer } from '@/lib/supabase-server';
import { recordRefundDebit } from '@/lib/finance/teacher-debits';

export type RefundStatusTarget = 'refunded' | 'paid';

export interface RefundStatusRow {
  order_id: string | null;
  /** What the order charged. */
  gross: number | string | null;
  /** What came back as completed refunds. */
  refunded: number | string | null;
}

export interface RefundStatusDecision {
  orders: Map<string, RefundStatusTarget>;
  payment: RefundStatusTarget;
}

const cents = (n: number | string | null | undefined): number => Math.round(Number(n ?? 0) * 100);

/** Pure: decide the status of each order and of the payment that covered them. */
export function resolveRefundStatus(rows: RefundStatusRow[]): RefundStatusDecision {
  const perOrder = new Map<string, { grossC: number; refundedC: number }>();
  for (const row of rows) {
    if (!row.order_id) continue;
    const current = perOrder.get(row.order_id) ?? { grossC: 0, refundedC: 0 };
    current.grossC += cents(row.gross);
    current.refundedC += cents(row.refunded);
    perOrder.set(row.order_id, current);
  }

  const orders = new Map<string, RefundStatusTarget>();
  let allRefunded = perOrder.size > 0;
  for (const [orderId, v] of perOrder) {
    const fullyRefunded = v.grossC > 0 && v.refundedC >= v.grossC;
    orders.set(orderId, fullyRefunded ? 'refunded' : 'paid');
    if (!fullyRefunded) allRefunded = false;
  }
  return { orders, payment: allRefunded ? 'refunded' : 'paid' };
}

export interface RefundStatusSync {
  order_ids: string[];
  payment_status?: RefundStatusTarget;
}

/** Read the money for one payment, then apply the decision to orders + payment. */
export async function syncRefundStatusForPayment(
  paymentId: string | null | undefined
): Promise<RefundStatusSync> {
  if (!paymentId) return { order_ids: [] };

  const { data: ledgerRows, error } = await supabaseServer
    .from('financial_ledger')
    .select('id, order_id, gross_amount')
    .eq('payment_id', paymentId);
  if (error || !ledgerRows || ledgerRows.length === 0) {
    if (error) console.warn('[refund-status] ledger lookup failed:', error.message);
    return { order_ids: [] };
  }

  const ledgerIds = (ledgerRows as Array<{ id: string }>).map((r) => r.id);
  const { data: refundRows } = await supabaseServer
    .from('refunds')
    .select('ledger_id, amount')
    .in('ledger_id', ledgerIds)
    .eq('status', 'completed');

  const refundedByLedger = new Map<string, number>();
  for (const r of (refundRows ?? []) as Array<{ ledger_id: string; amount: number | string }>) {
    refundedByLedger.set(r.ledger_id, (refundedByLedger.get(r.ledger_id) ?? 0) + Number(r.amount));
  }

  const decision = resolveRefundStatus(
    (ledgerRows as Array<{ id: string; order_id: string | null; gross_amount: number | string }>).map((l) => ({
      order_id: l.order_id,
      gross: l.gross_amount,
      refunded: refundedByLedger.get(l.id) ?? 0,
    }))
  );

  const touched: string[] = [];
  const now = new Date().toISOString();
  for (const [orderId, status] of decision.orders) {
    const { error: orderErr } = await supabaseServer
      .from('orders')
      .update({ status, updated_at: now })
      .eq('id', orderId)
      .eq('status', 'paid'); // never rewrite a cancelled or already-refunded order
    if (orderErr) console.warn('[refund-status] order update failed:', orderErr.message);
    else if (status === 'refunded') touched.push(orderId);
  }

  const { error: paymentErr } = await supabaseServer
    .from('payments')
    .update({ status: decision.payment })
    .eq('id', paymentId);
  if (paymentErr) {
    console.warn('[refund-status] payment update failed:', paymentErr.message);
    return { order_ids: touched };
  }
  return { order_ids: touched, payment_status: decision.payment };
}

/** Same sync, starting from a refund id (both refund paths call the RPC by refund id). */
export async function syncRefundStatusByRefund(refundId: string): Promise<RefundStatusSync> {
  const { data: refund, error } = await supabaseServer
    .from('refunds')
    .select('payment_id')
    .eq('id', refundId)
    .maybeSingle();
  if (error || !refund) {
    if (error) console.warn('[refund-status] refund lookup failed:', error.message);
    return { order_ids: [] };
  }
  // The gateway fee a teacher bears becomes a real debit (idempotent by refund).
  try {
    await recordRefundDebit(refundId);
  } catch (e) {
    console.warn('[refund-status] debit booking failed (non-fatal):', e instanceof Error ? e.message : e);
  }
  return syncRefundStatusForPayment((refund as { payment_id: string | null }).payment_id);
}

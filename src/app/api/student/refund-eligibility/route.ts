import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { requireStudent, authErrorResponse } from '@/lib/auth-helpers';
import { getRefundRequestWindowHours } from '@/lib/finance/refund-window';

/**
 * GET /api/student/refund-eligibility
 *
 * For each of the student's paid purchases, what the course card should offer:
 *   can_request → inside the request window and nothing open
 *   requested   → an open request is waiting for review
 *   approved    → the request was approved (the admin still runs the refund)
 *   rejected    → rejected and the window has passed
 *   refunded    → the purchase was refunded and the money moved (a completed refund row)
 *   refund_pending → a refund is running at the gateway; the money has not moved yet
 *   refund_failed  → the attempt failed: the purchase stands and the student keeps the course
 *   closed      → outside the request window, so the card keeps "ترك المقرر"
 *
 * The POST route re-checks everything; this only decides what the UI shows.
 */
export type RefundEligibilityState = 'can_request' | 'requested' | 'approved' | 'rejected' | 'refunded' | 'refund_pending' | 'refund_failed' | 'closed';

export async function GET(request: NextRequest) {
  const auth = await requireStudent(request);
  if (!auth.success) return authErrorResponse(auth);

  const windowHours = await getRefundRequestWindowHours();

  const { data: orderRows } = await supabaseServer
    .from('orders')
    .select('id, subject_id, status, paid_at, activated_at')
    .eq('student_id', auth.user.id)
    .in('status', ['paid', 'settled'])
    .order('created_at', { ascending: false });

  const orders = (orderRows ?? []) as Array<{
    id: string; subject_id: string; status: string; paid_at: string | null; activated_at: string | null;
  }>;
  if (orders.length === 0) {
    return NextResponse.json({ success: true, window_hours: windowHours, subjects: {} });
  }

  const orderIds = orders.map((o) => o.id);
  const [ledgers, refunds, requests] = await Promise.all([
    supabaseServer.from('financial_ledger').select('order_id, status').in('order_id', orderIds),
    // The refund's own status decides what the student reads: a failed attempt is not a refund.
    supabaseServer.from('refunds').select('order_id, status').in('order_id', orderIds),
    supabaseServer
      .from('refund_requests')
      .select('order_id, status, created_at')
      .eq('student_id', auth.user.id)
      .order('created_at', { ascending: false }),
  ]);

  const ledgerStatus = new Map(((ledgers.data ?? []) as Array<{ order_id: string; status: string }>).map((l) => [l.order_id, l.status]));
  // Only a completed refund makes an order refunded; a pending one is in progress, and a failed
  // one means the money did not move — the purchase stands.
  const refundRows = (refunds.data ?? []) as Array<{ order_id: string; status: string }>;
  const refundedOrders = new Set(refundRows.filter((r) => r.status === 'completed').map((r) => r.order_id));
  const refundPendingOrders = new Set(refundRows.filter((r) => r.status === 'pending').map((r) => r.order_id));
  const refundFailedOrders = new Set(refundRows.filter((r) => r.status === 'failed').map((r) => r.order_id));
  const requestStatus = new Map<string, string>();
  for (const r of ((requests.data ?? []) as Array<{ order_id: string; status: string }>)) {
    if (!requestStatus.has(r.order_id)) requestStatus.set(r.order_id, r.status);
  }

  const subjects: Record<string, { order_id: string; state: RefundEligibilityState }> = {};
  for (const order of orders) {
    if (subjects[order.subject_id]) continue; // newest paid order per course wins
    const ledger = ledgerStatus.get(order.id);
    const req = requestStatus.get(order.id);
    const anchorIso = order.activated_at || order.paid_at;
    const insideWindow = anchorIso ? (Date.now() - new Date(anchorIso).getTime()) <= windowHours * 3600_000 : false;

    let state: RefundEligibilityState;
    if (refundedOrders.has(order.id) || ledger === 'refunded') state = 'refunded';
    else if (refundPendingOrders.has(order.id) || ledger === 'refund_pending') state = 'refund_pending';
    else if (refundFailedOrders.has(order.id)) state = 'refund_failed';
    else if (req === 'pending') state = 'requested';
    else if (req === 'approved') state = 'approved';
    else if (req === 'rejected') state = insideWindow ? 'can_request' : 'rejected';
    else state = insideWindow ? 'can_request' : 'closed';

    subjects[order.subject_id] = { order_id: order.id, state };
  }

  return NextResponse.json({ success: true, window_hours: windowHours, subjects });
}

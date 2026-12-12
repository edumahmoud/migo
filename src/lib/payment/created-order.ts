/**
 * Reading the answer of POST /api/student/orders for one subject.
 *
 * The endpoint answers with two buckets and they are keyed differently:
 *
 *   created_orders  a brand-new order        -> { id: '<uuid>', ... }
 *   skipped_orders  the student already had a pending order for that subject
 *                                            -> { order_id: '<uuid>', ... }
 *
 * Both mean "there is an order waiting to be paid", so the payment dialog has
 * to open for either one. Reading only `id` silently dropped the second case
 * and the screen showed an error instead of the checkout.
 */

export interface ResolvedOrder {
  orderId: string;
  amount: number;
  baseAmount?: number;
  feesTotal?: number;
  grandTotal?: number;
  currency?: string;
  feesBreakdown?: unknown[];
  /** A zero-price order activates on the spot, so there is nothing to pay. */
  activated?: boolean;
  periodDays?: number;
  /** The plan's duration, so the payment dialog can name the subscription. */
  planDurationDays?: number;
}

type OrderRow = Record<string, unknown> & { subject_id?: string; id?: string; order_id?: string };

export interface CreateOrderResponse {
  created_orders?: OrderRow[];
  skipped_orders?: OrderRow[];
}

function num(value: unknown): number | undefined {
  if (value === null || value === undefined) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export function resolveCreatedOrder(json: CreateOrderResponse, subjectId: string): ResolvedOrder | null {
  const row = [...(json.created_orders ?? []), ...(json.skipped_orders ?? [])]
    .find((candidate) => candidate.subject_id === subjectId);
  if (!row) return null;

  // New orders carry `id`; a pending order that was skipped carries `order_id`.
  const orderId = row.id ?? row.order_id;
  if (!orderId) return null;

  return {
    orderId: String(orderId),
    amount: num(row.amount) ?? 0,
    baseAmount: num(row.base_amount),
    feesTotal: num(row.fees_total),
    grandTotal: num(row.grand_total),
    currency: row.currency === undefined || row.currency === null ? undefined : String(row.currency),
    feesBreakdown: Array.isArray(row.fees_breakdown) ? (row.fees_breakdown as unknown[]) : undefined,
    activated: row.activated === true,
    periodDays: num(row.period_days),
    planDurationDays: num(row.plan_duration_days),
  };
}

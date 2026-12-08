/**
 * One pending order per (student, subject).
 *
 * The route already reuses a pending order it can see, but two requests that
 * arrive together (a double tap, a retry, a refresh racing the first call) both
 * pass that read and both insert — two payable orders for one course. The
 * database is the only place that can settle the race, so a partial unique
 * index covers `status = 'pending'` and the route treats its refusal as "use
 * the order that already exists", never as an error.
 *
 * Paid / cancelled / failed orders are outside the index: history and retries
 * after a failed attempt keep working exactly as before.
 */
export const PENDING_ORDER_UNIQUE_INDEX = 'orders_one_pending_per_subject';

export function isDuplicatePendingOrderError(
  err: { code?: string; message?: string; details?: string } | null | undefined,
): boolean {
  if (!err) return false;
  const text = `${err.message ?? ''} ${err.details ?? ''}`;
  if (err.code === '23505' && text.includes(PENDING_ORDER_UNIQUE_INDEX)) return true;
  return text.includes(PENDING_ORDER_UNIQUE_INDEX);
}

/**
 * What `apply_refund_recoveries` would take from a payout, without writing.
 *
 * The database function walks the teacher's completed refunds that were paid
 * out before the refund happened (teacher_was_settled) and still owe money
 * (teacher_recovered < teacher_part), oldest first, taking as much as the
 * payout can cover and never more than what is available. This mirrors that
 * loop so the admin sees the deduction before confirming the transfer.
 *
 * It is a preview only: the settlement still calls the database function, which
 * stays the single authority for what is actually deducted.
 */
export interface RefundRecoveryRow {
  teacherPart: number;
  teacherRecovered: number;
}

export function previewRefundRecovery(rows: RefundRecoveryRow[], available: number): number {
  const cap = Number.isFinite(available) && available > 0 ? available : 0;
  let left = cap;
  let total = 0;
  for (const row of rows) {
    if (left <= 0) break;
    const owed = Math.round((Number(row.teacherPart) - Number(row.teacherRecovered)) * 100) / 100;
    if (!Number.isFinite(owed) || owed <= 0) continue;
    const take = Math.min(owed, left);
    total += take;
    left = Math.round((left - take) * 100) / 100;
  }
  return Math.round(total * 100) / 100;
}

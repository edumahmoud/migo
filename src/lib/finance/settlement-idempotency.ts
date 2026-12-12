/**
 * The idempotency key for a manual settlement.
 *
 * Deterministic on purpose: the same teacher, the same amount and the same set
 * of ledger rows always produce the same key, so a second submission (a double
 * click, a second tab, two admins at once) collides with the UNIQUE constraint
 * on teacher_payouts.idempotency_key instead of creating a second payout.
 * It must never contain a timestamp: a clock value makes every submission
 * unique and defeats the constraint it exists for.
 */
export function buildSettlementIdempotencyKey(teacherId: string, amount: number, ledgerIds: string[]): string {
  const ids = [...new Set(ledgerIds)].sort().join(',');
  return `settle_${teacherId}_${amount.toFixed(2)}_${ids}`;
}

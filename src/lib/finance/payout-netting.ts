/**
 * A sale's teacher share is what a payout may pay, but a completed refund takes
 * part of that share back (pro rata to the refunded amount, exactly the split
 * `splitRefund` wrote into `refunds.teacher_part`). The ledger row itself stays
 * `paid` on a partial refund, so every payout-side reader has to net it out.
 *
 * The gateway-fee part of a refund is deliberately left alone here: when the
 * teacher bears it, `teacher_debits` already carries it, and subtracting it in
 * both places would charge the fee twice.
 */

const money = (n: number): number => Math.round(n * 100) / 100;

/** The teacher share a single refund of `refundAmount` takes back. */
export function refundedShare(teacherShare: number, gross: number, refundAmount: number): number {
  if (!(gross > 0) || !(refundAmount > 0)) return 0;
  const part = money(teacherShare * (refundAmount / gross));
  return Math.min(part, teacherShare);
}

/** The teacher share left after every completed refund on the same sale. */
export function netShareAfterRefunds(teacherShare: number, gross: number, refundAmounts: number[]): number {
  const taken = refundAmounts.reduce((sum, a) => sum + refundedShare(teacherShare, gross, a), 0);
  return Math.max(0, money(teacherShare - Math.min(taken, teacherShare)));
}

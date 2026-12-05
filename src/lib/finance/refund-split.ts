/**
 * Who bears what when a course is refunded.
 *
 *  - The student always gets the full refunded amount; the teacher's share of that
 *    sale is reversed and the platform returns its commission.
 *  - The gateway fee is an agreement per teacher (`users.bears_refund_gateway_fee`,
 *    v235): when it is on, that teacher returns share + gateway fee whoever performs
 *    the refund; when it is off (the default) the platform bears the fee in both
 *    cases. Who pressed the button no longer decides.
 *
 * "Fee" is the payment gateway fee only. Amounts are for the refunded amount (pro rata
 * when only part of a row is refunded).
 */
export type RefundRole = 'admin' | 'superadmin' | 'teacher' | 'agent';
export type FeeBearer = 'platform' | 'teacher';

export interface RefundSplit {
  feeBearer: FeeBearer;
  /** What the teacher gives back: their share, plus the gateway fee when the teacher bears it. */
  teacherPart: number;
  /** The share part of teacherPart (the earnings that are cancelled). */
  teacherShare: number;
  /** The gateway fee part of teacherPart (0 when the platform bears the fee). */
  teacherFee: number;
  /** What the platform gives back (its commission). */
  platformPart: number;
  gatewayFee: number;
}

function money(n: number): number { return Math.round(n * 100) / 100; }

export function splitRefund(i: {
  /** The teacher's per-teacher setting (users.bears_refund_gateway_fee). */
  teacherBearsFee: boolean;
  gross: number;
  amount: number;
  teacherShare: number;
  gatewayFee: number;
}): RefundSplit {
  const ratio = i.gross > 0 ? i.amount / i.gross : 0;
  const teacherShare = money(i.teacherShare * ratio);
  const gatewayFee = money(i.gatewayFee * ratio);
  const feeBearer: FeeBearer = i.teacherBearsFee ? 'teacher' : 'platform';
  const teacherFee = feeBearer === 'teacher' ? gatewayFee : 0;
  const teacherPart = money(teacherShare + teacherFee);
  return { feeBearer, teacherPart, teacherShare, teacherFee, platformPart: money(i.amount - teacherPart), gatewayFee };
}

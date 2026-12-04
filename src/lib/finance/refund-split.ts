/**
 * Who bears what when a course is refunded.
 *
 *  - Platform (admin / superadmin): the student gets the full amount, the teacher's
 *    share of that sale is reversed, the platform bears the gateway fee.
 *  - Teacher, or an agent acting for a teacher: that teacher also bears the gateway fee.
 *    The teacher returns share + gateway fee; the platform returns its commission only.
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

export function splitRefund(i: { role: RefundRole; gross: number; amount: number; teacherShare: number; gatewayFee: number }): RefundSplit {
  const ratio = i.gross > 0 ? i.amount / i.gross : 0;
  const teacherShare = money(i.teacherShare * ratio);
  const gatewayFee = money(i.gatewayFee * ratio);
  const feeBearer: FeeBearer = i.role === 'teacher' || i.role === 'agent' ? 'teacher' : 'platform';
  const teacherFee = feeBearer === 'teacher' ? gatewayFee : 0;
  const teacherPart = money(teacherShare + teacherFee);
  return { feeBearer, teacherPart, teacherShare, teacherFee, platformPart: money(i.amount - teacherPart), gatewayFee };
}

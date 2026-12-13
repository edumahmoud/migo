/**
 * Who bears what when a course is refunded.
 *
 *  - The student always gets the full refunded amount; the teacher's share of that
 *    sale is reversed and the platform returns its commission.
 *  - The gateway fee follows the one setting there is: the percentage of the fee the
 *    teacher bears (`users.gateway_fee_teacher_share`, falling back to the deducted fee
 *    row's `teacher_share_percent`). 0 = the platform carries it all, 100 = the teacher
 *    carries it all, anything in between splits it on that percentage. Who pressed the
 *    button does not decide.
 *
 * "Fee" is the payment gateway fee only. Amounts are for the refunded amount (pro rata
 * when only part of a row is refunded).
 */
export type RefundRole = 'admin' | 'superadmin' | 'teacher' | 'agent';
export type FeeBearer = 'platform' | 'teacher';

export interface RefundSplit {
  /** Who bears any part of the fee: the teacher when the percentage is above zero. */
  feeBearer: FeeBearer;
  /** The percentage used, after clamping to 0-100. */
  teacherSharePct: number;
  /** What the teacher gives back: their share, plus the part of the gateway fee they bear. */
  teacherPart: number;
  /** The share part of teacherPart (the earnings that are cancelled). */
  teacherShare: number;
  /** The gateway fee part of teacherPart (0 when the platform bears it all). */
  teacherFee: number;
  /** What the platform gives back (its commission plus the fee share it bears). */
  platformPart: number;
  gatewayFee: number;
}

function money(n: number): number { return Math.round(n * 100) / 100; }

export function splitRefund(i: {
  /** The percentage of the gateway fee the teacher bears (0-100). */
  teacherSharePct: number;
  gross: number;
  amount: number;
  teacherShare: number;
  gatewayFee: number;
}): RefundSplit {
  const ratio = i.gross > 0 ? i.amount / i.gross : 0;
  const teacherShare = money(i.teacherShare * ratio);
  const gatewayFee = money(i.gatewayFee * ratio);
  const teacherSharePct = Math.min(Math.max(Number(i.teacherSharePct) || 0, 0), 100);
  const teacherFee = money(gatewayFee * teacherSharePct / 100);
  const teacherPart = money(teacherShare + teacherFee);
  return {
    feeBearer: teacherSharePct > 0 ? 'teacher' : 'platform',
    teacherSharePct,
    teacherPart,
    teacherShare,
    teacherFee,
    platformPart: money(i.amount - teacherPart),
    gatewayFee,
  };
}

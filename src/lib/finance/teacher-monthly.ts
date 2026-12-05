/**
 * Teacher monthly reconciliation — DISPLAY ONLY.
 *
 * The teacher finance section sums every `financial_ledger` row, including rows
 * that were refunded later: the ledger keeps its snapshot, so a refunded sale
 * still contributes its teacher share to "مستحقاتي". This module derives the
 * other half of the picture — what came back as refunds inside the same Cairo
 * calendar month — so the page can show, and visibly reconcile:
 *
 *   أرباح الشهر (earned) − المرتجعات (refunds) = صافي الشهر (net)
 *
 * Nothing here writes, and nothing here feeds a payout. Payout eligibility stays
 * exactly where it was (`financial_ledger` status = paid/settled).
 */
import { cairoDay } from './statement';

export interface MonthlyLedgerRow {
  created_at: string;
  teacher_share: number | string | null;
  gross_amount: number | string | null;
  status: string;
}

export interface MonthlyRefundRow {
  created_at: string;
  /** When the money actually moved. A refund started on the 31st and finished
   *  on the 1st belongs to the month it finished in. */
  completed_at?: string | null;
  amount: number | string | null;
  teacher_part: number | string | null;
  /** The gateway fee part of teacher_part (0 when the platform bore it). */
  teacher_fee?: number | string | null;
  status: string;
}

export interface MonthlyReconcile {
  /** YYYY-MM, Cairo calendar. */
  month: string;
  /** Sum of teacher_share over every ledger row of the month (refunded ones included). */
  earned: number;
  /** Sum of gross_amount over every ledger row of the month. */
  gross: number;
  /** Sum of teacher_part over completed refunds of the month. */
  refunds: number;
  /** The share part of `refunds` (earnings cancelled, no gateway fee). */
  refundShare: number;
  /** The gateway-fee part of `refunds`: fees the teacher bore on refunds this month. */
  refundFees: number;
  /** Sum of the full refunded amount over completed refunds of the month. */
  refundsGross: number;
  /** Number of completed refunds of the month. */
  refundCount: number;
  /** Sum of teacher_part over refunds still in flight (not deducted yet). */
  pendingRefunds: number;
  /** earned − refunds. */
  net: number;
}

const toCents = (n: number | string | null | undefined): number => Math.round(Number(n ?? 0) * 100);
const fromCents = (c: number): number => Math.round(c) / 100;

/** 'YYYY-MM' for the given instant in Cairo time (the app's calendar). */
export function cairoMonth(now: Date = new Date()): string {
  return cairoDay(now.toISOString()).slice(0, 7);
}

/** First and last Cairo calendar day of a 'YYYY-MM' month. */
export function monthRange(month: string): { from: string; to: string } {
  const [y, m] = month.split('-').map(Number);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(lastDay).padStart(2, '0')}` };
}

/** The month right before the given one. */
export function previousMonth(month: string): string {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 2, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** A month key is valid when it is a real 'YYYY-MM'. */
export function isValidMonth(month: string | null | undefined): month is string {
  return !!month && /^\d{4}-(0[1-9]|1[0-2])$/.test(month);
}

/**
 * Reconcile one Cairo calendar month.
 *
 * Rows are matched by their Cairo calendar day, so a payment at 00:30 on the
 * 1st lands in the month a human would put it in, not in the UTC month.
 */
export function reconcileMonth(input: {
  month: string;
  ledger: MonthlyLedgerRow[];
  refunds: MonthlyRefundRow[];
}): MonthlyReconcile {
  const { month } = input;
  let earnedC = 0;
  let grossC = 0;
  for (const row of input.ledger) {
    if (cairoMonth(new Date(row.created_at)) !== month) continue;
    earnedC += toCents(row.teacher_share);
    grossC += toCents(row.gross_amount);
  }

  let refundsC = 0;
  let feesC = 0;
  let refundsGrossC = 0;
  let pendingC = 0;
  let refundCount = 0;
  for (const row of input.refunds) {
    // Completed refunds are dated by completion (when the money moved); a
    // still-pending one has no completion date and is dated by creation.
    const when = row.status === 'completed' ? (row.completed_at ?? row.created_at) : row.created_at;
    if (cairoMonth(new Date(when)) !== month) continue;
    if (row.status === 'completed') {
      refundsC += toCents(row.teacher_part);
      feesC += toCents(row.teacher_fee);
      refundsGrossC += toCents(row.amount);
      refundCount += 1;
    } else if (row.status === 'pending') {
      pendingC += toCents(row.teacher_part);
    }
  }

  return {
    month,
    earned: fromCents(earnedC),
    gross: fromCents(grossC),
    refunds: fromCents(refundsC),
    refundShare: fromCents(refundsC - feesC),
    refundFees: fromCents(feesC),
    refundsGross: fromCents(refundsGrossC),
    refundCount,
    pendingRefunds: fromCents(pendingC),
    net: fromCents(earnedC - refundsC),
  };
}

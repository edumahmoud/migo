/**
 * Finance dashboard maths (pure functions, no I/O). All money is handled in integer piastres per order
 * so the cards, the income statement and the check line add up exactly.
 *
 * Income statement for a period:
 *   gross collected (what students paid, incl. any fee surcharge)
 *   - gateway fees (per-order saved snapshot; a refunded order only when the gateway charges it)
 *   - refunds
 *   = net received
 *   - teachers' share
 *   = platform gross income
 *   - the gateway fee of refunded orders, when the gateway charges it (see refund-fee-policy.ts)
 *   - expenses (recurring ones counted once per occurrence inside the period)
 *   = net profit
 *
 * Whether a refunded order still costs its gateway fee is not our assumption to make: it is what the
 * gateway does, and it lives in refund-fee-policy.ts. The default there follows Kashier's published
 * terms — "Refunded and failed payments are not charged" — so a refund row adds no fee to `feesC` and
 * nothing to `refundFeesC`: the student got every piastre back, the teacher's share and the platform's
 * commission were reversed, and the fee went back with the money. Flip REFUND_FEE_POLICY to 'charged'
 * and the fee of a refunded order is a cost again, with every total below following on its own.
 *
 * Check: (gross collected - gateway fees - refunds) = teachers' share + platform gross income - refund fees.
 *
 * A deducted gateway fee is taken out of the platform's share. It is usually posted to the ledger after
 * the row was priced (the gateway only reports it with the transaction), so the stored shares still add
 * up to the full collected amount. `classifyRow` takes that fee out of the side that bears it, otherwise
 * the fee would be counted twice: as a cost off the collected money and as platform income it never keeps.
 */

import { refundFeeIsLost } from './refund-fee-policy';

export const toCents = (n: number | string | null | undefined): number => Math.round(Number(n ?? 0) * 100);
export const fromCents = (c: number): number => Math.round(c) / 100;

export type Group = 'hour' | 'day' | 'month' | 'year';

export interface LedgerInput {
  id: string;
  order_id: string | null;
  student_id: string | null;
  subject_id: string | null;
  teacher_id: string | null;
  gateway_id: string | null;
  status: string;
  created_at: string;
  updated_at?: string;
  gross_amount: number | string;
  teacher_share: number | string;
  platform_share: number | string;
  gateway_fee: number | string;
  gateway_fee_mode: string | null;
  gateway_fee_platform?: number | string | null;
}

export interface OrderFeeInfo {
  /** Gateway fee saved on the order (null = no gateway data). */
  fee: number | null;
  /** Course price without any fee surcharge (null = unknown). */
  base: number | null;
}

export interface ExpenseInput {
  id: string;
  title: string;
  category: string;
  amount: number | string;
  expense_date: string; // YYYY-MM-DD
  recurrence: 'none' | 'monthly' | 'yearly';
  recurrence_end: string | null;
}

export interface Occurrence { date: string; amountCents: number; category: string; expenseId: string; title: string }

const pad = (n: number) => String(n).padStart(2, '0');

/** Dates (YYYY-MM-DD) an expense falls on inside [from, to]. Monthly/yearly repeat on the same day (clamped to month end). */
export function expenseOccurrences(e: ExpenseInput, from: string, to: string): Occurrence[] {
  const amountCents = toCents(e.amount);
  const out: Occurrence[] = [];
  const push = (date: string) => { if (date >= from && date <= to) out.push({ date, amountCents, category: e.category, expenseId: e.id, title: e.title }); };
  if (e.recurrence === 'none') { push(e.expense_date); return out; }
  const [y0, m0, d0] = e.expense_date.split('-').map(Number);
  const last = e.recurrence_end && e.recurrence_end < to ? e.recurrence_end : to;
  const step = e.recurrence === 'monthly' ? 1 : 12;
  for (let k = 0, guard = 0; guard < 1200; k += step, guard++) {
    const total = (y0 * 12 + (m0 - 1)) + k;
    const y = Math.floor(total / 12), m = (total % 12) + 1;
    const dim = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const date = `${y}-${pad(m)}-${pad(Math.min(d0, dim))}`;
    if (date > last) break;
    push(date);
  }
  return out;
}

export function groupKey(date: string, group: Group): string {
  return group === 'day' ? date.slice(0, 10) : group === 'month' ? date.slice(0, 7) : date.slice(0, 4);
}

export interface StatementTotals {
  grossC: number; feesC: number; refundsC: number; netReceivedC: number; teachersC: number;
  /** Gateway fees charged on orders that were later refunded — paid, never returned. */
  refundFeesC: number;
  platformGrossC: number; expensesC: number; netProfitC: number; courseRevenueC: number; platformSharePaidC: number;
  paidCount: number; refundCount: number; pendingCount: number; failedCount: number;
  uniqueStudents: number; coursesSold: number; renewals: number; newSubs: number;
  noGatewayDataCount: number; noGatewayDataGrossC: number;
  checkDiffC: number; checkOk: boolean; marginPct: number | null;
}

export interface PerRow {
  row: LedgerInput; grossC: number; feeC: number; teacherC: number; platformC: number; baseC: number;
  /** The gateway's provider name ('kashier', 'paymob'), when the caller knows it. Decides the refund-fee policy. */
  provider?: string | null;
  kind: 'paid' | 'refund' | 'pending' | 'failed'; renewal: boolean; noGatewayData: boolean; feeMode: 'on_top' | 'deducted' | 'none';
  /** What came back on a row that is still `paid` (partial refunds). Zero on every other row. */
  refundedCents: number; refundedTeacherCents: number; refundedPlatformCents: number;
}

/**
 * Completed refunds recorded against one ledger row.
 *
 * A partial refund leaves the ledger row `paid`: the money that came back lives in
 * `refunds`, with the split the refund was executed with (`teacher_part`,
 * `platform_part`). Those parts always add up to the refunded amount, so the
 * platform keeps `platformC - refundedPlatformCents` and the teacher keeps
 * `teacherC - refundedTeacherCents` of that row.
 */
export interface RefundInfo { amountCents: number; teacherCents: number; platformCents: number }

/**
 * The deducted gateway fee that the stored shares still contain, in piastres.
 *
 * A deducted fee is usually known only once the gateway reports it, so it is posted to the ledger
 * after the row was priced and `teacher_share + platform_share` still add up to the gross. A row that
 * was priced with the fee already known adds up to gross − fee instead, and has nothing to take out.
 * The ledger says which side bears it (`gateway_fee_platform`); the teacher bears the rest, and the
 * platform bears all of it when the split was never recorded.
 */
export function deductedFeeInShares(
  row: Pick<LedgerInput, 'gross_amount' | 'teacher_share' | 'platform_share' | 'gateway_fee' | 'gateway_fee_mode' | 'gateway_fee_platform'>,
): { insideC: number; fromPlatformC: number } {
  const feeC = row.gateway_fee_mode === 'deducted' ? toCents(row.gateway_fee) : 0;
  const sharesC = toCents(row.teacher_share) + toCents(row.platform_share);
  if (feeC <= 0 || sharesC !== toCents(row.gross_amount)) return { insideC: 0, fromPlatformC: 0 };
  const platformC = row.gateway_fee_platform == null ? feeC : toCents(row.gateway_fee_platform);
  return { insideC: feeC, fromPlatformC: Math.min(Math.max(platformC, 0), feeC) };
}

/** Classify one ledger row. platformC = the platform's own income, after taking out the gateway fee that the platform share still contains for on-top orders and the deducted fee posted after the row was priced. */
export function classifyRow(row: LedgerInput, info: OrderFeeInfo | undefined, renewal: boolean, refund?: RefundInfo, provider?: string | null): PerRow {
  const grossC = toCents(row.gross_amount);
  const teacherStoredC = toCents(row.teacher_share);
  const platformStoredC = toCents(row.platform_share);
  const deducted = row.gateway_fee_mode === 'deducted';
  let feeC = 0; let noGatewayData = false; let feeMode: PerRow['feeMode'] = 'none';
  if (deducted) { feeC = toCents(row.gateway_fee); feeMode = 'deducted'; }
  else if (info && info.fee !== null) { feeC = toCents(info.fee); feeMode = feeC > 0 ? 'on_top' : 'none'; }
  else noGatewayData = true;
  // on-top fees are inside platform_share (as "other fees"); a deducted fee is normally taken out of it
  // when the row is priced, and taken out here when it was posted afterwards.
  const feeInside = deductedFeeInShares(row);
  const teacherC = teacherStoredC - (feeInside.insideC - feeInside.fromPlatformC);
  const platformC = platformStoredC - (feeMode === 'on_top' ? feeC : 0) - feeInside.fromPlatformC;
  const baseC = info && info.base !== null ? toCents(info.base) : grossC - (feeMode === 'on_top' ? feeC : 0);
  const s = row.status;
  const kind: PerRow['kind'] = s === 'refunded' || s === 'reversed' ? 'refund' : s === 'pending' ? 'pending' : s === 'failed' ? 'failed' : 'paid';
  // A fully reversed row is handled by its own branch below; partial refunds only ever
  // sit on a row that is still `paid`.
  const partial = kind === 'paid' && refund ? refund : undefined;
  return {
    row, provider: provider ?? null, grossC, feeC, teacherC, platformC, baseC, kind, renewal, noGatewayData, feeMode,
    refundedCents: partial?.amountCents ?? 0,
    refundedTeacherCents: partial?.teacherCents ?? 0,
    refundedPlatformCents: partial?.platformCents ?? 0,
  };
}

export function summarize(rows: PerRow[], expensesC: number): StatementTotals {
  let grossC = 0, feesC = 0, refundsC = 0, refundFeesC = 0, teachersC = 0, platformGrossC = 0, courseRevenueC = 0, platformSharePaidC = 0;
  let paidCount = 0, refundCount = 0, pendingCount = 0, failedCount = 0, renewals = 0, newSubs = 0, noGatewayDataCount = 0, noGatewayDataGrossC = 0;
  const students = new Set<string>(); const courses = new Set<string>();
  for (const r of rows) {
    if (r.kind === 'pending') { pendingCount++; continue; }
    if (r.kind === 'failed') { failedCount++; continue; }
    grossC += r.grossC;
    if (r.kind === 'refund') {
      // The order was reversed. Its gateway fee is a cost only when this gateway charges
      // it on a refunded payment — one answer per gateway, in refund-fee-policy.ts.
      refundsC += r.grossC; refundCount++;
      if (refundFeeIsLost(r.provider)) { feesC += r.feeC; refundFeesC += r.feeC; }
      continue;
    }
    paidCount++;
    feesC += r.feeC; teachersC += r.teacherC; platformGrossC += r.platformC; courseRevenueC += r.baseC;
    if (r.refundedCents > 0) {
      // A partial refund: the money went back, so the teacher's share and the platform's
      // share of it are reversed. The gateway fee stays charged, exactly as on a full
      // reversal, and it is already inside the fee figures above.
      refundsC += r.refundedCents;
      teachersC -= r.refundedTeacherCents;
      platformGrossC -= r.refundedPlatformCents;
    }
    platformSharePaidC += toCents(r.row.platform_share);
    if (r.row.student_id) students.add(r.row.student_id);
    if (r.row.subject_id) courses.add(r.row.subject_id);
    if (r.renewal) renewals++; else newSubs++;
    if (r.noGatewayData) { noGatewayDataCount++; noGatewayDataGrossC += r.grossC; }
  }
  const netReceivedC = grossC - feesC - refundsC;
  const checkDiffC = netReceivedC - (teachersC + platformGrossC - refundFeesC);
  const netProfitC = platformGrossC - refundFeesC - expensesC;
  return {
    grossC, feesC, refundsC, netReceivedC, teachersC, refundFeesC, platformGrossC, expensesC, netProfitC, courseRevenueC, platformSharePaidC,
    paidCount, refundCount, pendingCount, failedCount, uniqueStudents: students.size, coursesSold: courses.size, renewals, newSubs,
    noGatewayDataCount, noGatewayDataGrossC, checkDiffC, checkOk: checkDiffC === 0,
    marginPct: netReceivedC > 0 ? Math.round((netProfitC / netReceivedC) * 10000) / 100 : null,
  };
}

/** One point of the trend chart: the same rules as `summarize`, split by day / month / year. */
export interface TrendPoint {
  key: string;
  grossC: number; teachersC: number; platformC: number; feesC: number;
  refundsC: number; refundFeesC: number; expensesC: number;
  /** The platform's commission before its own gateway-fee share is netted out. */
  platformGrossC: number;
  netProfitC: number;
}

/**
 * Trend points for a period. A refunded order appears on the bucket where it was collected, with its
 * refund, and with its gateway fee only when the gateway charges a refunded payment (refund-fee-policy.ts).
 * Under the default the bucket nets to zero; under 'charged' it is negative by exactly the fee. Same rule
 * as `summarize`.
 */
export function trendPoints(
  rows: PerRow[],
  occurrences: Occurrence[],
  bucketOf: (row: PerRow) => string,
  expenseBucketOf: (o: Occurrence) => string,
): TrendPoint[] {
  const map = new Map<string, TrendPoint>();
  const bucket = (key: string): TrendPoint => {
    let b = map.get(key);
    if (!b) {
      b = { key, grossC: 0, teachersC: 0, platformC: 0, feesC: 0, refundsC: 0, refundFeesC: 0, expensesC: 0, platformGrossC: 0, netProfitC: 0 };
      map.set(key, b);
    }
    return b;
  };
  for (const r of rows) {
    if (r.kind === 'pending' || r.kind === 'failed') continue;
    const b = bucket(bucketOf(r));
    b.grossC += r.grossC;
    if (r.kind === 'refund') {
      b.refundsC += r.grossC;
      if (refundFeeIsLost(r.provider)) { b.feesC += r.feeC; b.refundFeesC += r.feeC; }
      continue;
    }
    b.teachersC += r.teacherC; b.platformC += r.platformC; b.feesC += r.feeC;
    if (r.feeMode === 'deducted') b.platformGrossC += toCents(r.row.gateway_fee_platform ?? 0);
    if (r.refundedCents > 0) {
      b.refundsC += r.refundedCents;
      b.teachersC -= r.refundedTeacherCents;
      b.platformC -= r.refundedPlatformCents;
    }
  }
  for (const o of occurrences) bucket(expenseBucketOf(o)).expensesC += o.amountCents;
  return [...map.values()]
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    .map((b) => ({ ...b, netProfitC: b.platformC - b.refundFeesC - b.expensesC, platformGrossC: b.platformC + b.platformGrossC }));
}

/** One money movement, in piastres, as the margin chart consumes it. */
export type MarginEvent = { t: string; kind: 'paid' | 'refund' | 'expense'; dP?: number; dG?: number; dF?: number; dR?: number; dE?: number };
export type MarginPoint = { t: string; kind: MarginEvent['kind']; profit: number; margin: number | null };

/**
 * Running profit and running margin over the ordered events.
 *
 * profit (EGP) = running platform income - running expenses, with the same
 * meaning as the net profit card: a refund gives back the platform share, and
 * gives back the gateway fee too when the gateway never charged it (see
 * refund-fee-policy.ts), so a refund-only period ends at zero under the default
 * and negative by the fee under 'charged'. margin is only defined while net received is positive; a refund that
 * pushes net received to zero or below leaves it null instead of showing a
 * meaningless ratio.
 */
export function marginPoints(events: MarginEvent[]): MarginPoint[] {
  let runP = 0, runG = 0, runF = 0, runR = 0, runE = 0;
  return events.map((e) => {
    runP += e.dP ?? 0; runG += e.dG ?? 0; runF += e.dF ?? 0; runR += e.dR ?? 0; runE += e.dE ?? 0;
    const recv = runG - runF - runR;
    const profitC = runP - runE;
    return {
      t: e.t,
      kind: e.kind,
      profit: Math.round(profitC) / 100,
      margin: recv > 0 ? Math.round((profitC / recv) * 10000) / 100 : null,
    };
  });
}

/** Piastre amount safely divided by a count (0 when count is 0). */
export const avgC = (totalC: number, n: number): number => (n > 0 ? Math.round(totalC / n) : 0);

// ── period handling (Africa/Cairo calendar days) ──
const CAIRO = 'Africa/Cairo';
export function cairoToday(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: CAIRO, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}
export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10);
}
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);

export type PeriodKey = 'today' | '7d' | 'month' | 'last_month' | 'year' | 'all' | 'custom';
export function resolvePeriod(key: PeriodKey, today: string, custom?: { from?: string; to?: string }, earliest?: string): { from: string; to: string } {
  const [y, m] = today.split('-').map(Number);
  switch (key) {
    case 'today': return { from: today, to: today };
    case '7d': return { from: addDays(today, -6), to: today };
    case 'month': return { from: `${y}-${pad(m)}-01`, to: today };
    case 'last_month': {
      const py = m === 1 ? y - 1 : y, pm = m === 1 ? 12 : m - 1;
      return { from: `${py}-${pad(pm)}-01`, to: `${py}-${pad(pm)}-${pad(new Date(Date.UTC(py, pm, 0)).getUTCDate())}` };
    }
    case 'year': return { from: `${y}-01-01`, to: today };
    case 'all': return { from: earliest && earliest < today ? earliest : today, to: today };
    default: {
      const from = custom?.from && /^\d{4}-\d{2}-\d{2}$/.test(custom.from) ? custom.from : addDays(today, -29);
      const to = custom?.to && /^\d{4}-\d{2}-\d{2}$/.test(custom.to) ? custom.to : today;
      return from <= to ? { from, to } : { from: to, to: from };
    }
  }
}
/** The period right before [from,to] with the same number of days. */
export function previousPeriod(from: string, to: string): { from: string; to: string } {
  const n = daysBetween(from, to) + 1;
  return { from: addDays(from, -n), to: addDays(from, -1) };
}
/** Calendar day (Africa/Cairo) of an ISO timestamp. */
export function cairoDay(iso: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: CAIRO, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
}
/** 'YYYY-MM-DD HH' in Cairo time — hour-level bucket key for short ranges. Sorts chronologically. */
export function cairoDayHour(iso: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: CAIRO, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(iso));
  const g = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return `${g('year')}-${g('month')}-${g('day')} ${g('hour')}`;
}
export function defaultGroup(from: string, to: string): Group {
  const n = daysBetween(from, to) + 1;
  return n <= 2 ? 'hour' : n <= 62 ? 'day' : n <= 800 ? 'month' : 'year';
}
export const pctChange = (cur: number, prev: number): number | null => (prev === 0 ? null : Math.round(((cur - prev) / Math.abs(prev)) * 1000) / 10);

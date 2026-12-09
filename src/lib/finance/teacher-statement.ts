/**
 * Teacher monthly statement (كشف حساب شهري) — DISPLAY ONLY.
 *
 * A row-by-row account of one Cairo calendar month for a single teacher:
 *
 *   رصيد افتتاحي (opening)
 *   + حصة المدرس من كل عملية بيع داخل الشهر   (sales)
 *   − حصة المدرس من كل مرتجع مكتمل داخل الشهر  (refunds)
 *   − التسويات المدفوعة داخل الشهر            (payouts)
 *   = رصيد الإقفال (closing)
 *
 * The closing balance must equal what the payout layer would pay right now
 * (`eligible ledger − open debits`), so the statement, the teacher's card and
 * payout eligibility can never tell three different stories.
 *
 * Two rules that are easy to get wrong, both deliberate:
 *
 * 1. A refund's `teacher_part` already contains the gateway fee the teacher
 *    bears (304.40 share + 14.00 fee = 318.40). The refund row therefore
 *    removes the whole 318.40, and the `teacher_debits` row for that same 14.00
 *    is a memo — the mechanism that carries it into the next payout — never a
 *    second charge. Subtracting both would count the fee twice.
 *    The refund row shows that same amount as a negative in the حصتي column,
 *    so the column total is the net share (sales − refunded shares).
 *
 * 2. A refunded sale stays in the ledger with its original snapshot, so its
 *    teacher share is still counted as earned and the refund row takes it back.
 *    That is why a fully refunded course can leave a negative balance.
 *
 * Nothing here writes, and nothing here feeds a payout.
 */
import { cairoDay } from './statement';
import { isValidMonth, monthRange } from './teacher-monthly';

const toCents = (n: number | string | null | undefined): number => Math.round(Number(n ?? 0) * 100);
const fromCents = (c: number): number => Math.round(c) / 100;

/** Ledger statuses that represent real money for the teacher. */
const COUNTED_LEDGER_STATUSES = new Set(['paid', 'settled', 'refunded', 'reversed']);

export type StatementKind = 'sale' | 'refund' | 'payout';

export interface StatementSaleRow {
  id: string;
  created_at: string;
  teacher_share: number | string | null;
  gross_amount: number | string | null;
  status: string;
  subject_id?: string | null;
  order_id?: string | null;
  provider_payment_id?: string | null;
  /** Resolved course name, filled by the caller. */
  subject_title?: string | null;
  /** The course's join code, filled by the caller. */
  subject_code?: string | null;
}

export interface StatementRefundRow {
  id: string;
  created_at: string;
  completed_at?: string | null;
  amount: number | string | null;
  teacher_part: number | string | null;
  status: string;
  subject_id?: string | null;
  /** The sale this refund reverses — the two rows share one reference in the table. */
  ledger_id?: string | null;
  /** Resolved course name, filled by the caller. */
  subject_title?: string | null;
  /** The course's join code, filled by the caller. */
  subject_code?: string | null;
  /** The gateway's own refund reference (`refunds.provider_refund_id`), when the refund went through one. */
  provider_refund_id?: string | null;
}

export interface StatementPayoutRow {
  id: string;
  amount: number | string | null;
  status: string;
  created_at: string;
  executed_at?: string | null;
}

export interface StatementRow {
  id: string;
  kind: StatementKind;
  /** ISO instant the row belongs to. */
  date: string;
  /** Course name (with its code) for a sale or refund; null for payouts. */
  label: string | null;
  /** Student paid (sale), refunded amount (refund), payout amount (payout). */
  gross: number;
  /** The teacher's share on a sale; 0 on the other kinds. */
  teacher: number;
  /** Signed effect on the balance. */
  change: number;
  /** Running balance after this row. */
  balance: number;
  status: string;
  /**
   * The payment this row belongs to (Paymob's transaction number, else a short order id).
   * A sale and the refund that reverses it carry the same value, so the table shows them
   * as one purchase instead of two unrelated movements.
   */
  ref?: string | null;
  /** Refund rows only: the gateway's own refund reference, so the refund can be found
   *  in the provider's dashboard. Null for a pending or manual refund. */
  refund_ref?: string | null;
  /** Sale rows only: this purchase was refunded, its refund row carries the same `ref`. */
  refunded?: boolean;
}

export interface StatementTotals {
  /** Balance carried into the month. */
  opening: number;
  earned: number;
  /** Sum of the "حصتي" column, net of refunds (sales shares minus refunded shares). */
  teacherShare: number;
  refunds: number;
  /** Full amount that went back to students (not only the teacher's part). */
  refundsGross: number;
  payouts: number;
  closing: number;
  salesCount: number;
  refundCount: number;
  payoutCount: number;
  /** Refunds still in flight in this month — not deducted yet. */
  pendingRefunds: number;
  /** Debits still open: already reflected in the refunds above, shown as a memo. */
  openDebits: number;
  /** Shares still inside the refund window: not payable yet. */
  heldInWindow: number;
  /**
   * What the teacher sees as "held": the part of the closing balance they cannot
   * withdraw now. Equals heldInWindow when the balance covers it; when a debit eats
   * into the balance (a refund fee owed), it is what is left of the balance.
   * By construction available + heldNet = the closing balance (when it is positive).
   */
  heldNet: number;
  /** Ledger the payout layer can pay right now. */
  eligible: number;
  /** What a payout would actually pay: eligible − open debits. */
  payable: number;
}

/** Which rows the teacher wants to see in the list. */
export type StatementFilter = 'all' | 'sales' | 'refunds';

/** Totals for the rows currently in view. */
export interface StatementViewTotals {
  /** Sales in view (positive). */
  earned: number;
  /** Refunds in view (negative, same sign as the statement totals). */
  refunds: number;
  /** Payouts in view (negative). */
  payouts: number;
  /** Sum of the "حصتي" column for the rows in view, net of refunds. */
  teacherShare: number;
  /** Net effect of the rows in view — not the month's closing balance when filtered. */
  net: number;
  count: number;
}

/** Rows matching the filter, in statement order. `all` returns every row. */
export function filterStatementRows(rows: StatementRow[], filter: StatementFilter): StatementRow[] {
  if (filter === 'all') return rows;
  const kind: StatementKind = filter === 'sales' ? 'sale' : 'refund';
  return rows.filter((r) => r.kind === kind);
}

/**
 * Totals for the rows in view, summed in cents so the figures add up exactly.
 * With every row in view this equals the month totals `buildStatement` returns.
 */
export function summarizeRows(rows: StatementRow[]): StatementViewTotals {
  let earnedC = 0;
  let refundsC = 0;
  let payoutsC = 0;
  let teacherC = 0;
  for (const r of rows) {
    teacherC += toCents(r.teacher);
    const cents = toCents(r.change);
    if (r.kind === 'sale') earnedC += cents;
    else if (r.kind === 'refund') refundsC += cents;
    else payoutsC += cents;
  }
  return {
    earned: fromCents(earnedC),
    refunds: fromCents(refundsC),
    payouts: fromCents(payoutsC),
    teacherShare: fromCents(teacherC),
    net: fromCents(earnedC + refundsC + payoutsC),
    count: rows.length,
  };
}

export interface TeacherStatement {
  month: string;
  from: string;
  to: string;
  rows: StatementRow[];
  totals: StatementTotals;
  /**
   * closing vs (eligible − open debits). They agree whenever no payout is in
   * flight; a mismatch means the statement and payout eligibility disagree.
   */
  check: { ok: boolean; diff: number; reason: string | null };
}

/** 'YYYY-MM' of an instant in Cairo time. */
const monthOf = (iso: string): string => {
  try {
    return cairoDay(iso).slice(0, 7);
  } catch {
    return '';
  }
};

/** "Course name (CODE)" — the code is what the student and the teacher recognise. */
export function courseLabel(name?: string | null, code?: string | null): string | null {
  const n = (name ?? '').trim();
  const c = (code ?? '').trim();
  if (n && c) return `${n} (${c})`;
  return n || (c ? `(${c})` : null);
}

/** When a refund belongs to the books: completion if it completed, else creation. */
function refundDate(r: StatementRefundRow): string {
  return r.status === 'completed' ? (r.completed_at ?? r.created_at) : r.created_at;
}

/** When a payout belongs to the books: execution if executed, else creation. */
function payoutDate(p: StatementPayoutRow): string {
  return p.status === 'completed' ? (p.executed_at ?? p.created_at) : p.created_at;
}

interface RawRow { row: StatementRow; cents: number }

/**
 * Short reference for one payment: the gateway transaction number when we have one,
 * otherwise the first 8 characters of the order id. Used to tie a sale to its refund.
 */
export function paymentRef(row: { provider_payment_id?: string | null; order_id?: string | null }): string | null {
  const raw = String(row.provider_payment_id ?? '').trim();
  const txn = raw.split(':')[0].trim();
  if (txn && /^\d+$/.test(txn)) return txn;
  const order = String(row.order_id ?? '').trim();
  if (order) return order.slice(0, 8).toUpperCase();
  return txn || null;
}

function collect(input: {
  sales: StatementSaleRow[];
  refunds: StatementRefundRow[];
  payouts: StatementPayoutRow[];
}): RawRow[] {
  const out: RawRow[] = [];

  // One reference per ledger row, so a refund can point at the sale it reverses.
  const refByLedger = new Map<string, string>();
  for (const s of input.sales) {
    const ref = paymentRef(s);
    if (ref) refByLedger.set(s.id, ref);
  }
  const refundedLedger = new Set(
    input.refunds.filter((r) => r.status === 'completed' && r.ledger_id).map((r) => r.ledger_id as string)
  );

  for (const s of input.sales) {
    if (!COUNTED_LEDGER_STATUSES.has(s.status)) continue;
    const cents = toCents(s.teacher_share);
    out.push({
      cents,
      row: {
        id: s.id,
        kind: 'sale',
        date: s.created_at,
        label: courseLabel(s.subject_title, s.subject_code),
        gross: fromCents(toCents(s.gross_amount)),
        teacher: fromCents(cents),
        change: fromCents(cents),
        balance: 0,
        status: s.status,
        ref: refByLedger.get(s.id) ?? null,
        refunded: refundedLedger.has(s.id),
      },
    });
  }

  for (const r of input.refunds) {
    if (r.status !== 'completed') continue;
    const cents = -toCents(r.teacher_part);
    out.push({
      cents,
      row: {
        id: r.id,
        kind: 'refund',
        date: refundDate(r),
        label: courseLabel(r.subject_title, r.subject_code),
        gross: fromCents(toCents(r.amount)),
        // Negative in the share column: the refund takes back what the sale earned,
        // so the column itself adds up to the net share (1,470 − 280 = 1,190).
        teacher: fromCents(cents),
        change: fromCents(cents),
        balance: 0,
        status: r.status,
        // Same reference as the sale it reverses: that is the visual link between the two rows.
        ref: (r.ledger_id ? refByLedger.get(r.ledger_id) : null) ?? null,
        refund_ref: String(r.provider_refund_id ?? '').trim() || null,
        refunded: false,
      },
    });
  }

  for (const p of input.payouts) {
    if (p.status !== 'completed') continue;
    const cents = -toCents(p.amount);
    out.push({
      cents,
      row: {
        id: p.id,
        kind: 'payout',
        date: payoutDate(p),
        label: null,
        gross: fromCents(toCents(p.amount)),
        teacher: 0,
        change: fromCents(cents),
        balance: 0,
        status: p.status,
        ref: null,
        refunded: false,
      },
    });
  }

  // Oldest first; same instant → sale, then refund, then payout, so a refund
  // always reads after the sale it reverses.
  const kindOrder: Record<StatementKind, number> = { sale: 0, refund: 1, payout: 2 };
  out.sort((a, b) => {
    const ta = Date.parse(a.row.date) || 0;
    const tb = Date.parse(b.row.date) || 0;
    if (ta !== tb) return ta - tb;
    if (kindOrder[a.row.kind] !== kindOrder[b.row.kind]) return kindOrder[a.row.kind] - kindOrder[b.row.kind];
    return a.row.id < b.row.id ? -1 : a.row.id > b.row.id ? 1 : 0;
  });
  return out;
}

/**
 * Build one month of the statement.
 *
 * `sales`, `refunds` and `payouts` are the teacher's whole history (not only
 * the month): the opening balance is derived from everything before the month.
 */
export function buildStatement(input: {
  month: string;
  sales: StatementSaleRow[];
  refunds: StatementRefundRow[];
  payouts: StatementPayoutRow[];
  /** Sum of open `teacher_debits` (memo only, see the note at the top). */
  openDebits?: number;
  /** Ledger the payout layer can pay right now (paid + not linked to a payout). */
  eligible?: number;
  /** Teacher shares of sales still inside the refund window — payable later, not now. */
  heldInWindow?: number;
}): TeacherStatement {
  const month = isValidMonth(input.month) ? input.month : monthOf(new Date().toISOString());
  const { from, to } = monthRange(month);

  const raw = collect(input);

  let openingC = 0;
  const rows: StatementRow[] = [];
  let earnedC = 0, refundsC = 0, payoutsC = 0, refundsGrossC = 0, teacherC = 0;
  let salesCount = 0, refundCount = 0, payoutCount = 0;
  let runningC = 0;

  for (const { row, cents } of raw) {
    const inMonth = monthOf(row.date) === month;
    runningC += cents;
    if (!inMonth) {
      openingC = runningC;
      continue;
    }
    row.balance = fromCents(runningC);
    rows.push(row);
    teacherC += toCents(row.teacher);
    if (row.kind === 'sale') { earnedC += cents; salesCount += 1; }
    else if (row.kind === 'refund') { refundsC += cents; refundsGrossC += toCents(row.gross); refundCount += 1; }
    else { payoutsC += cents; payoutCount += 1; }
  }

  const closingC = openingC + earnedC + refundsC + payoutsC;

  let pendingRefundsC = 0;
  for (const r of input.refunds) {
    if (r.status !== 'pending') continue;
    if (monthOf(r.created_at) !== month) continue;
    pendingRefundsC += toCents(r.teacher_part);
  }

  const openDebitsC = toCents(input.openDebits ?? 0);
  const eligibleC = toCents(input.eligible ?? 0);
  const payableC = eligibleC - openDebitsC;
  const heldC = toCents(input.heldInWindow ?? 0);

  // Sales still inside the refund window are in the statement but not in the
  // payout layer yet, so the comparison takes them out first. What is left is a
  // real disagreement between the two books.
  const diffC = closingC - heldC - payableC;
  // The two cards under the closing balance must add up to it, so "held" is capped
  // by what the teacher actually has: 225.50 held with a 14.00 fee owed is 211.50
  // of the balance that cannot be withdrawn, not 225.50.
  const heldNetC = Math.max(0, closingC - Math.max(0, payableC));
  // Only a meaningful check when nothing is in flight: a payout that has not
  // completed yet is still inside `eligible`, so the two sides differ on purpose.
  const inFlight = input.payouts.some((p) => p.status === 'pending' || p.status === 'processing');
  const ok = inFlight ? true : diffC === 0;

  return {
    month,
    from,
    to,
    rows,
    totals: {
      opening: fromCents(openingC),
      earned: fromCents(earnedC),
      teacherShare: fromCents(teacherC),
      refunds: fromCents(refundsC),
      refundsGross: fromCents(refundsGrossC),
      payouts: fromCents(payoutsC),
      closing: fromCents(closingC),
      salesCount,
      refundCount,
      payoutCount,
      pendingRefunds: fromCents(pendingRefundsC),
      heldInWindow: fromCents(heldC),
      heldNet: fromCents(heldNetC),
      openDebits: fromCents(openDebitsC),
      eligible: fromCents(eligibleC),
      payable: fromCents(payableC),
    },
    check: {
      ok,
      diff: fromCents(diffC),
      reason: ok
        ? null
        : inFlight
          ? 'payout_in_flight'
          : 'closing_does_not_match_payable',
    },
  };
}

/** Sum of the balance movements (التغيير) of the given rows, in cents. */
export function netMovement(rows: TeacherStatement['rows']): number {
  let c = 0;
  for (const r of rows) c += toCents(r.change);
  return fromCents(c);
}

/** CSV of the month's rows plus a totals block, Excel-friendly (BOM + CRLF). */
export interface StatementCsvTotals {
  opening: string;
  earned: string;
  /** Total of the "حصتي" column. */
  teacherShare: string;
  /** The teacher's share of the refunds (the column total). */
  refunds: string;
  /** What actually went back to students — larger than `refunds`, which is only his part. */
  refundsGross?: string;
  payouts: string;
  closing: string;
  feeDue: string;
}

export function statementCsv(statement: TeacherStatement, opts: {
  /** Six headers: date, kind, label, amount, effect on balance, balance. */
  headers: string[];
  kinds: Record<StatementKind, string>;
  /** Row label for a payout (the row has no course name). */
  withdraw: string;
  /** Header of the last column: the gateway's own refund reference (empty on non-refund rows). */
  refHeader: string;
  /** Label of the closing row under the table. */
  netMovement: string;
  totals: StatementCsvTotals;
}): string {
  const esc = (v: string | number): string => {
    const s = String(v ?? '');
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines: string[] = [];
  lines.push([...opts.headers, opts.refHeader].map(esc).join(','));
  for (const r of statement.rows) {
    const day = cairoDay(r.date).slice(0, 10);
    lines.push([
      day,
      opts.kinds[r.kind],
      r.label ?? opts.withdraw,
      r.gross.toFixed(2),
      r.change.toFixed(2),
      r.balance.toFixed(2),
      // The gateway's own refund reference: what the provider's dashboard shows for the
      // money that went back. Empty on sales and payouts.
      r.refund_ref ?? '',
    ].map(esc).join(','));
  }
  // Closing row: the month's net movement and the closing balance, the two numbers
  // that make the statement add up.
  lines.push([
    '',
    '',
    esc(opts.netMovement),
    '',
    netMovement(statement.rows).toFixed(2),
    statement.totals.closing.toFixed(2),
    '',
  ].join(','));
  lines.push('');
  const t = statement.totals;
  const pairs: Array<[string, number]> = [
    [opts.totals.opening, t.opening],
    [opts.totals.earned, t.earned],
    [opts.totals.teacherShare, t.teacherShare],
    [opts.totals.refunds, t.refunds],
    [opts.totals.refundsGross ?? '', t.refundsGross],
    [opts.totals.payouts, t.payouts],
    [opts.totals.closing, t.closing],
    [opts.totals.feeDue, t.openDebits],
  ];
  for (const [label, value] of pairs) {
    if (!label) continue;
    lines.push([esc(label), value.toFixed(2)].join(','));
  }
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

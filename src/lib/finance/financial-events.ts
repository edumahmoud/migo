/**
 * The append-only financial events log, in TypeScript (docs/financial-events-spec.md).
 *
 * Two directions, both pure:
 *   - eventsFromLedger(): today's book (already classified by `lib/finance/statement.ts`) → events.
 *     This is the same mapping the SQL backfill in `supabase/migrations/v249_financial_events_shadow.sql`
 *     uses, so the two cannot drift.
 *   - totalsFromEvents(): events → the same totals `summarize()` produces.
 *
 * The point of the second direction is the shadow read: if a period's events do not add up to the
 * book's totals, one of the two is wrong, and we see it before any screen starts reading the log.
 *
 * Money is integer piastres everywhere. A refund is its own event pointing at its payment
 * (`parentKey`); the payment itself is never modified.
 */
import type { LedgerInput, PerRow, StatementTotals } from './statement';
import { refundFeeIsLost } from './refund-fee-policy';

export const EVENT_TYPES = [
  'payment.succeeded', 'payment.failed', 'payment.pending',
  'refund.requested', 'refund.succeeded', 'refund.failed',
  'fee.charged',
  'payout.created', 'payout.paid', 'payout.failed',
  'debit.opened', 'debit.settled',
  'expense.recorded',
  'adjustment.recorded',
  'settlement.imported',
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

export const EVENT_SOURCES = ['gateway', 'webhook', 'manual', 'import', 'system'] as const;
export type EventSource = (typeof EVENT_SOURCES)[number];

export interface FinancialEventDraft {
  eventType: EventType;
  source: EventSource;
  /** When it happened at the gateway / by the human (ISO). */
  occurredAt: string;
  /** Unique per real event. A replay of the same event keeps the same key. */
  idempotencyKey: string;
  /** Key of the event this one reverses (a refund points at its payment). */
  parentKey?: string;
  orderId?: string | null;
  paymentId?: string | null;
  refundId?: string | null;
  payoutId?: string | null;
  teacherId?: string | null;
  studentId?: string | null;
  subjectId?: string | null;
  gatewayId?: string | null;
  provider?: string | null;
  providerTxnId?: string | null;
  providerRefundId?: string | null;
  amountCents: number;
  feeCents: number;
  currency: string;
  status?: string | null;
  note?: string | null;
  metadata: Record<string, unknown>;
}

export interface RefundInfo {
  id: string;
  amountCents: number;
  providerRefundId: string | null;
  completedAt: string | null;
}

/** Stable keys: one per source row, so re-running a backfill adds nothing. */
export const paymentKey = (ledgerId: string) => `ledger:${ledgerId}:payment`;
export const feeKey = (ledgerId: string) => `ledger:${ledgerId}:fee`;
export const refundKey = (ledgerId: string) => `ledger:${ledgerId}:refund`;
export const payoutKey = (payoutId: string) => `payout:${payoutId}:paid`;
export const debitOpenedKey = (debitId: string) => `debit:${debitId}:opened`;
export const debitSettledKey = (debitId: string) => `debit:${debitId}:settled`;
export const expenseKey = (expenseId: string, date: string) => `expense:${expenseId}:${date}`;

/** A replay of the same event must not create a second row: last one wins, order kept. */
export function dedupeEvents(events: FinancialEventDraft[]): FinancialEventDraft[] {
  const seen = new Map<string, FinancialEventDraft>();
  for (const e of events) if (!seen.has(e.idempotencyKey)) seen.set(e.idempotencyKey, e);
  return [...seen.values()];
}

export interface LedgerEventOptions {
  /** Completed refund row per ledger id, when one exists. */
  refunds?: Map<string, RefundInfo>;
  provider?: (row: LedgerInput) => string | null;
  providerTxnId?: (row: LedgerInput) => string | null;
  source?: EventSource;
}

/**
 * One ledger row (classified) → its events.
 *
 *   paid / settled      → payment.succeeded  (+ fee.charged when the order carries a gateway fee)
 *   refunded / reversed → payment.succeeded  (+ fee.charged) + refund.succeeded
 *   pending / failed    → payment.pending / payment.failed
 *
 * The refund event carries the whole payment amount: the current model reverses a whole payment.
 * The refund row's own amount is kept in metadata, so a partial refund would be visible there
 * instead of being silently rounded into a full reversal.
 */
export function eventsFromLedgerRow(pr: PerRow, opts: LedgerEventOptions = {}): FinancialEventDraft[] {
  const row = pr.row;
  const source: EventSource = opts.source ?? 'import';
  const ledgerId = row.id;
  const currency = 'EGP';
  const base = {
    orderId: row.order_id,
    teacherId: row.teacher_id,
    studentId: row.student_id,
    subjectId: row.subject_id,
    gatewayId: row.gateway_id,
    provider: opts.provider ? opts.provider(row) : null,
    providerTxnId: opts.providerTxnId ? opts.providerTxnId(row) : null,
    currency,
  };

  if (pr.kind === 'pending' || pr.kind === 'failed') {
    return [{
      eventType: pr.kind === 'pending' ? 'payment.pending' : 'payment.failed',
      source,
      occurredAt: row.created_at,
      idempotencyKey: paymentKey(ledgerId),
      ...base,
      amountCents: pr.grossC,
      feeCents: 0,
      status: row.status,
      note: 'from financial_ledger',
      metadata: { ledger_id: ledgerId, ledger_status: row.status },
    }];
  }

  const payment: FinancialEventDraft = {
    eventType: 'payment.succeeded',
    source,
    occurredAt: row.created_at,
    idempotencyKey: paymentKey(ledgerId),
    ...base,
    amountCents: pr.grossC,
    feeCents: pr.feeC,
    status: row.status,
    note: 'from financial_ledger',
    metadata: {
      ledger_id: ledgerId,
      ledger_status: row.status,
      teacher_share_cents: pr.teacherC,
      platform_share_cents: pr.platformC,
      platform_share_raw_cents: Math.round(Number(row.platform_share ?? 0) * 100),
      base_cents: pr.baseC,
      fee_mode: pr.feeMode,
      no_gateway_data: pr.noGatewayData,
    },
  };
  const out: FinancialEventDraft[] = [payment];

  if (pr.feeC > 0) {
    out.push({
      eventType: 'fee.charged',
      source,
      occurredAt: row.created_at,
      idempotencyKey: feeKey(ledgerId),
      parentKey: payment.idempotencyKey,
      ...base,
      amountCents: pr.feeC,
      feeCents: 0,
      status: 'charged',
      note: 'gateway fee snapshot of the order',
      metadata: { ledger_id: ledgerId, fee_mode: pr.feeMode, gateway_provider: pr.provider ?? null },
    });
  }

  if (pr.kind === 'refund') {
    const refund = opts.refunds?.get(ledgerId);
    out.push({
      eventType: 'refund.succeeded',
      source,
      occurredAt: refund?.completedAt ?? row.updated_at ?? row.created_at,
      idempotencyKey: refundKey(ledgerId),
      parentKey: payment.idempotencyKey,
      ...base,
      refundId: refund?.id ?? null,
      providerRefundId: refund?.providerRefundId ?? null,
      amountCents: pr.grossC,
      feeCents: pr.feeC,
      status: 'completed',
      note: `from financial_ledger status=${row.status}`,
      metadata: {
        ledger_id: ledgerId,
        teacher_share_cents: pr.teacherC,
        platform_share_cents: pr.platformC,
        platform_share_raw_cents: Math.round(Number(row.platform_share ?? 0) * 100),
        refund_row_amount_cents: refund?.amountCents ?? null,
        fee_mode: pr.feeMode,
        gateway_provider: pr.provider ?? null,
      },
    });
  }
  return out;
}

export function eventsFromLedger(rows: PerRow[], opts: LedgerEventOptions = {}): FinancialEventDraft[] {
  return dedupeEvents(rows.flatMap((r) => eventsFromLedgerRow(r, opts)));
}

/** A row of `financial_events` as PostgREST returns it (snake_case columns). */
export interface StoredEventRow {
  id: string;
  event_type: string;
  source: string;
  occurred_at: string;
  idempotency_key: string;
  parent_event_id?: string | null;
  order_id?: string | null;
  refund_id?: string | null;
  payout_id?: string | null;
  teacher_id?: string | null;
  student_id?: string | null;
  subject_id?: string | null;
  gateway_id?: string | null;
  provider?: string | null;
  provider_txn_id?: string | null;
  provider_refund_id?: string | null;
  amount_cents: number | string;
  fee_cents: number | string;
  currency: string;
  status?: string | null;
  note?: string | null;
  metadata?: Record<string, unknown> | null;
}

/** Stored row → the same shape the mapper produces, so both directions share one aggregator. */
export function fromStoredEvent(r: StoredEventRow): FinancialEventDraft {
  return {
    eventType: r.event_type as EventType,
    source: r.source as EventSource,
    occurredAt: r.occurred_at,
    idempotencyKey: r.idempotency_key,
    parentKey: r.parent_event_id ?? undefined,
    orderId: r.order_id ?? null,
    refundId: r.refund_id ?? null,
    payoutId: r.payout_id ?? null,
    teacherId: r.teacher_id ?? null,
    studentId: r.student_id ?? null,
    subjectId: r.subject_id ?? null,
    gatewayId: r.gateway_id ?? null,
    provider: r.provider ?? null,
    providerTxnId: r.provider_txn_id ?? null,
    providerRefundId: r.provider_refund_id ?? null,
    amountCents: Math.round(Number(r.amount_cents ?? 0)),
    feeCents: Math.round(Number(r.fee_cents ?? 0)),
    currency: r.currency ?? 'EGP',
    status: r.status ?? null,
    note: r.note ?? null,
    metadata: r.metadata ?? {},
  };
}

/** The Cairo calendar day of an event, on the same basis the book buckets rows. */
export function cairoEventDay(iso: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
}

export interface EventsTotals {
  grossC: number; feesC: number; refundsC: number; refundFeesC: number;
  teachersC: number; platformGrossC: number; expensesC: number;
  netReceivedC: number; netProfitC: number;
  paidCount: number; refundCount: number;
}

const num = (v: unknown): number => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? Math.round(n) : 0;
};

/**
 * Events → the same totals `summarize()` gives for the same rows.
 *
 * A refunded payment contributes +share on its payment event and -share on its refund event, so it
 * nets to zero exactly like a refunded ledger row, which `summarize()` never counts as paid.
 */
export function totalsFromEvents(events: FinancialEventDraft[], expensesC = 0): EventsTotals {
  let grossC = 0, feesC = 0, refundsC = 0, refundFeesC = 0;
  let teachersC = 0, platformGrossC = 0, paidCount = 0, refundCount = 0;

  // A refunded payment's fee is not a cost when that gateway does not charge a refund.
  // The refund event points at its payment through parentKey, and the fee event carries the
  // gateway's provider name, so each gateway is judged by its own policy
  // (refund-fee-policy.ts) instead of one answer for all of them.
  const refundedBy = new Map<string, string | null>();
  for (const e of events) {
    if (e.eventType === 'refund.succeeded' && e.parentKey) {
      refundedBy.set(e.parentKey, (e.metadata.gateway_provider as string | null) ?? null);
    }
  }

  for (const e of events) {
    switch (e.eventType) {
      case 'payment.succeeded':
        grossC += e.amountCents;
        teachersC += num(e.metadata.teacher_share_cents);
        platformGrossC += num(e.metadata.platform_share_cents);
        paidCount++;
        break;
      case 'fee.charged':
        if (e.parentKey && refundedBy.has(e.parentKey) && !refundFeeIsLost(refundedBy.get(e.parentKey) ?? null)) break;
        feesC += e.amountCents;
        break;
      case 'refund.succeeded':
        refundsC += e.amountCents;
        if (refundFeeIsLost((e.metadata.gateway_provider as string | null) ?? null)) refundFeesC += e.feeCents;
        teachersC -= num(e.metadata.teacher_share_cents);
        platformGrossC -= num(e.metadata.platform_share_cents);
        refundCount++;
        break;
      case 'expense.recorded':
        // counted through the `expensesC` argument, which the caller builds with expenseOccurrences()
        break;
      default:
        break;
    }
  }

  const netReceivedC = grossC - feesC - refundsC;
  return {
    grossC, feesC, refundsC, refundFeesC, teachersC, platformGrossC, expensesC,
    netReceivedC,
    netProfitC: platformGrossC - refundFeesC - expensesC,
    paidCount: paidCount - refundCount,
    refundCount,
  };
}

export interface Diff { metric: string; eventsC: number; bookC: number; diffC: number }

const METRICS: Array<{ key: keyof EventsTotals; statement: keyof StatementTotals }> = [
  { key: 'grossC', statement: 'grossC' },
  { key: 'feesC', statement: 'feesC' },
  { key: 'refundsC', statement: 'refundsC' },
  { key: 'netReceivedC', statement: 'netReceivedC' },
  { key: 'teachersC', statement: 'teachersC' },
  { key: 'platformGrossC', statement: 'platformGrossC' },
  { key: 'refundFeesC', statement: 'refundFeesC' },
  { key: 'expensesC', statement: 'expensesC' },
  { key: 'netProfitC', statement: 'netProfitC' },
  { key: 'paidCount', statement: 'paidCount' },
  { key: 'refundCount', statement: 'refundCount' },
];

/** Every figure the dashboard shows, events vs book. Empty array = the log reproduces the book. */
export function compareTotals(events: EventsTotals, book: StatementTotals): Diff[] {
  const out: Diff[] = [];
  for (const m of METRICS) {
    const a = events[m.key];
    const b = book[m.statement] as number;
    if (a !== b) out.push({ metric: String(m.key), eventsC: a, bookC: b, diffC: a - b });
  }
  return out;
}

/** Sum events by an entity key (teacher, student, order, day...) for a per-entity shadow read. */
export function sumEventsBy(
  events: FinancialEventDraft[],
  keyOf: (e: FinancialEventDraft) => string | null,
  valueOf: (e: FinancialEventDraft) => number | null
): Map<string, number> {
  const out = new Map<string, number>();
  for (const e of events) {
    const k = keyOf(e);
    const v = valueOf(e);
    if (k === null || v === null) continue;
    out.set(k, (out.get(k) ?? 0) + v);
  }
  return out;
}

/** Compare two keyed sums; every key on either side appears, with its difference. */
export function compareMaps(a: Map<string, number>, b: Map<string, number>): Array<{ key: string; eventsC: number; bookC: number; diffC: number }> {
  const keys = new Set([...a.keys(), ...b.keys()]);
  const out: Array<{ key: string; eventsC: number; bookC: number; diffC: number }> = [];
  for (const key of [...keys].sort()) {
    const av = a.get(key) ?? 0;
    const bv = b.get(key) ?? 0;
    if (av !== bv) out.push({ key, eventsC: av, bookC: bv, diffC: av - bv });
  }
  return out;
}

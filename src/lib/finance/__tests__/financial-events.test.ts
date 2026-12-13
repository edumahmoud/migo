// This file pins the arithmetic of the 'charged' model: the reading that a refunded
// payment still costs its gateway fee. The shipped default is 'not_charged', following
// Kashier's published terms ("Refunded and failed payments are not charged"), and it is
// covered in refund-fee-policy.test.ts — including the same rows under both models.
process.env.REFUND_FEE_POLICY = 'charged';

import { describe, expect, it } from 'bun:test';
import { type LedgerInput, classifyRow, fromCents, summarize } from '../statement';
import {
  type RefundInfo, compareMaps, compareTotals, dedupeEvents, eventsFromLedger, eventsFromLedgerRow,
  paymentKey, refundKey, sumEventsBy, totalsFromEvents,
} from '../financial-events';

/**
 * December 2026 as the dashboard shows it: 2,151.00 collected, 51.88 gateway fees,
 * 1,150.00 refunded, 720.00 to teachers, 269.75 platform income, 40.63 of fees on
 * refunded orders, 229.12 net profit, 7 ledger rows.
 */
const base = { student_id: 's1', subject_id: 'c1', teacher_id: 't1', gateway_id: 'g1', created_at: '2026-12-06T10:00:00Z', gateway_fee: 0 };

const paidRows: LedgerInput[] = [
  // 1.00 kashier order with no gateway fee snapshot
  { ...base, id: 'L1', order_id: 'o1', status: 'paid', gross_amount: 1, teacher_share: 0, platform_share: 1, gateway_fee_mode: 'on_top' },
  // 350 paid, no fee
  { ...base, id: 'L2', order_id: 'o2', status: 'paid', gross_amount: 350, teacher_share: 252.5, platform_share: 97.5, gateway_fee_mode: 'on_top' },
  // 350 paid, no fee
  { ...base, id: 'L3', order_id: 'o3', status: 'paid', gross_amount: 350, teacher_share: 252.5, platform_share: 97.5, gateway_fee_mode: 'on_top' },
  // 300 paid, fee deducted from the platform share
  { ...base, id: 'L4', order_id: 'o4', status: 'paid', gross_amount: 300, teacher_share: 215, platform_share: 73.75, gateway_fee: 11.25, gateway_fee_mode: 'deducted' },
];

const refundedRows: LedgerInput[] = [
  { ...base, id: 'L5', order_id: 'o5', status: 'refunded', gross_amount: 500, teacher_share: 365, platform_share: 135, gateway_fee_mode: 'on_top' },
  { ...base, id: 'L6', order_id: 'o6', status: 'refunded', gross_amount: 350, teacher_share: 252.5, platform_share: 97.5, gateway_fee_mode: 'on_top' },
  { ...base, id: 'L7', order_id: 'o7', status: 'reversed', gross_amount: 300, teacher_share: 215, platform_share: 73.75, gateway_fee_mode: 'on_top' },
];

const feeInfo = new Map<string, { fee: number | null; base: number | null }>([
  ['o1', { fee: null, base: 1 }],
  ['o2', { fee: 0, base: 350 }],
  ['o3', { fee: 0, base: 350 }],
  ['o4', { fee: null, base: 300 }],
  ['o5', { fee: 16.75, base: 500 }],
  ['o6', { fee: 12.63, base: 350 }],
  ['o7', { fee: 11.25, base: 300 }],
]);

const rows = [...paidRows, ...refundedRows];
const classified = rows.map((r) => classifyRow(r, feeInfo.get(r.order_id!), false));
const book = summarize(classified, 0);

const refunds = new Map<string, RefundInfo>([
  ['L5', { id: 'r5', amountCents: 50000, providerRefundId: 'pr5', completedAt: '2026-12-07T09:00:00Z' }],
  ['L6', { id: 'r6', amountCents: 35000, providerRefundId: 'pr6', completedAt: '2026-12-07T09:05:00Z' }],
  ['L7', { id: 'r7', amountCents: 30000, providerRefundId: 'pr7', completedAt: '2026-12-07T09:10:00Z' }],
]);

const events = eventsFromLedger(classified, { refunds });
const totals = totalsFromEvents(events);

describe('financial events — December 2026', () => {
  it('the book itself carries the acceptance numbers', () => {
    expect(fromCents(book.grossC)).toBe(2151);
    expect(fromCents(book.teachersC)).toBe(720);
    expect(fromCents(book.platformGrossC)).toBe(269.75);
    expect(fromCents(book.feesC)).toBe(51.88);
    expect(fromCents(book.netProfitC)).toBe(229.12);
    expect(book.paidCount + book.refundCount).toBe(7);
  });

  it('the events reproduce every figure the dashboard shows', () => {
    expect(compareTotals(totals, book)).toEqual([]);
  });

  it('the events carry the same acceptance numbers', () => {
    expect(fromCents(totals.grossC)).toBe(2151);
    expect(fromCents(totals.refundsC)).toBe(1150);
    expect(fromCents(totals.netReceivedC)).toBe(949.12);
    expect(fromCents(totals.teachersC)).toBe(720);
    expect(fromCents(totals.platformGrossC)).toBe(269.75);
    expect(fromCents(totals.feesC)).toBe(51.88);
    expect(fromCents(totals.refundFeesC)).toBe(40.63);
    expect(fromCents(totals.netProfitC)).toBe(229.12);
    expect(totals.paidCount).toBe(4);
    expect(totals.refundCount).toBe(3);
  });

  it('one payment event per ledger row, a fee event only where a fee was charged', () => {
    const payments = events.filter((e) => e.eventType === 'payment.succeeded');
    const fees = events.filter((e) => e.eventType === 'fee.charged');
    expect(payments).toHaveLength(7);
    expect(fees).toHaveLength(4); // 11.25 deducted on L4 + 16.75, 12.63, 11.25 on the three refunded orders
    expect(fees.reduce((s, e) => s + e.amountCents, 0)).toBe(5188);
  });

  it('a refund points at its payment and never rewrites it', () => {
    const refundEvents = events.filter((e) => e.eventType === 'refund.succeeded');
    expect(refundEvents).toHaveLength(3);
    for (const r of refundEvents) {
      expect(r.parentKey).toBe(paymentKey(r.metadata.ledger_id as string));
      expect(r.amountCents).toBe(classified.find((c) => c.row.id === r.metadata.ledger_id)!.grossC);
      expect(r.feeCents).toBeGreaterThan(0); // the gateway fee stays a cost after a refund
    }
    // the payment event of a refunded row is untouched: still a succeeded payment
    const l5Payment = events.find((e) => e.idempotencyKey === paymentKey('L5'))!;
    expect(l5Payment.eventType).toBe('payment.succeeded');
    expect(l5Payment.amountCents).toBe(50000);
    expect(l5Payment.metadata.ledger_status).toBe('refunded');
  });

  it('keys are stable, so a replayed backfill adds nothing', () => {
    const again = eventsFromLedger(classified, { refunds });
    expect(again.map((e) => e.idempotencyKey)).toEqual(events.map((e) => e.idempotencyKey));
    expect(dedupeEvents([...events, ...again])).toHaveLength(events.length);
    expect(new Set(events.map((e) => e.idempotencyKey)).size).toBe(events.length);
  });

  it('pending and failed rows are events too, and never count as income', () => {
    const pending = classifyRow(
      { ...base, id: 'L8', order_id: 'o8', status: 'pending', gross_amount: 400, teacher_share: 0, platform_share: 0, gateway_fee_mode: 'on_top' },
      { fee: null, base: 400 },
      false
    );
    const evs = eventsFromLedgerRow(pending);
    expect(evs.map((e) => e.eventType)).toEqual(['payment.pending']);
    const t = totalsFromEvents(evs);
    expect(t.grossC).toBe(0);
    expect(t.netProfitC).toBe(0);
  });

  it('a partial refund amount is kept in metadata instead of being lost', () => {
    const partial = new Map<string, RefundInfo>([
      ['L6', { id: 'r6', amountCents: 10000, providerRefundId: 'pr6', completedAt: '2026-12-07T09:05:00Z' }],
    ]);
    const evs = eventsFromLedgerRow(classified.find((c) => c.row.id === 'L6')!, { refunds: partial });
    const refund = evs.find((e) => e.eventType === 'refund.succeeded')!;
    expect(refund.amountCents).toBe(35000); // the whole payment is reversed
    expect(refund.metadata.refund_row_amount_cents).toBe(10000); // what the refund row actually returned
  });

  it('per-teacher sums agree with the book, per teacher', () => {
    const a = sumEventsBy(
      events,
      (e) => (e.teacherId ?? null),
      (e) => (e.eventType === 'payment.succeeded'
        ? Number(e.metadata.teacher_share_cents ?? 0)
        : e.eventType === 'refund.succeeded' ? -Number(e.metadata.teacher_share_cents ?? 0) : null)
    );
    const b = new Map<string, number>();
    for (const c of classified) {
      if (c.kind !== 'paid' || !c.row.teacher_id) continue;
      b.set(c.row.teacher_id, (b.get(c.row.teacher_id) ?? 0) + c.teacherC);
    }
    expect(compareMaps(a, b)).toEqual([]);
    expect(fromCents(a.get('t1') ?? 0)).toBe(720);
  });

  it('per-day sums agree with the book, including the day of a refund', () => {
    const dayOf = (e: { occurredAt: string; parentKey?: string }) =>
      (e.parentKey && events.find((x) => x.idempotencyKey === e.parentKey)?.occurredAt) || e.occurredAt;
    const a = sumEventsBy(
      events.filter((e) => e.eventType === 'payment.succeeded' || e.eventType === 'refund.succeeded'),
      (e) => dayOf(e).slice(0, 10),
      (e) => (e.eventType === 'payment.succeeded' ? e.amountCents : -e.amountCents)
    );
    const b = sumEventsBy(
      events.filter((e) => e.eventType === 'payment.succeeded' || e.eventType === 'refund.succeeded'),
      (e) => dayOf(e).slice(0, 10),
      (e) => (e.eventType === 'payment.succeeded' ? e.amountCents : 0)
    );
    // the refund lands on the payment's day, so a refunded payment nets to zero on that day
    expect(a.get('2026-12-06')).toBe(b.get('2026-12-06')! - 115000);
    expect(a.get('2026-12-06')).toBe(100100);
  });

  it('refund keys are stable per ledger row', () => {
    expect(events.filter((e) => e.eventType === 'refund.succeeded').map((e) => e.idempotencyKey).sort())
      .toEqual(['L5', 'L6', 'L7'].map(refundKey).sort());
  });
});

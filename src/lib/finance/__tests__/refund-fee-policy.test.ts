import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { classifyRow, summarize, trendPoints, fromCents } from '../statement';
import { eventsFromLedgerRow, totalsFromEvents } from '../financial-events';
import { REFUND_FEE_BASIS, REFUND_FEE_DEFAULT } from '../refund-fee-policy';

/**
 * The shipped default: a refunded payment is not charged a gateway fee, because that is
 * what Kashier's published terms say. Every figure here is the same row the 'charged'
 * model in statement.test.ts uses, so the two files read as the before and the after.
 */

const base = {
  payment_id: 'p', student_id: 'st', subject_id: 'sub', teacher_id: 'te', gateway_id: 'gw',
  provider_payment_id: 'TX-1', currency: 'EGP', created_at: '2026-12-06T10:00:00Z',
  updated_at: '2026-12-07T10:00:00Z', plan_days: 30, is_renewal: false,
} as const;

const ledger = (over: Record<string, unknown>) => ({
  ...base,
  status: 'paid',
  gross_amount: 350,
  teacher_share: 252.5,
  platform_share: 84.87,
  gateway_fee: 12.63,
  gateway_fee_mode: 'deducted',
  ...over,
});

const classify = (r: Record<string, unknown>) => classifyRow(r as never, { fee: Number(r.gateway_fee), base: Number(r.gross_amount) }, false);
const day = (r: { row: { created_at: string } }) => r.row.created_at.slice(0, 10);
const expenseDay = () => '2026-12-06';

beforeEach(() => { delete process.env.REFUND_FEE_POLICY; });
afterEach(() => { delete process.env.REFUND_FEE_POLICY; });

describe('a refunded order costs no gateway fee (the shipped default)', () => {
  it('the default is not_charged, and the basis is Kashier’s own wording', () => {
    expect(REFUND_FEE_DEFAULT).toBe('not_charged');
    expect(REFUND_FEE_BASIS.quote).toBe('Refunded and failed payments are not charged.');
    expect(REFUND_FEE_BASIS.sources).toContain('https://www.kashier.io/pricing');
  });

  it('the fee is not a cost and not a loss: the row nets to zero', () => {
    const t = summarize([classify(ledger({ status: 'refunded' }))], 0);
    expect(fromCents(t.grossC)).toBe(350);
    expect(fromCents(t.refundsC)).toBe(350);
    expect(fromCents(t.feesC)).toBe(0);
    expect(fromCents(t.refundFeesC)).toBe(0);
    expect(fromCents(t.netReceivedC)).toBe(0);
    expect(fromCents(t.netProfitC)).toBe(0);
    expect(t.checkOk).toBe(true);
  });

  it('a paid sale next to a refunded one keeps the sale profit and loses nothing to the refund', () => {
    const paid = ledger({ id: 'p', order_id: 'op', gross_amount: 450, teacher_share: 200, platform_share: 238.4, gateway_fee: 11.6 });
    const refunded = ledger({ id: 'r', order_id: 'or', status: 'refunded', gross_amount: 300, teacher_share: 215, platform_share: 73.75, gateway_fee: 11.25 });
    const t = summarize([paid, refunded].map(classify), 0);
    expect(fromCents(t.platformGrossC)).toBe(238.4);
    expect(fromCents(t.refundFeesC)).toBe(0);
    expect(fromCents(t.netProfitC)).toBe(238.4);
    expect(t.checkOk).toBe(true);
  });

  it('the trend bucket of a refund-only day is zero, not minus the fee', () => {
    const pts = trendPoints([classify(ledger({ status: 'refunded' }))], [], day, expenseDay);
    expect(pts).toHaveLength(1);
    expect(fromCents(pts[0].refundsC)).toBe(350);
    expect(fromCents(pts[0].refundFeesC)).toBe(0);
    expect(fromCents(pts[0].netProfitC)).toBe(0);
  });

  it('the events model drops the fee event of a refunded payment, so the two paths agree', () => {
    const refunded = classify(ledger({ status: 'refunded' }));
    const events = eventsFromLedgerRow(refunded, {});
    const totals = totalsFromEvents(events, 0);
    expect(fromCents(totals.grossC)).toBe(350);
    expect(fromCents(totals.feesC)).toBe(0);
    expect(fromCents(totals.refundFeesC)).toBe(0);
    expect(fromCents(totals.netReceivedC)).toBe(0);
  });

  it('flipping the one flag brings the fee back as a cost, on the same rows', () => {
    process.env.REFUND_FEE_POLICY = 'charged';
    const t = summarize([classify(ledger({ status: 'refunded' }))], 0);
    expect(fromCents(t.feesC)).toBe(12.63);
    expect(fromCents(t.refundFeesC)).toBe(12.63);
    expect(fromCents(t.netProfitC)).toBe(-12.63);
    expect(t.checkOk).toBe(true);
  });
});

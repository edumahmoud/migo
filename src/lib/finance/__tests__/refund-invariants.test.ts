/**
 * The refund cases that decide whether the money books can be trusted:
 * a refund that lands after the month closes, a partial refund, a second
 * refund on the same sale, a refund that fails or is still in flight, and a
 * gateway callback that arrives more than once.
 *
 * These run on the functions the screens actually call (`buildStatement`,
 * `resolveRefundStatus`, `teacherStateOf`), so a regression here is a
 * regression on the statement and the admin log, not on a copy of the maths.
 */
import { describe, expect, it } from 'bun:test';
import { buildStatement, type StatementPayoutRow, type StatementRefundRow, type StatementSaleRow } from '../teacher-statement';
import { resolveRefundStatus } from '../refund-status';
import { teacherStateOf } from '../refunds';

const sale = (over: Partial<StatementSaleRow> = {}): StatementSaleRow => ({
  id: 'l1',
  created_at: '2026-11-20T10:00:00Z',
  teacher_share: 304.4,
  gross_amount: 400,
  status: 'paid',
  subject_id: 's1',
  order_id: 'o1',
  provider_payment_id: '778899',
  ...over,
});

const refund = (over: Partial<StatementRefundRow> = {}): StatementRefundRow => ({
  id: 'r1',
  created_at: '2026-11-28T10:00:00Z',
  completed_at: '2026-12-02T10:00:00Z',
  amount: 400,
  teacher_part: 304.4,
  status: 'completed',
  subject_id: 's1',
  ledger_id: 'l1',
  ...over,
});

function statement(month: string, parts: { sales?: StatementSaleRow[]; refunds?: StatementRefundRow[]; payouts?: StatementPayoutRow[]; eligible?: number; held?: number }) {
  return buildStatement({
    month,
    sales: parts.sales ?? [],
    refunds: parts.refunds ?? [],
    payouts: parts.payouts ?? [],
    eligible: parts.eligible ?? 0,
    heldInWindow: parts.held ?? 0,
  });
}

describe('a refund that lands after the month closes', () => {
  it('belongs to the month it completed in, and the earlier month keeps its balance', () => {
    const sales = [sale()];
    const refunds = [refund({ created_at: '2026-11-28T10:00:00Z', completed_at: '2026-12-02T10:00:00Z' })];

    const november = statement('2026-11', { sales, refunds, eligible: 304.4 });
    expect(november.totals.earned).toBe(304.4);
    expect(november.totals.refunds).toBe(0);
    expect(november.totals.closing).toBe(304.4);
    expect(november.rows.some((r) => r.kind === 'refund')).toBe(false);

    const december = statement('2026-12', { sales, refunds });
    expect(december.totals.opening).toBe(304.4);
    expect(december.totals.earned).toBe(0);
    expect(december.totals.refunds).toBe(-304.4);
    expect(december.totals.refundsGross).toBe(400);
    expect(december.totals.closing).toBe(0);
    expect(december.check.diff).toBe(0);
  });

  it('a refund still in flight at month end does not touch the month it was created in', () => {
    const refunds = [refund({ status: 'pending', completed_at: null })];
    const november = statement('2026-11', { sales: [sale()], refunds, eligible: 304.4 });
    expect(november.totals.refunds).toBe(0);
    expect(november.totals.pendingRefunds).toBe(304.4);
    expect(november.totals.closing).toBe(304.4);
  });
});

describe('partial refunds', () => {
  const sales = [sale()];
  const refunds = [
    refund({ id: 'r1', amount: 100, teacher_part: 76.1, completed_at: '2026-12-02T10:00:00Z' }),
    refund({ id: 'r2', amount: 150, teacher_part: 114.15, completed_at: '2026-12-09T10:00:00Z' }),
  ];

  it('each one takes back only its own share, and they add up', () => {
    const dec = statement('2026-12', { sales, refunds, eligible: 114.15 });
    expect(dec.totals.refunds).toBe(-190.25);
    expect(dec.totals.refundsGross).toBe(250);
    expect(dec.totals.closing).toBe(114.15);
    expect(dec.totals.refundCount).toBe(2);
    expect(dec.check.diff).toBe(0);
  });

  it('the order stays paid while any part of it is still the student money', () => {
    const d = resolveRefundStatus([{ order_id: 'o1', gross: 400, refunded: 250 }]);
    expect(d.orders.get('o1')).toBe('paid');
    expect(d.payment).toBe('paid');
  });
});

describe('a second refund on the same sale', () => {
  it('cannot take back more than the sale: the booking layer stops at the gross', () => {
    // finalize_refund raises "refund exceeds the paid amount" for anything above
    // gross − completed, so the decision function never sees a sum above the gross.
    const d = resolveRefundStatus([{ order_id: 'o1', gross: 400, refunded: 400 }]);
    expect(d.orders.get('o1')).toBe('refunded');
    expect(d.payment).toBe('refunded');
  });

  it('a fully refunded sale nets to zero: the share goes in, the refund takes it back', () => {
    const sales = [sale({ status: 'refunded', created_at: '2026-12-05T10:00:00Z' })];
    const refunds = [refund({ created_at: '2026-12-19T10:00:00Z', completed_at: '2026-12-20T10:00:00Z' })];
    const dec = statement('2026-12', { sales, refunds });
    expect(dec.totals.closing).toBe(0);
    expect(dec.totals.earned).toBe(304.4);
    expect(dec.totals.refunds).toBe(-304.4);
    expect(dec.totals.teacherShare).toBe(0);
    // The two rows are the same transaction, so they carry one reference and the
    // sale is flagged as refunded instead of reading like fresh income.
    const saleRow = dec.rows.find((r) => r.kind === 'sale');
    const refundRow = dec.rows.find((r) => r.kind === 'refund');
    expect(saleRow?.refunded).toBe(true);
    expect(saleRow?.ref).toBe(refundRow?.ref);
    expect(saleRow?.ref).toBe('778899');
  });
});

describe('a refund that failed or is stuck', () => {
  const sales = [sale()];

  it('a failed refund changes nothing on the statement', () => {
    const refunds = [refund({ status: 'failed', completed_at: null })];
    const dec = statement('2026-12', { sales, refunds, eligible: 304.4 });
    expect(dec.totals.refunds).toBe(0);
    expect(dec.totals.closing).toBe(304.4);
    expect(dec.rows.some((r) => r.kind === 'refund')).toBe(false);
    expect(dec.check.diff).toBe(0);
  });

  it('a pending refund is reported, not deducted', () => {
    const refunds = [refund({ status: 'pending', completed_at: null, created_at: '2026-12-05T10:00:00Z' })];
    const dec = statement('2026-12', { sales, refunds, eligible: 304.4 });
    expect(dec.totals.refunds).toBe(0);
    expect(dec.totals.pendingRefunds).toBe(304.4);
    expect(dec.totals.closing).toBe(304.4);
    expect(dec.check.diff).toBe(0);
  });
});

describe('the same gateway callback arriving twice', () => {
  it('lands on the same decision every time (the booking row is the guard)', () => {
    const rows = [{ order_id: 'o1', gross: 400, refunded: 400 }];
    const first = resolveRefundStatus(rows);
    const second = resolveRefundStatus(rows);
    expect(second.orders.get('o1')).toBe(first.orders.get('o1') as string);
    expect(second.payment).toBe(first.payment);
  });

  it('building the statement twice from the same rows gives the same figures', () => {
    const parts = { sales: [sale({ status: 'refunded' })], refunds: [refund()] };
    const a = statement('2026-12', parts);
    const b = statement('2026-12', parts);
    expect(b.totals).toEqual(a.totals);
    expect(b.rows.length).toBe(a.rows.length);
  });

  it('one refund row, one deduction: the teacher state follows the single booking', () => {
    // The unique index on provider_refund_id (v215) is what keeps a replay from
    // inserting a second row; given one row, the deduction is counted once.
    const settled = { teacher_was_settled: true, teacher_part: 304.4 };
    expect(teacherStateOf({ ...settled, teacher_recovered: 0 })).toBe('pending_deduction');
    expect(teacherStateOf({ ...settled, teacher_recovered: 100 })).toBe('partly_deducted');
    expect(teacherStateOf({ ...settled, teacher_recovered: 304.4 })).toBe('deducted');
  });
});

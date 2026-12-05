import { describe, expect, it } from 'bun:test';
import { buildStatement, statementCsv, type StatementPayoutRow, type StatementRefundRow, type StatementSaleRow } from '../teacher-statement';

// Cairo is UTC+2 in winter (UTC+3 under DST). December dates below are +02:00.
const D = (day: string, hms = '12:00:00') => `${day}T${hms}+02:00`;

const sale = (over: Partial<StatementSaleRow> = {}): StatementSaleRow => ({
  id: 'sale-1',
  created_at: D('2026-12-05'),
  teacher_share: 304.4,
  gross_amount: 400,
  status: 'paid',
  subject_id: 'subj-1',
  subject_title: 'ICT',
  ...over,
});

const refund = (over: Partial<StatementRefundRow> = {}): StatementRefundRow => ({
  id: 'refund-1',
  created_at: D('2026-12-10'),
  completed_at: D('2026-12-10'),
  amount: 400,
  teacher_part: 318.4,
  status: 'completed',
  ...over,
});

const payout = (over: Partial<StatementPayoutRow> = {}): StatementPayoutRow => ({
  id: 'payout-1',
  amount: 100,
  status: 'completed',
  created_at: D('2026-12-20'),
  executed_at: D('2026-12-20'),
  ...over,
});

describe('teacher-statement', () => {
  it('a sale adds the teacher share to the running balance', () => {
    const st = buildStatement({ month: '2026-12', sales: [sale()], refunds: [], payouts: [], eligible: 304.4 });
    expect(st.rows).toHaveLength(1);
    expect(st.rows[0].kind).toBe('sale');
    expect(st.rows[0].label).toBe('ICT');
    expect(st.totals.earned).toBe(304.4);
    expect(st.totals.closing).toBe(304.4);
    expect(st.check.ok).toBe(true);
  });

  it('a full refund takes back the teacher part, fee included, leaving the fee as a negative balance', () => {
    // 304.40 share + 14.00 gateway fee the teacher bears = 318.40.
    const st = buildStatement({
      month: '2026-12',
      sales: [sale({ status: 'refunded' })],
      refunds: [refund()],
      payouts: [],
      openDebits: 14,
      eligible: 0,
    });
    expect(st.totals.earned).toBe(304.4);
    expect(st.totals.refunds).toBe(-318.4);
    expect(st.totals.closing).toBe(-14);
    // The debit is a memo, never a second charge.
    expect(st.totals.openDebits).toBe(14);
    expect(st.totals.payable).toBe(-14);
    // closing (-14) must agree with eligible (0) minus open debits (14).
    expect(st.check.ok).toBe(true);
    expect(st.check.diff).toBe(0);
  });

  it('a partial refund only moves the refunded course', () => {
    const st = buildStatement({
      month: '2026-12',
      sales: [
        sale({ id: 'sale-a', teacher_share: 304.4, gross_amount: 400 }),
        sale({ id: 'sale-b', created_at: D('2026-12-06'), teacher_share: 152.2, gross_amount: 200, status: 'paid' }),
      ],
      refunds: [refund({ id: 'refund-a', amount: 200, teacher_part: 152.2 + 14 })],
      payouts: [],
      openDebits: 14,
      eligible: 304.4,
    });
    expect(st.totals.earned).toBe(456.6);
    expect(st.totals.refunds).toBe(-166.2);
    expect(st.totals.closing).toBe(290.4);
    expect(st.totals.payable).toBe(290.4);
    expect(st.check.ok).toBe(true);
  });

  it('carries the opening balance from the months before', () => {
    const st = buildStatement({
      month: '2026-12',
      sales: [sale({ created_at: D('2026-11-20'), teacher_share: 100, gross_amount: 200 })],
      refunds: [],
      payouts: [],
      eligible: 100,
    });
    expect(st.totals.opening).toBe(100);
    expect(st.totals.closing).toBe(100);
    expect(st.rows).toHaveLength(0);
  });

  it('a completed payout leaves the balance', () => {
    const st = buildStatement({
      month: '2026-12',
      sales: [sale({ teacher_share: 500, gross_amount: 700 })],
      refunds: [],
      payouts: [payout({ amount: 200 })],
      eligible: 300,
    });
    expect(st.totals.opening).toBe(0);
    expect(st.totals.payouts).toBe(-200);
    expect(st.totals.closing).toBe(300);
    expect(st.totals.payoutCount).toBe(1);
    expect(st.check.ok).toBe(true);
  });

  it('a payout still in flight does not break the check', () => {
    const st = buildStatement({
      month: '2026-12',
      sales: [sale({ teacher_share: 500, gross_amount: 700 })],
      refunds: [],
      payouts: [payout({ amount: 200, status: 'processing', executed_at: null })],
      eligible: 500,
    });
    expect(st.totals.payouts).toBe(0);
    expect(st.totals.closing).toBe(500);
    expect(st.check.ok).toBe(true);
    expect(st.check.reason).toBeNull();
  });

  it('reports a mismatch instead of hiding it', () => {
    const st = buildStatement({
      month: '2026-12',
      sales: [sale({ teacher_share: 500, gross_amount: 700 })],
      refunds: [],
      payouts: [],
      eligible: 400,
    });
    expect(st.totals.closing).toBe(500);
    expect(st.check.ok).toBe(false);
    expect(st.check.diff).toBe(100);
    expect(st.check.reason).toBe('closing_does_not_match_payable');
  });

  it('dates a refund by its completion, not by the day it was started', () => {
    const st = buildStatement({
      month: '2027-01',
      sales: [sale({ created_at: D('2026-12-20') })],
      refunds: [refund({ created_at: D('2026-12-31', '22:00:00'), completed_at: D('2027-01-01', '00:30:00') })],
      payouts: [],
      openDebits: 14,
      eligible: 0,
    });
    expect(st.rows.map((r) => r.kind)).toEqual(['refund']);
    expect(st.totals.opening).toBe(304.4);
    expect(st.totals.refunds).toBe(-318.4);
    expect(st.totals.closing).toBe(-14);
  });

  it('keeps refunds still in flight out of the balance and shows them as pending', () => {
    const st = buildStatement({
      month: '2026-12',
      sales: [sale()],
      refunds: [refund({ status: 'pending', completed_at: null, teacher_part: 100 })],
      payouts: [],
      eligible: 304.4,
    });
    expect(st.totals.refunds).toBe(0);
    expect(st.totals.pendingRefunds).toBe(100);
    expect(st.totals.closing).toBe(304.4);
  });

  it('ignores failed and pending sales', () => {
    const st = buildStatement({
      month: '2026-12',
      sales: [
        sale({ id: 'a', status: 'failed' }),
        sale({ id: 'b', status: 'pending' }),
        sale({ id: 'c', status: 'paid' }),
      ],
      refunds: [],
      payouts: [],
      eligible: 304.4,
    });
    expect(st.rows).toHaveLength(1);
    expect(st.totals.salesCount).toBe(1);
  });

  it('writes an Excel-friendly CSV with a totals block', () => {
    const st = buildStatement({
      month: '2026-12',
      sales: [sale()],
      refunds: [refund()],
      payouts: [],
      openDebits: 14,
      eligible: 0,
    });
    const csv = statementCsv(st, {
      headers: ['التاريخ', 'النوع', 'البيان', 'المبلغ', 'حصة المدرس', 'التغيير', 'الرصيد'],
      kinds: { sale: 'بيع', refund: 'مرتجع', payout: 'تسوية' },
      totals: ['رصيد افتتاحي', 'المبيعات', 'المرتجعات', 'التسويات', 'رصيد الإقفال', 'رسوم بوابة مدين بها'],
    });
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv).toContain('\r\n');
    expect(csv).toContain('بيع');
    expect(csv).toContain('مرتجع');
    expect(csv).toContain('2026-12-05');
    expect(csv).toContain('-14.00');
    const lines = csv.split('\r\n').filter(Boolean);
    expect(lines[0].replace('\uFEFF', '').split(',')[0]).toBe('التاريخ');
    expect(lines[lines.length - 1]).toBe('رسوم بوابة مدين بها,14.00');
  });
});

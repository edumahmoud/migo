import { describe, expect, it } from 'bun:test';
import {
  buildStatement,
  filterStatementRows,
  statementCsv,
  summarizeRows,
  type StatementPayoutRow,
  type StatementRefundRow,
  type StatementSaleRow,
} from '../teacher-statement';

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

  it('takes shares still inside the refund window out of the comparison', () => {
    // The real case: 304.40 sale refunded for 318.40, then a 225.50 sale that is
    // still inside the window. Closing 211.50, payable −14.00, and no alarm.
    const st = buildStatement({
      month: '2026-12',
      sales: [
        sale({ id: 'sale-1', teacher_share: 304.4, created_at: D('2026-12-04', '09:15:00') }),
        sale({ id: 'sale-2', teacher_share: 225.5, created_at: D('2026-12-05', '11:05:00') }),
      ],
      refunds: [refund({ created_at: D('2026-12-04', '18:20:00'), completed_at: D('2026-12-04', '18:20:00') })],
      payouts: [],
      eligible: -14,
      heldInWindow: 225.5,
    });
    expect(st.totals.closing).toBe(211.5);
    expect(st.totals.heldInWindow).toBe(225.5);
    expect(st.totals.payable).toBe(-14);
    expect(st.check.ok).toBe(true);
    expect(st.check.diff).toBe(0);
  });

  it('shows held as what is left of the balance, so the two cards add up to it', () => {
    // 225.50 held, a 14.00 fee owed, balance 211.50: the card must not claim more
    // than the teacher has.
    const st = buildStatement({
      month: '2026-12',
      sales: [
        sale({ id: 'sale-1', teacher_share: 304.4, created_at: D('2026-12-04', '09:15:00') }),
        sale({ id: 'sale-2', teacher_share: 225.5, created_at: D('2026-12-05', '11:05:00') }),
      ],
      refunds: [refund({ created_at: D('2026-12-04', '18:20:00'), completed_at: D('2026-12-04', '18:20:00') })],
      payouts: [],
      eligible: 0,
      openDebits: 14,
      heldInWindow: 225.5,
    });
    expect(st.totals.closing).toBe(211.5);
    expect(st.totals.payable).toBe(-14);
    expect(st.totals.heldNet).toBe(211.5);
    expect(Math.max(0, st.totals.payable) + st.totals.heldNet).toBe(st.totals.closing);
  });

  it('keeps available + held equal to the closing balance across the cases', () => {
    const cases = [
      // [closing pieces], held, eligible, debits
      { sales: [500], held: 0, eligible: 500, debits: 0, closing: 500 },
      { sales: [500], held: 200, eligible: 300, debits: 0, closing: 500 },
      { sales: [500], held: 700, eligible: -200, debits: 0, closing: 500 },
      { sales: [100], held: 0, eligible: 100, debits: 150, closing: 100 },
    ];
    for (const c of cases) {
      const st = buildStatement({
        month: '2026-12',
        sales: c.sales.map((v, i) => sale({ id: `s${i}`, teacher_share: v, created_at: D(`2026-12-0${i + 1}`) })),
        refunds: [],
        payouts: [],
        eligible: c.eligible,
        openDebits: c.debits,
        heldInWindow: c.held,
      });
      expect(st.totals.closing).toBe(c.closing);
      expect(Math.max(0, st.totals.payable) + st.totals.heldNet).toBe(c.closing);
    }
  });

  it('never shows held above zero when the balance is negative', () => {
    const st = buildStatement({
      month: '2026-12',
      sales: [sale({ teacher_share: 100 })],
      refunds: [refund({ teacher_part: 250 })],
      payouts: [],
      eligible: -150,
      openDebits: 0,
      heldInWindow: 0,
    });
    expect(st.totals.closing).toBe(-150);
    expect(Math.max(0, st.totals.payable)).toBe(0);
    expect(st.totals.heldNet).toBe(0);
  });

  it('still reports a real mismatch once held shares are excluded', () => {
    const st = buildStatement({
      month: '2026-12',
      sales: [sale({ teacher_share: 500, gross_amount: 700 })],
      refunds: [],
      payouts: [],
      eligible: 300,
      heldInWindow: 100,
    });
    expect(st.check.ok).toBe(false);
    expect(st.check.diff).toBe(100);
    expect(st.check.reason).toBe('closing_does_not_match_payable');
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
      refunds: [refund({ provider_refund_id: '774422' })],
      payouts: [],
      openDebits: 14,
      eligible: 0,
    });
    const csv = statementCsv(st, {
      headers: ['التاريخ', 'النوع', 'البيان', 'المبلغ', 'الأثر على رصيدك', 'الرصيد'],
      kinds: { sale: 'بيع', refund: 'مرتجع', payout: 'تسوية' },
      withdraw: 'سحب',
      refHeader: 'مرجع مرتجع المزود',
      netMovement: 'صافي حركة الشهر',
      totals: {
        opening: 'رصيد افتتاحي',
        earned: 'حصتك من المبيعات',
        teacherShare: 'إجمالي حصتي',
        refunds: 'إجمالي المرتجعات',
        payouts: 'إجمالي التسويات',
        closing: 'رصيد الإقفال',
        feeDue: 'رسوم بوابة مدين بها',
      },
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
    // seven columns: the last one is the gateway's own refund reference
    expect(lines[0].replace('\uFEFF', '').split(',')).toHaveLength(7);
    expect(lines[0].replace('\uFEFF', '').split(',')[6]).toBe('مرجع مرتجع المزود');
    const refundRow = lines.find((l) => l.includes('مرتجع') && l.includes('2026-12-10'))!;
    expect(refundRow.split(',')[6]).toBe('774422');
    // a sale row leaves the reference column empty
    const saleRow = lines.find((l) => l.includes('بيع') && l.includes('2026-12-05'))!;
    expect(saleRow.split(',')[6]).toBe('');
    const closingRow = lines.find((l) => l.includes('صافي حركة الشهر'))!;
    expect(closingRow.split(',')).toHaveLength(7);
    expect(closingRow.split(',')[5]).toBe(st.totals.closing.toFixed(2));
  });

  it('carries the gateway refund reference on the refund row only', () => {
    const st = buildStatement({
      month: '2026-12',
      sales: [sale()],
      refunds: [
        refund({ id: 'r-gateway', provider_refund_id: ' 998877 ' }),
        refund({ id: 'r-manual', provider_refund_id: null }),
      ],
      payouts: [],
      eligible: 0,
    });
    const refunds = st.rows.filter((r) => r.kind === 'refund');
    const gateway = refunds.find((r) => r.id === 'r-gateway')!;
    const manual = refunds.find((r) => r.id === 'r-manual')!;
    // The provider's own refund id, trimmed — what an admin reads off the gateway dashboard.
    expect(gateway.refund_ref).toBe('998877');
    // A manual refund never touched a gateway, so there is nothing to show.
    expect(manual.refund_ref).toBeNull();
    const saleRow = st.rows.find((r) => r.kind === 'sale')!;
    expect(saleRow.refund_ref ?? null).toBeNull();
  });
});

describe('statement filter (view only)', () => {
  const built = () =>
    buildStatement({
      month: '2026-12',
      sales: [
        sale({ id: 's1', teacher_share: 280, created_at: D('2026-12-02') }),
        sale({ id: 's2', teacher_share: 245.5, created_at: D('2026-12-05') }),
      ],
      refunds: [refund({ id: 'f1', teacher_part: 280, created_at: D('2026-12-10'), completed_at: D('2026-12-10') })],
      payouts: [payout({ id: 'p1', amount: 200, created_at: D('2026-12-20'), executed_at: D('2026-12-20') })],
      eligible: 45.5,
    });

  it('all returns every row, in statement order', () => {
    const st = built();
    expect(filterStatementRows(st.rows, 'all')).toEqual(st.rows);
    expect(st.rows.map((r) => r.kind)).toEqual(['sale', 'sale', 'refund', 'payout']);
  });

  it('sales keeps only sale rows and refunds only refund rows', () => {
    const st = built();
    const sales = filterStatementRows(st.rows, 'sales');
    const refunds = filterStatementRows(st.rows, 'refunds');
    expect(sales.map((r) => r.id)).toEqual(['s1', 's2']);
    expect(refunds.map((r) => r.id)).toEqual(['f1']);
    expect(sales.every((r) => r.kind === 'sale')).toBe(true);
    expect(refunds.every((r) => r.kind === 'refund')).toBe(true);
  });

  it('summarising every row matches the month totals the server built', () => {
    const st = built();
    const sum = summarizeRows(st.rows);
    expect(sum.earned).toBe(st.totals.earned);
    expect(sum.refunds).toBe(st.totals.refunds);
    expect(sum.payouts).toBe(st.totals.payouts);
    expect(sum.teacherShare).toBe(st.totals.teacherShare);
    expect(sum.net).toBe(st.totals.closing);
    expect(sum.count).toBe(st.rows.length);
  });

  it('filtered totals cover the shown rows only', () => {
    const st = built();
    const sales = summarizeRows(filterStatementRows(st.rows, 'sales'));
    expect(sales.earned).toBe(525.5);
    expect(sales.refunds).toBe(0);
    expect(sales.payouts).toBe(0);
    expect(sales.net).toBe(525.5);
    expect(sales.count).toBe(2);
    expect(sales.teacherShare).toBe(525.5);

    const refunds = summarizeRows(filterStatementRows(st.rows, 'refunds'));
    expect(refunds.earned).toBe(0);
    expect(refunds.refunds).toBe(-280);
    expect(refunds.net).toBe(-280);
    expect(refunds.count).toBe(1);
  });

  it('an empty view summarises to zero, not to the month', () => {
    const st = buildStatement({ month: '2026-12', sales: [sale()], refunds: [], payouts: [], eligible: 304.4 });
    const refunds = summarizeRows(filterStatementRows(st.rows, 'refunds'));
    expect(refunds).toEqual({ earned: 0, refunds: 0, payouts: 0, teacherShare: 0, net: 0, count: 0 });
    expect(st.totals.closing).toBe(304.4);
  });

  it('totals the حصتي column exactly (cents), net of refunds, month and filtered', () => {
    const st = built();
    const columnSum = st.rows.reduce((sum, r) => sum + Math.round(r.teacher * 100), 0) / 100;
    expect(st.totals.teacherShare).toBe(columnSum);
    // 525.5 of sales shares minus the 280 refunded share
    expect(st.totals.teacherShare).toBe(245.5);
    // a refund row shows its share as a negative, so the column itself adds up to the net
    expect(st.rows.filter((r) => r.kind === 'refund').every((r) => r.teacher < 0)).toBe(true);
    expect(summarizeRows(filterStatementRows(st.rows, 'refunds')).teacherShare).toBe(-280);
    expect(summarizeRows(filterStatementRows(st.rows, 'sales')).teacherShare).toBe(525.5);
  });

  it('keeps the balance reconciling: opening + movements = closing', () => {
    const st = built();
    const movements = st.rows.reduce((sum, r) => sum + Math.round(r.change * 100), 0) / 100;
    expect(Math.round((st.totals.opening + movements) * 100) / 100).toBe(st.totals.closing);
  });

  it('adds in cents so long decimals do not drift', () => {
    const rows = [0.1, 0.2, 0.3].map((v, i) => ({
      id: `x${i}`,
      kind: 'sale' as const,
      date: D('2026-12-02'),
      label: null,
      gross: v,
      teacher: v,
      change: v,
      balance: v,
      status: 'paid',
    }));
    expect(summarizeRows(rows).net).toBe(0.6);
  });
});

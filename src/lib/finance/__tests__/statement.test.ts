import { describe, expect, it } from 'bun:test';
import {
  type LedgerInput, addDays, cairoDayHour, classifyRow, defaultGroup, expenseOccurrences, fromCents, pctChange, previousPeriod, resolvePeriod, summarize,
} from '../statement';

const base = { student_id: 's', subject_id: 'c', teacher_id: 't', gateway_id: 'g', status: 'paid', created_at: '2026-12-01T10:00:00Z', gateway_fee: 0 };
const onTop = (i: number): LedgerInput => ({ ...base, id: `a${i}`, order_id: `oa${i}`, gross_amount: 465.38, teacher_share: 350, platform_share: 115.38, gateway_fee_mode: 'on_top' });
// 450 deducted orders: teacher share 0/25/50/75/100%

function fixture() {
  const rows: LedgerInput[] = [];
  const info = new Map<string, { fee: number | null; base: number | null }>();
  for (let i = 0; i < 6; i++) { const r = onTop(i); rows.push(r); info.set(r.order_id!, { fee: 15.38, base: 450 }); }
  return { rows, info };
}

describe('statement', () => {
  it('on-top orders: fee is carved out of platform_share', () => {
    const { rows, info } = fixture();
    const c = rows.map((r) => classifyRow(r, info.get(r.order_id!), false));
    const t = summarize(c, 0);
    expect(fromCents(t.grossC)).toBe(2792.28);
    expect(fromCents(t.feesC)).toBe(92.28);
    expect(fromCents(t.teachersC)).toBe(2100);
    expect(fromCents(t.platformGrossC)).toBe(600);
    expect(t.checkDiffC).toBe(0);
    expect(t.checkOk).toBe(true);
  });

  it('deducted order uses the ledger fee and balances', () => {
    const r: LedgerInput = { ...base, id: 'd', order_id: 'od', gross_amount: 450, teacher_share: 200, platform_share: 238.4, gateway_fee: 11.6, gateway_fee_mode: 'deducted' };
    const t = summarize([classifyRow(r, { fee: 11.6, base: 450 }, false)], 0);
    expect(fromCents(t.feesC)).toBe(11.6);
    expect(fromCents(t.platformGrossC)).toBe(238.4);
    expect(t.checkDiffC).toBe(0);
  });

  it('flags orders with no gateway data instead of guessing', () => {
    const r = onTop(1);
    const t = summarize([classifyRow(r, undefined, false)], 0);
    expect(t.noGatewayDataCount).toBe(1);
    expect(t.feesC).toBe(0);
  });

  it('refunds only hit gross and refunds; pending and failed are counted', () => {
    const rf = { ...onTop(1), status: 'refunded' };
    const pe = { ...onTop(2), status: 'pending' };
    const fa = { ...onTop(3), status: 'failed' };
    const t = summarize([rf, pe, fa].map((r) => classifyRow(r, { fee: 15.38, base: 450 }, false)), 0);
    expect(t.refundCount).toBe(1); expect(t.pendingCount).toBe(1); expect(t.failedCount).toBe(1);
    expect(fromCents(t.refundsC)).toBe(465.38);
    expect(t.teachersC).toBe(0);
    expect(t.checkDiffC).toBe(0);
  });

  it('expenses reduce net profit and margin uses net received', () => {
    const { rows, info } = fixture();
    const t = summarize(rows.map((r) => classifyRow(r, info.get(r.order_id!), false)), 10000);
    expect(fromCents(t.netProfitC)).toBe(500);
    expect(t.marginPct).toBe(Math.round((500 / 2700) * 10000) / 100);
  });
});

describe('expenses and periods', () => {
  const e = { id: 'x', title: 'Hosting', category: 'hosting', amount: 100, expense_date: '2026-01-31', recurrence: 'monthly' as const, recurrence_end: null };
  it('monthly recurrence counts once per month and clamps month end', () => {
    const o = expenseOccurrences(e, '2026-02-01', '2026-04-30');
    expect(o.map((x) => x.date)).toEqual(['2026-02-28', '2026-03-31', '2026-04-30']);
  });
  it('yearly recurrence and recurrence_end', () => {
    expect(expenseOccurrences({ ...e, recurrence: 'yearly' }, '2026-01-01', '2028-12-31')).toHaveLength(3);
    expect(expenseOccurrences({ ...e, recurrence_end: '2026-03-01' }, '2026-01-01', '2026-12-31')).toHaveLength(2);
  });
  it('one-off outside the period is ignored', () => {
    expect(expenseOccurrences({ ...e, recurrence: 'none' }, '2026-02-01', '2026-02-28')).toHaveLength(0);
  });
  it('period helpers', () => {
    expect(resolvePeriod('last_month', '2026-01-15')).toEqual({ from: '2025-12-01', to: '2025-12-31' });
    expect(resolvePeriod('7d', '2026-12-02')).toEqual({ from: '2026-11-26', to: '2026-12-02' });
    expect(previousPeriod('2026-12-01', '2026-12-10')).toEqual({ from: '2026-11-21', to: '2026-11-30' });
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(cairoDayHour('2026-12-03T10:30:00.000Z')).toBe('2026-12-03 12');
    expect(defaultGroup('2026-01-01', '2026-01-01')).toBe('hour');
    expect(defaultGroup('2026-01-01', '2026-01-31')).toBe('day');
    expect(defaultGroup('2026-01-01', '2026-12-31')).toBe('month');
    expect(pctChange(150, 100)).toBe(50);
    expect(pctChange(5, 0)).toBeNull();
  });
});

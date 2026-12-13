// This file pins the arithmetic of the 'charged' model: the reading that a refunded
// payment still costs its gateway fee. The shipped default is 'not_charged', following
// Kashier's published terms ("Refunded and failed payments are not charged"), and it is
// covered in refund-fee-policy.test.ts — including the same rows under both models.
process.env.REFUND_FEE_POLICY = 'charged';

import { describe, expect, it } from 'bun:test';
import {
  type LedgerInput, addDays, cairoDayHour, classifyRow, defaultGroup, expenseOccurrences, fromCents, marginPoints, pctChange, previousPeriod, resolvePeriod, summarize, trendPoints,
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

  it('a refunded order keeps costing its gateway fee; pending and failed are counted', () => {
    const rf = { ...onTop(1), status: 'refunded' };
    const pe = { ...onTop(2), status: 'pending' };
    const fa = { ...onTop(3), status: 'failed' };
    const t = summarize([rf, pe, fa].map((r) => classifyRow(r, { fee: 15.38, base: 450 }, false)), 0);
    expect(t.refundCount).toBe(1); expect(t.pendingCount).toBe(1); expect(t.failedCount).toBe(1);
    expect(fromCents(t.refundsC)).toBe(465.38);
    expect(t.teachersC).toBe(0);
    // The commission is gone with the refund, the gateway fee is not: it stays a cost.
    expect(fromCents(t.feesC)).toBe(15.38);
    expect(fromCents(t.refundFeesC)).toBe(15.38);
    expect(fromCents(t.netReceivedC)).toBe(-15.38);
    expect(fromCents(t.netProfitC)).toBe(-15.38);
    expect(t.checkDiffC).toBe(0);
    expect(t.checkOk).toBe(true);
  });

  // The December 2026 production rows that made سجل العمليات and نظرة عامة disagree.
  // get_financial_summary (v245) must return exactly these figures: shares on paid/settled
  // rows only, gateway fees on every row, net = platform income − the fees borne on refunds.
  it('production December: refunded rows are not income, fees are charged once', () => {
    const rows: LedgerInput[] = [
      { ...base, id: 'l1', order_id: 'o1', status: 'refunded', gross_amount: 300, teacher_share: 215, platform_share: 73.75, gateway_fee: 11.25, gateway_fee_mode: 'deducted' },
      { ...base, id: 'l2', order_id: 'o2', status: 'refunded', gross_amount: 350, teacher_share: 252.5, platform_share: 84.87, gateway_fee: 12.63, gateway_fee_mode: 'deducted' },
      { ...base, id: 'l3', order_id: 'o3', status: 'paid', gross_amount: 300, teacher_share: 215, platform_share: 73.75, gateway_fee: 11.25, gateway_fee_mode: 'deducted' },
      { ...base, id: 'l4', order_id: 'o4', status: 'paid', gross_amount: 350, teacher_share: 252.5, platform_share: 97.5, gateway_fee: 0, gateway_fee_mode: null },
      { ...base, id: 'l5', order_id: 'o5', status: 'paid', gross_amount: 1, teacher_share: 0, platform_share: 1, gateway_fee: 0, gateway_fee_mode: null },
      { ...base, id: 'l6', order_id: 'o6', status: 'paid', gross_amount: 350, teacher_share: 252.5, platform_share: 97.5, gateway_fee: 0, gateway_fee_mode: null },
      { ...base, id: 'l7', order_id: 'o7', status: 'refunded', gross_amount: 500, teacher_share: 365, platform_share: 118.25, gateway_fee: 16.75, gateway_fee_mode: 'deducted' },
    ];
    const info = new Map(rows.map((r) => [r.order_id as string, { fee: Number(r.gateway_fee), base: Number(r.gross_amount) }]));
    const t = summarize(rows.map((r) => classifyRow(r, info.get(r.order_id as string), false)), 0);
    expect(fromCents(t.grossC)).toBe(2151);
    // Shares: the log tab used to report 1,552.50 and 546.62 because it counted the refunded rows.
    expect(fromCents(t.teachersC)).toBe(720);
    expect(fromCents(t.platformGrossC)).toBe(269.75);
    // Fees stay a cost on every row; the platform only eats the ones on refunded orders.
    expect(fromCents(t.feesC)).toBe(51.88);
    expect(fromCents(t.refundFeesC)).toBe(40.63);
    // 269.75 − 40.63 — the old RPC said 494.74 by taking the whole fee twice.
    expect(fromCents(t.platformGrossC - t.refundFeesC)).toBe(229.12);
    expect(t.checkDiffC).toBe(0);
    expect(t.checkOk).toBe(true);
  });

  // The real case from production: two purchases, both fully refunded, no expenses.
  //   350.00 (teacher 252.50, platform 84.87, fee 12.63) and 300.00 (teacher 215.00, platform 73.75, fee 11.25)
  // Net profit must be the two gateway fees the platform paid and never got back: -23.88, not zero.
  it('production refunded pair: net profit is minus the gateway fees (-23.88)', () => {
    const a: LedgerInput = { ...base, id: 'r1', order_id: 'o1', status: 'refunded', gross_amount: 350, teacher_share: 252.5, platform_share: 84.87, gateway_fee: 12.63, gateway_fee_mode: 'deducted' };
    const b: LedgerInput = { ...base, id: 'r2', order_id: 'o2', status: 'refunded', gross_amount: 300, teacher_share: 215, platform_share: 73.75, gateway_fee: 11.25, gateway_fee_mode: 'deducted' };
    const t = summarize([a, b].map((r) => classifyRow(r, { fee: Number(r.gateway_fee), base: Number(r.gross_amount) }, false)), 0);
    expect(fromCents(t.grossC)).toBe(650);
    expect(fromCents(t.feesC)).toBe(23.88);
    expect(fromCents(t.refundFeesC)).toBe(23.88);
    expect(fromCents(t.refundsC)).toBe(650);
    expect(fromCents(t.netReceivedC)).toBe(-23.88);
    expect(fromCents(t.platformGrossC)).toBe(0);
    expect(fromCents(t.netProfitC)).toBe(-23.88);
    expect(t.checkDiffC).toBe(0);
    expect(t.checkOk).toBe(true);
  });

  it('a paid sale next to a refunded one still balances and keeps the sale profit', () => {
    const paid: LedgerInput = { ...base, id: 'p', order_id: 'op', gross_amount: 450, teacher_share: 200, platform_share: 238.4, gateway_fee: 11.6, gateway_fee_mode: 'deducted' };
    const refunded: LedgerInput = { ...base, id: 'r', order_id: 'or', status: 'refunded', gross_amount: 300, teacher_share: 215, platform_share: 73.75, gateway_fee: 11.25, gateway_fee_mode: 'deducted' };
    const t = summarize([paid, refunded].map((r) => classifyRow(r, { fee: Number(r.gateway_fee), base: Number(r.gross_amount) }, false)), 0);
    expect(fromCents(t.platformGrossC)).toBe(238.4);
    expect(fromCents(t.refundFeesC)).toBe(11.25);
    expect(fromCents(t.netProfitC)).toBe(227.15);
    expect(t.checkDiffC).toBe(0);
  });

  it('expenses reduce net profit and margin uses net received', () => {
    const { rows, info } = fixture();
    const t = summarize(rows.map((r) => classifyRow(r, info.get(r.order_id!), false)), 10000);
    expect(fromCents(t.netProfitC)).toBe(500);
    expect(t.marginPct).toBe(Math.round((500 / 2700) * 10000) / 100);
  });
});

describe('trend points', () => {
  const day = (r: { row: LedgerInput }) => r.row.created_at.slice(0, 10);
  const expenseDay = (o: { date: string }) => o.date;

  it('a day with only a refund still appears, with minus its gateway fee', () => {
    const a: LedgerInput = { ...base, id: 'r1', order_id: 'o1', status: 'refunded', created_at: '2026-12-06T10:00:00Z', gross_amount: 350, teacher_share: 252.5, platform_share: 84.87, gateway_fee: 12.63, gateway_fee_mode: 'deducted' };
    const b: LedgerInput = { ...base, id: 'r2', order_id: 'o2', status: 'refunded', created_at: '2026-12-06T11:00:00Z', gross_amount: 300, teacher_share: 215, platform_share: 73.75, gateway_fee: 11.25, gateway_fee_mode: 'deducted' };
    const pts = trendPoints([a, b].map((r) => classifyRow(r, { fee: Number(r.gateway_fee), base: Number(r.gross_amount) }, false)), [], day, expenseDay);
    expect(pts).toHaveLength(1);
    expect(fromCents(pts[0].refundsC)).toBe(650);
    expect(fromCents(pts[0].refundFeesC)).toBe(23.88);
    expect(fromCents(pts[0].netProfitC)).toBe(-23.88);
    expect(fromCents(pts[0].platformC)).toBe(0);
  });

  it('a paid day keeps its profit and a refund day adds the refund on top', () => {
    const paid: LedgerInput = { ...base, id: 'p', order_id: 'op', created_at: '2026-12-05T10:00:00Z', gross_amount: 450, teacher_share: 200, platform_share: 238.4, gateway_fee: 11.6, gateway_fee_mode: 'deducted' };
    const refunded: LedgerInput = { ...base, id: 'r', order_id: 'or', status: 'refunded', created_at: '2026-12-06T10:00:00Z', gross_amount: 300, teacher_share: 215, platform_share: 73.75, gateway_fee: 11.25, gateway_fee_mode: 'deducted' };
    const pts = trendPoints([paid, refunded].map((r) => classifyRow(r, { fee: Number(r.gateway_fee), base: Number(r.gross_amount) }, false)), [], day, expenseDay);
    expect(pts.map((p) => p.key)).toEqual(['2026-12-05', '2026-12-06']);
    expect(fromCents(pts[0].netProfitC)).toBe(238.4);
    expect(fromCents(pts[0].refundsC)).toBe(0);
    expect(fromCents(pts[1].netProfitC)).toBe(-11.25);
    expect(fromCents(pts[1].refundsC)).toBe(300);
  });

  it('expenses land on their own bucket and reduce that bucket profit', () => {
    const paid: LedgerInput = { ...base, id: 'p', order_id: 'op', created_at: '2026-12-05T10:00:00Z', gross_amount: 450, teacher_share: 200, platform_share: 238.4, gateway_fee: 11.6, gateway_fee_mode: 'deducted' };
    const pts = trendPoints([classifyRow(paid, { fee: 11.6, base: 450 }, false)], [{ date: '2026-12-05', amountCents: 5000, category: 'hosting', expenseId: 'x', title: 'Hosting' }], day, expenseDay);
    expect(fromCents(pts[0].netProfitC)).toBe(188.4);
  });
});

describe('margin chart series (money first)', () => {
  // Production case: two orders fully refunded. 350.00 → platform 84.87, fee 12.63;
  // 300.00 → platform 73.75, fee 11.25. Both fees stay charged to us.
  const paid350 = { t: '2026-12-06T10:00:00Z', kind: 'paid' as const, dP: 8487, dG: 35000, dF: 1263 };
  const paid300 = { t: '2026-12-06T11:00:00Z', kind: 'paid' as const, dP: 7375, dG: 30000, dF: 1125 };
  const ref350 = { t: '2026-12-06T12:00:00Z', kind: 'refund' as const, dP: -(8487 + 1263), dR: 35000 };
  const ref300 = { t: '2026-12-06T13:00:00Z', kind: 'refund' as const, dP: -(7375 + 1125), dR: 30000 };

  it('a refund-only period ends at minus the gateway fees, with no margin', () => {
    const pts = marginPoints([paid350, paid300, ref350, ref300]);
    expect(pts.map((p) => p.profit)).toEqual([84.87, 158.62, 61.12, -23.88]);
    expect(pts[1].margin).toBe(25.33);
    expect(pts[3].margin).toBeNull();
  });

  it('a paid-only period still matches the card, and expenses reduce it', () => {
    const paid = { t: '2026-12-05T10:00:00Z', kind: 'paid' as const, dP: 23840, dG: 45000, dF: 1160 };
    const pts = marginPoints([paid, { t: '2026-12-05T12:00:00Z', kind: 'expense' as const, dE: 5000 }]);
    expect(pts[0].profit).toBe(238.4);
    expect(pts[0].margin).toBe(54.38);
    expect(pts[1].profit).toBe(188.4);
  });

  it('the last point equals the statement net profit for the same rows', () => {
    const rows = [
      { ...base, id: 'l1', order_id: 'o1', created_at: '2026-12-06T10:00:00Z', gross_amount: 350, teacher_share: 252.5, platform_share: 84.87, gateway_fee: 12.63, gateway_fee_mode: 'deducted' as const },
      { ...base, id: 'l2', order_id: 'o2', created_at: '2026-12-06T11:00:00Z', gross_amount: 300, teacher_share: 215, platform_share: 73.75, gateway_fee: 11.25, gateway_fee_mode: 'deducted' as const },
    ];
    const classified = rows.map((r) => classifyRow({ ...r, status: 'refunded', updated_at: '2026-12-06T12:00:00Z' }, { fee: Number(r.gateway_fee), base: Number(r.gross_amount) }, false));
    const s = summarize(classified, 0);
    const events = classified.flatMap((r) => [
      { t: r.row.created_at, kind: 'paid' as const, dP: r.platformC, dG: r.grossC, dF: r.feeC },
      { t: r.row.updated_at ?? r.row.created_at, kind: 'refund' as const, dP: -(r.platformC + r.feeC), dR: r.grossC },
    ]).sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0));
    const pts = marginPoints(events);
    expect(fromCents(s.netProfitC)).toBe(-23.88);
    expect(pts[pts.length - 1].profit).toBe(fromCents(s.netProfitC));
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

describe('partial refunds', () => {
  // A 400 payment: teacher 280, platform 120, no gateway fee. 100 and 50 come back
  // later; the refund rows carry the split they were executed with.
  const paid400: LedgerInput = { ...base, id: 'p400', order_id: 'o400', gross_amount: 400, teacher_share: 280, platform_share: 120, gateway_fee_mode: 'none' };
  const refunds = { amountCents: 15000, teacherCents: 10500, platformCents: 4500 };

  it('counts the money that came back on a row that is still paid', () => {
    const t = summarize([classifyRow(paid400, { fee: 0, base: 400 }, false, refunds)], 0);
    expect(fromCents(t.grossC)).toBe(400);
    expect(fromCents(t.refundsC)).toBe(150);
    expect(fromCents(t.netReceivedC)).toBe(250);
    expect(fromCents(t.teachersC)).toBe(175);
    expect(fromCents(t.platformGrossC)).toBe(75);
    expect(fromCents(t.netProfitC)).toBe(75);
    expect(t.checkDiffC).toBe(0);
    expect(t.checkOk).toBe(true);
  });

  it('leaves a fully reversed row exactly as it was', () => {
    const reversed: LedgerInput = { ...paid400, id: 'r400', order_id: 'or400', status: 'refunded' };
    const withoutRefund = summarize([classifyRow(reversed, { fee: 0, base: 400 }, false)], 0);
    const withRefund = summarize([classifyRow(reversed, { fee: 0, base: 400 }, false, refunds)], 0);
    expect(withRefund).toEqual(withoutRefund);
    expect(fromCents(withRefund.refundsC)).toBe(400);
  });

  it('a row with no refunds is untouched', () => {
    const t = summarize([classifyRow(paid400, { fee: 0, base: 400 }, false)], 0);
    expect(fromCents(t.refundsC)).toBe(0);
    expect(fromCents(t.teachersC)).toBe(280);
    expect(fromCents(t.platformGrossC)).toBe(120);
    expect(t.checkDiffC).toBe(0);
  });

  it('the trend bucket matches the totals, and the margin chart follows', () => {
    const rows = [classifyRow(paid400, { fee: 0, base: 400 }, false, refunds)];
    const points = trendPoints(rows, [], (r) => r.row.created_at.slice(0, 10), (o) => o.date);
    expect(points).toHaveLength(1);
    expect(fromCents(points[0].refundsC)).toBe(150);
    expect(fromCents(points[0].teachersC)).toBe(175);
    expect(fromCents(points[0].platformC)).toBe(75);
    const t = summarize(rows, 0);
    expect(points[0].netProfitC).toBe(t.netProfitC);
  });
});

// The December 2026 production rows: the Kashier fee is posted by the drain after the row was
// priced, so teacher_share + platform_share still add up to the gross collected amount.
describe('deducted fee posted after the row was priced', () => {
  const lateFee = (id: string, gross: number, teacher: number, platform: number, fee: number, feePlatform: number | null): LedgerInput => ({
    ...base, id, order_id: `o${id}`, gross_amount: gross, teacher_share: teacher, platform_share: platform,
    gateway_fee: fee, gateway_fee_platform: feePlatform, gateway_fee_mode: 'deducted',
  });

  it('takes the fee out of the platform share and balances', () => {
    const r = lateFee('x', 950, 702.5, 247.5, 5.7, 5.7);
    const t = summarize([classifyRow(r, { fee: 5.7, base: 950 }, false)], 0);
    expect(fromCents(t.feesC)).toBe(5.7);
    expect(fromCents(t.teachersC)).toBe(702.5);
    // The platform keeps its commission minus the fee it absorbs, not the whole commission.
    expect(fromCents(t.platformGrossC)).toBe(241.8);
    expect(fromCents(t.netReceivedC)).toBe(944.3);
    expect(fromCents(t.netProfitC)).toBe(241.8);
    expect(t.checkDiffC).toBe(0);
    expect(t.checkOk).toBe(true);
  });

  it('both production rows together balance at the collected total', () => {
    const rows = [
      classifyRow(lateFee('a', 950, 702.5, 247.5, 5.7, 5.7), { fee: 5.7, base: 950 }, false),
      classifyRow(lateFee('b', 600, 440, 160, 5.7, 5.7), { fee: 5.7, base: 600 }, false),
    ];
    const t = summarize(rows, 0);
    expect(fromCents(t.grossC)).toBe(1550);
    expect(fromCents(t.feesC)).toBe(11.4);
    expect(fromCents(t.teachersC)).toBe(1142.5);
    expect(fromCents(t.platformGrossC)).toBe(396.1);
    expect(fromCents(t.netProfitC)).toBe(396.1);
    expect(t.checkDiffC).toBe(0);
  });

  it('the teacher bears its share when the ledger says so', () => {
    const r = lateFee('y', 450, 200, 250, 10, 0);
    const t = summarize([classifyRow(r, { fee: 10, base: 450 }, false)], 0);
    expect(fromCents(t.teachersC)).toBe(190);
    expect(fromCents(t.platformGrossC)).toBe(250);
    expect(t.checkDiffC).toBe(0);
  });

  it('treats an unrecorded split as the platform bearing the whole fee', () => {
    const r = lateFee('z', 450, 200, 250, 10, null);
    const t = summarize([classifyRow(r, { fee: 10, base: 450 }, false)], 0);
    expect(fromCents(t.teachersC)).toBe(200);
    expect(fromCents(t.platformGrossC)).toBe(240);
    expect(t.checkDiffC).toBe(0);
  });

  it('still flags a real discrepancy', () => {
    // Shares that add up to neither the gross nor the gross minus the fee: 0.70 is missing.
    const r = lateFee('w', 950, 702.5, 242.5, 5.7, 5.7);
    const t = summarize([classifyRow(r, { fee: 5.7, base: 950 }, false)], 0);
    expect(fromCents(t.platformGrossC)).toBe(242.5);
    expect(t.checkDiffC).toBe(-70);
    expect(t.checkOk).toBe(false);
  });

  it('a fee already netted at pricing is not taken out twice', () => {
    const r = lateFee('n', 450, 200, 238.4, 11.6, 11.6);
    const t = summarize([classifyRow(r, { fee: 11.6, base: 450 }, false)], 0);
    expect(fromCents(t.platformGrossC)).toBe(238.4);
    expect(t.checkDiffC).toBe(0);
  });
});

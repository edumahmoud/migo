import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { REFUND_FEE_BASIS, REFUND_FEE_DEFAULT, refundFeeIsLost, refundFeePolicyFor } from '../refund-fee-policy';
import { classifyRow, summarize, trendPoints, fromCents } from '../statement';
import { splitRefund } from '../refund-split';

/**
 * One answer per gateway. Kashier says in their own words that a refunded payment is not
 * charged; Paymob says nothing either way, so it keeps the fee as a cost; a gateway we have
 * no basis for keeps it too.
 */

const clearEnv = () => {
  delete process.env.REFUND_FEE_POLICY;
  delete process.env.REFUND_FEE_POLICY_KASHIER;
  delete process.env.REFUND_FEE_POLICY_PAYMOB;
};
beforeEach(clearEnv);
afterEach(clearEnv);

const base = {
  payment_id: 'p', student_id: 'st', subject_id: 'sub', teacher_id: 'te', gateway_id: 'gw',
  provider_payment_id: 'TX-1', currency: 'EGP', created_at: '2026-12-06T10:00:00Z',
  updated_at: '2026-12-07T10:00:00Z', plan_days: 30, is_renewal: false,
} as const;

const ledger = (over: Record<string, unknown>) => ({
  ...base, status: 'paid', gross_amount: 350, teacher_share: 252.5, platform_share: 84.87,
  gateway_fee: 12.63, gateway_fee_mode: 'deducted', ...over,
});

const classify = (r: Record<string, unknown>, provider: string | null) =>
  classifyRow(r as never, { fee: Number(r.gateway_fee), base: Number(r.gross_amount) }, false, undefined, provider);

const day = (r: { row: { created_at: string } }) => r.row.created_at.slice(0, 10);
const expenseDay = () => '2026-12-06';

describe('the policy per gateway', () => {
  it('kashier follows their published wording', () => {
    expect(refundFeePolicyFor('kashier')).toBe('not_charged');
    expect(REFUND_FEE_BASIS.kashier.quote).toBe('Refunded and failed payments are not charged.');
    expect(REFUND_FEE_BASIS.kashier.sources).toContain('https://www.kashier.io/pricing');
    // their test mode does charge a fee, so one granted refund permission settles it
    expect(REFUND_FEE_BASIS.kashier.open).toContain('5.70');
  });

  it('paymob keeps the fee until they say otherwise', () => {
    expect(refundFeePolicyFor('paymob')).toBe('charged');
    expect(REFUND_FEE_BASIS.paymob.quote).toBeUndefined();
    expect(REFUND_FEE_BASIS.paymob.open).toContain('Total Fees 0');
  });

  it('a gateway we know nothing about keeps the fee', () => {
    expect(REFUND_FEE_DEFAULT).toBe('charged');
    expect(refundFeePolicyFor('fawry')).toBe('charged');
    expect(refundFeePolicyFor(null)).toBe('charged');
    expect(refundFeePolicyFor('')).toBe('charged');
  });

  it('each gateway flips on its own, and a blanket override still works', () => {
    process.env.REFUND_FEE_POLICY_KASHIER = 'charged';
    expect(refundFeeIsLost('kashier')).toBe(true);
    expect(refundFeeIsLost('paymob')).toBe(true); // paymob was already charged

    clearEnv();
    process.env.REFUND_FEE_POLICY_PAYMOB = 'not_charged';
    expect(refundFeeIsLost('paymob')).toBe(false);
    expect(refundFeeIsLost('kashier')).toBe(false);

    clearEnv();
    process.env.REFUND_FEE_POLICY = 'not_charged';
    expect(refundFeeIsLost('paymob')).toBe(false);
    expect(refundFeeIsLost('fawry')).toBe(false);
  });
});

describe('the statement follows each gateway', () => {
  it('kashier: a refunded row nets to zero', () => {
    const t = summarize([classify(ledger({ status: 'refunded' }), 'kashier')], 0);
    expect(fromCents(t.grossC)).toBe(350);
    expect(fromCents(t.feesC)).toBe(0);
    expect(fromCents(t.refundFeesC)).toBe(0);
    expect(fromCents(t.netReceivedC)).toBe(0);
    expect(fromCents(t.netProfitC)).toBe(0);
    expect(t.checkOk).toBe(true);
  });

  it('paymob: the same row keeps its fee as a cost', () => {
    const t = summarize([classify(ledger({ status: 'refunded' }), 'paymob')], 0);
    expect(fromCents(t.feesC)).toBe(12.63);
    expect(fromCents(t.refundFeesC)).toBe(12.63);
    expect(fromCents(t.netReceivedC)).toBe(-12.63);
    expect(fromCents(t.netProfitC)).toBe(-12.63);
    expect(t.checkOk).toBe(true);
  });

  it('an unknown gateway is treated like paymob', () => {
    const t = summarize([classify(ledger({ status: 'refunded' }), null)], 0);
    expect(fromCents(t.refundFeesC)).toBe(12.63);
    expect(fromCents(t.netProfitC)).toBe(-12.63);
  });

  it('two gateways in one period are judged separately', () => {
    const rows = [
      classify(ledger({ id: 'k', order_id: 'ok', status: 'refunded' }), 'kashier'),
      classify(ledger({ id: 'p', order_id: 'op', status: 'refunded' }), 'paymob'),
    ];
    const t = summarize(rows, 0);
    expect(fromCents(t.grossC)).toBe(700);
    expect(fromCents(t.refundFeesC)).toBe(12.63); // only paymob's fee is a loss
    expect(fromCents(t.netProfitC)).toBe(-12.63);
    expect(t.checkOk).toBe(true);
  });

  it('the trend bucket carries the same per-gateway answer', () => {
    const pts = trendPoints([classify(ledger({ status: 'refunded' }), 'kashier')], [], day, expenseDay);
    expect(fromCents(pts[0].refundFeesC)).toBe(0);
    const pts2 = trendPoints([classify(ledger({ status: 'refunded' }), 'paymob')], [], day, expenseDay);
    expect(fromCents(pts2[0].refundFeesC)).toBe(12.63);
  });
});

describe('the refund split follows the gateway', () => {
  const split = { gross: 400, amount: 400, teacherShare: 304.4, gatewayFee: 14, teacherSharePct: 100 };

  it('kashier: the teacher gives back only their share', () => {
    const s = splitRefund({ ...split, provider: 'kashier' });
    expect(s.teacherFee).toBe(0);
    expect(s.teacherPart).toBe(304.4);
    expect(s.platformPart).toBe(95.6);
  });

  it('paymob: the teacher bears their share of the fee', () => {
    const s = splitRefund({ ...split, provider: 'paymob' });
    expect(s.teacherFee).toBe(14);
    expect(s.teacherPart).toBe(318.4);
    expect(s.platformPart).toBe(81.6);
  });

  it('an unknown gateway keeps the fee with the teacher', () => {
    const s = splitRefund({ ...split, provider: null });
    expect(s.teacherFee).toBe(14);
  });
});

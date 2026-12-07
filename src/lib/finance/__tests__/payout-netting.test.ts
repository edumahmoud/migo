import { describe, expect, it } from 'bun:test';
import { netShareAfterRefunds, refundedShare } from '../payout-netting';
import { buildStatement } from '../teacher-statement';

// One sale: gross 1000, teacher share 700. A partial refund of 400 takes back 280.
const sale = { id: 'l1', created_at: '2026-12-05T10:00:00Z', teacher_share: 700, gross_amount: 1000, status: 'paid' };
const partial = { id: 'r1', created_at: '2026-12-06T10:00:00Z', completed_at: '2026-12-06T10:05:00Z', amount: 400, teacher_part: 280, status: 'completed' };

describe('payout netting', () => {
  it('takes back the share pro rata to the refunded amount', () => {
    expect(refundedShare(700, 1000, 400)).toBe(280);
    expect(netShareAfterRefunds(700, 1000, [400])).toBe(420);
  });
  it('a full refund leaves nothing payable', () => {
    expect(netShareAfterRefunds(700, 1000, [1000])).toBe(0);
  });
  it('several partial refunds add up and never go below zero', () => {
    expect(netShareAfterRefunds(700, 1000, [400, 600])).toBe(0);
    expect(netShareAfterRefunds(700, 1000, [200, 200])).toBe(420);
  });
  it('a missing or zero gross cannot invent a share', () => {
    expect(refundedShare(700, 0, 400)).toBe(0);
    expect(netShareAfterRefunds(700, 0, [400])).toBe(700);
  });
});

describe('statement and payout agree on a partial refund', () => {
  const base = { month: '2026-12', sales: [sale], refunds: [partial], payouts: [] as never[] };

  it('before the refund window: balance 420, held 420, payable 0', () => {
    const st = buildStatement({ ...base, eligible: 0, heldInWindow: 420, openDebits: 0 });
    expect(st.totals.closing).toBe(420);
    expect(st.totals.heldInWindow).toBe(420);
    expect(st.totals.payable).toBe(0);
    expect(st.check.ok).toBe(true);
  });

  it('after the refund window: balance 420, eligible 420, payable 420', () => {
    const st = buildStatement({ ...base, eligible: 420, heldInWindow: 0, openDebits: 0 });
    expect(st.totals.closing).toBe(420);
    expect(st.totals.eligible).toBe(420);
    expect(st.totals.payable).toBe(420);
    expect(st.check.ok).toBe(true);
  });

  it('a full refund nets to zero and still reconciles', () => {
    const st = buildStatement({
      month: '2026-12',
      sales: [{ ...sale, status: 'refunded' }],
      refunds: [{ ...partial, amount: 1000, teacher_part: 700 }],
      payouts: [],
      eligible: 0, heldInWindow: 0, openDebits: 0,
    });
    expect(st.totals.closing).toBe(0);
    expect(st.totals.payable).toBe(0);
    expect(st.check.ok).toBe(true);
  });

  it('a refund-fee debit comes off the payable, not off the netting twice', () => {
    // Teacher bears the fee: refund takes back 280 share + 8 fee = 288.
    const st = buildStatement({
      month: '2026-12',
      sales: [sale],
      refunds: [{ ...partial, teacher_part: 288 }],
      payouts: [],
      eligible: 420, heldInWindow: 0, openDebits: 8,
    });
    expect(st.totals.closing).toBe(412);
    expect(st.totals.payable).toBe(412);
    expect(st.check.ok).toBe(true);
  });
});

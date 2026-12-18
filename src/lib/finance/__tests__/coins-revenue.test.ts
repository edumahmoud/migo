import { describe, expect, test } from 'bun:test';
import { summarizeCoinRevenue, type CoinOrderRowLike } from '@/lib/finance/coins-revenue';

/**
 * Coin revenue on the finance page.
 *
 * The one rule this pins down: a fee the gateway has not reported is unknown, not zero. A zero
 * reads as fact, and a net that assumes zero fees is the overstated profit this whole piece of
 * work exists to remove. So a delivered top-up with no fee counts in `missingFees` and turns
 * `feesUnread` on, which is what makes the page mark the coin net and the total profit with ≈.
 */

const order = (over: Partial<CoinOrderRowLike> = {}): CoinOrderRowLike => ({
  price_egp: 100,
  gateway_fee: null,
  gateway_fee_vat: null,
  gateway_fee_source: null,
  status: 'credited',
  provider_txn_id: null,
  paid_at: null,
  created_at: '2026-12-15T19:15:00Z',
  ...over,
});

describe('summarizeCoinRevenue', () => {
  test('a delivered top-up with a real fee is netted by exactly what the gateway reported', () => {
    const result = summarizeCoinRevenue([
      order({ gateway_fee: 5, gateway_fee_vat: 0.7, gateway_fee_source: 'kashier_trx', provider_txn_id: 'TX-1' }),
    ]);
    expect(result.count).toBe(1);
    expect(result.grossC).toBe(10000);
    expect(result.feeC).toBe(570);
    expect(result.netC).toBe(9430);
    expect(result.missingFees).toBe(0);
    expect(result.feesUnread).toBe(false);
  });

  test('a delivered top-up whose fee is unread makes the net a ceiling, not a figure', () => {
    const result = summarizeCoinRevenue([order({ provider_txn_id: 'TX-5565791887' })]);
    expect(result.count).toBe(1);
    expect(result.grossC).toBe(10000);
    expect(result.feeC).toBe(0);
    expect(result.missingFees).toBe(1);
    expect(result.feesUnread).toBe(true);
  });

  test('read and unread fees in one period: the fee is the sum of the real ones only', () => {
    const result = summarizeCoinRevenue([
      order({ gateway_fee: 5, gateway_fee_vat: 0.7, gateway_fee_source: 'kashier_trx', provider_txn_id: 'TX-1' }),
      order({ provider_txn_id: 'TX-2' }),
    ]);
    expect(result.count).toBe(2);
    expect(result.grossC).toBe(20000);
    expect(result.feeC).toBe(570);
    expect(result.missingFees).toBe(1);
    expect(result.feesUnread).toBe(true);
  });

  test('only delivered top-ups are revenue', () => {
    const result = summarizeCoinRevenue([
      order({ status: 'pending', provider_order_ref: 'x' } as Partial<CoinOrderRowLike>),
      order({ status: 'failed' }),
      order({ status: 'cancelled' }),
      order({ status: 'credited', gateway_fee: 5, gateway_fee_vat: 0.7, gateway_fee_source: 'kashier_trx' }),
    ]);
    expect(result.count).toBe(1);
    expect(result.grossC).toBe(10000);
  });

  test('a cancelled top-up that carries a payment is counted as stranded', () => {
    const result = summarizeCoinRevenue([
      order({ status: 'cancelled', provider_txn_id: 'TX-5565791887', paid_at: '2026-12-15T19:15:00Z' }),
      order({ status: 'cancelled' }),
    ]);
    expect(result.count).toBe(0);
    expect(result.stranded).toBe(1);
  });

  test('an empty period is empty, not a division by zero', () => {
    const result = summarizeCoinRevenue([]);
    expect(result).toEqual({
      grossC: 0, feeC: 0, netC: 0, count: 0, missingFees: 0, stranded: 0, feesUnread: false,
    });
  });
});

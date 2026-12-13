import { describe, expect, test } from 'bun:test';
import { gatewayFeePostingPayload } from '../gateway-fee-drain';

/**
 * The payload the drain hands apply_actual_gateway_fee. It carries the fee, the
 * VAT split and the provider, so the function can write the evidence row in the
 * same transaction as the ledger figure and the admin screen never labels a
 * verified number as an estimate.
 */
const base = {
  orderId: 'o1',
  paidMinor: 95000,
  totalPaidMinor: 95000,
  linkCount: 1,
  feeMinor: 570,
  vatMinor: 70,
  provider: 'kashier',
  source: 'kashier_trx',
  transactionRef: 'TX-5565791862',
};

describe('what the drain asks the ledger function to post', () => {
  test('a single order carries the total fee, its VAT and the provider', () => {
    expect(gatewayFeePostingPayload(base)).toEqual({
      p_order_id: 'o1',
      p_fee: 5.7,
      p_source: 'kashier_trx',
      p_transaction_ref: 'TX-5565791862',
      p_provider: 'kashier',
      p_fee_vat: 0.7,
    });
  });

  test('a two-order transaction splits fee and VAT by paid amount, and the parts add up', () => {
    const first = gatewayFeePostingPayload({ ...base, orderId: 'o1', paidMinor: 6000, totalPaidMinor: 10000, linkCount: 2 });
    const second = gatewayFeePostingPayload({ ...base, orderId: 'o2', paidMinor: 4000, totalPaidMinor: 10000, linkCount: 2 });
    expect(Math.round(((first.p_fee as number) + (second.p_fee as number)) * 100)).toBe(570);
    expect(Math.round(((first.p_fee_vat as number) + (second.p_fee_vat as number)) * 100)).toBe(70);
    expect(first.p_fee).toBe(3.42);
    expect(second.p_fee).toBe(2.28);
  });

  test('no reported VAT sends no VAT split rather than a zero', () => {
    const payload = gatewayFeePostingPayload({ ...base, vatMinor: null });
    expect('p_fee_vat' in payload).toBe(false);
    expect(payload.p_fee).toBe(5.7);
  });

  test('the provider travels with the call, so a Paymob row is not labelled Kashier', () => {
    expect(gatewayFeePostingPayload({ ...base, provider: 'paymob', source: 'paymob_inquiry' }).p_provider).toBe('paymob');
  });
});

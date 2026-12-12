import { describe, expect, test } from 'bun:test';
import { activationFeeParams, orderMinorUnits } from '@/lib/finance/activation-fee';
import type { ActualFee } from '@/lib/finance/gateway-fee-actuals';

const KASHIER_RAW = {
  status: 'SUCCESS',
  body: { order: { amount: '100.00', currency: 'EGP', feeTrxAmount: '5.00', feeVatAmount: '0.70' } },
};

const reported = (raw: unknown) => async (): Promise<ActualFee> => ({
  fee: 5,
  vat: 0.7,
  currency: 'EGP',
  source: 'kashier_trx',
  raw,
});

describe('what the paid paths hand the activation', () => {
  test('Kashier with a reported fee posts it, in major units', async () => {
    const params = await activationFeeParams({
      provider: 'kashier',
      transactionId: 'TX-5565791846',
      currency: 'EGP',
      orderId: 'o1',
      siblings: [{ id: 'o1', paidMinor: 10000 }],
      fetchFee: reported(KASHIER_RAW),
    });
    expect(params).toEqual({ p_actual_gateway_fee: 5.7, p_actual_fee_source: 'kashier_trx' });
  });

  test('Paymob is not wired and posts nothing', async () => {
    const params = await activationFeeParams({
      provider: 'paymob',
      transactionId: '593809492',
      currency: 'EGP',
      orderId: 'o1',
      siblings: [{ id: 'o1', paidMinor: 10000 }],
      fetchFee: reported(KASHIER_RAW),
    });
    expect(params).toEqual({ p_actual_gateway_fee: null, p_actual_fee_source: null });
  });

  test('a provider outage leaves the activation on the configured fee', async () => {
    const params = await activationFeeParams({
      provider: 'kashier',
      transactionId: 'TX-1',
      currency: 'EGP',
      orderId: 'o1',
      siblings: [{ id: 'o1', paidMinor: 10000 }],
      fetchFee: async () => {
        throw new Error('kashier: transaction TX-1 not retrievable (503)');
      },
    });
    expect(params).toEqual({ p_actual_gateway_fee: null, p_actual_fee_source: null });
  });

  test('a fee larger than the charge posts nothing', async () => {
    const raw = { body: { order: { feeTrxAmount: '120.00', feeVatAmount: '0.70' } } };
    const params = await activationFeeParams({
      provider: 'kashier',
      transactionId: 'TX-1',
      currency: 'EGP',
      orderId: 'o1',
      siblings: [{ id: 'o1', paidMinor: 10000 }],
      fetchFee: reported(raw),
    });
    expect(params.p_actual_gateway_fee).toBeNull();
  });

  test('no transaction id means nothing to ask about', async () => {
    const params = await activationFeeParams({
      provider: 'kashier',
      transactionId: null,
      currency: 'EGP',
      orderId: 'o1',
      siblings: [{ id: 'o1', paidMinor: 10000 }],
      fetchFee: reported(KASHIER_RAW),
    });
    expect(params.p_actual_gateway_fee).toBeNull();
  });

  test('a two-order transaction splits the fee once, and the parts add up', async () => {
    const siblings = [
      { id: 'o1', paidMinor: 6000 },
      { id: 'o2', paidMinor: 4000 },
    ];
    const first = await activationFeeParams({
      provider: 'kashier', transactionId: 'TX-1', currency: 'EGP', orderId: 'o1', siblings, fetchFee: reported(KASHIER_RAW),
    });
    const second = await activationFeeParams({
      provider: 'kashier', transactionId: 'TX-1', currency: 'EGP', orderId: 'o2', siblings, fetchFee: reported(KASHIER_RAW),
    });
    expect(first.p_actual_gateway_fee).toBe(3.42);
    expect(second.p_actual_gateway_fee).toBe(2.28);
    expect(Math.round(((first.p_actual_gateway_fee ?? 0) + (second.p_actual_gateway_fee ?? 0)) * 100)).toBe(570);
  });

  test('an order that is not part of the transaction gets nothing', async () => {
    const params = await activationFeeParams({
      provider: 'kashier',
      transactionId: 'TX-1',
      currency: 'EGP',
      orderId: 'o9',
      siblings: [{ id: 'o1', paidMinor: 10000 }],
      fetchFee: reported(KASHIER_RAW),
    });
    expect(params.p_actual_gateway_fee).toBeNull();
  });
});

describe('order amounts as minor units', () => {
  test('clean piastre amounts convert', () => {
    expect(orderMinorUnits([{ id: 'a', amount: 100 }, { id: 'b', amount: 99.99 }])).toEqual([
      { id: 'a', paidMinor: 10000 },
      { id: 'b', paidMinor: 9999 },
    ]);
  });

  test('a fractional piastre is refused rather than rounded', () => {
    expect(orderMinorUnits([{ id: 'a', amount: 10.005 }])).toBeNull();
    expect(orderMinorUnits([{ id: 'a', amount: 0 }])).toBeNull();
    expect(orderMinorUnits([])).toBeNull();
  });
});

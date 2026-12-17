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

  test('Paymob posts the commission it reports, plus the 14% VAT it did not send, labelled derived', async () => {
    const params = await activationFeeParams({
      provider: 'paymob',
      transactionId: '593809492',
      currency: 'EGP',
      orderId: 'o1',
      siblings: [{ id: 'o1', paidMinor: 10000 }],
      fetchFee: async () => ({ fee: 5.7, vat: null, currency: 'EGP', source: 'paymob_inquiry', raw: {} }),
    });
    // 5.70 fee + 0.80 derived VAT (14%, rounded to the piastre)
    expect(params).toEqual({ p_actual_gateway_fee: 6.5, p_actual_fee_source: 'paymob_inquiry_derived' });
  });

  test('a Paymob zero is not posted: the job waits for the queue instead', async () => {
    const params = await activationFeeParams({
      provider: 'paymob',
      transactionId: '593809492',
      currency: 'EGP',
      orderId: 'o1',
      siblings: [{ id: 'o1', paidMinor: 10000 }],
      fetchFee: async () => ({ fee: 0, vat: null, currency: 'EGP', source: 'paymob_inquiry', raw: {} }),
    });
    expect(params).toEqual({ p_actual_gateway_fee: null, p_actual_fee_source: null, p_fee_reason: 'fee_components_missing' });
  });

  test('a provider outage leaves the activation on the configured fee, and says why', async () => {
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
    expect(params).toEqual({ p_actual_gateway_fee: null, p_actual_fee_source: null, p_fee_reason: 'provider_unavailable' });
  });

  test('a 401 from the gateway is provider_unavailable, and the status travels with it', async () => {
    const seen: Array<{ kind: string; detail: string }> = [];
    const params = await activationFeeParams({
      provider: 'kashier',
      transactionId: 'TX-5565791862',
      currency: 'EGP',
      orderId: 'o1',
      siblings: [{ id: 'o1', paidMinor: 95000 }],
      fetchFee: async () => {
        throw Object.assign(new Error('kashier: transaction TX-5565791862 not retrievable (401)'), {
          detail: {
            status: 401,
            body: '{"error":"Authorization error","message":"Not authorized to perform this action"}',
            kind: 'provider_unavailable',
          },
        });
      },
      onFailure: (failure) => {
        seen.push({ kind: failure.kind, detail: failure.detail });
      },
    });
    expect(params).toEqual({ p_actual_gateway_fee: null, p_actual_fee_source: null, p_fee_reason: 'provider_unavailable' });
    expect(seen).toHaveLength(1);
    expect(seen[0].kind).toBe('provider_unavailable');
    expect(seen[0].detail).toContain('status 401');
    expect(seen[0].detail).toContain('Not authorized to perform this action');
  });

  test('an answer with no fee fields is fee_components_missing, not a guess', async () => {
    const params = await activationFeeParams({
      provider: 'kashier',
      transactionId: 'TX-2',
      currency: 'EGP',
      orderId: 'o1',
      siblings: [{ id: 'o1', paidMinor: 10000 }],
      fetchFee: async () => {
        throw Object.assign(new Error('kashier: transaction TX-2 has no order block'), {
          detail: { status: 200, body: '{"message":"ok"}', kind: 'fee_components_missing' },
        });
      },
    });
    expect(params.p_fee_reason).toBe('fee_components_missing');
  });

  test('a failing recorder never stops the activation, and the reason still travels', async () => {
    const params = await activationFeeParams({
      provider: 'kashier',
      transactionId: 'TX-3',
      currency: 'EGP',
      orderId: 'o1',
      siblings: [{ id: 'o1', paidMinor: 10000 }],
      fetchFee: async () => {
        throw new Error('network down');
      },
      onFailure: () => {
        throw new Error('the recorder itself is broken');
      },
    });
    expect(params.p_fee_reason).toBe('provider_unavailable');
  });

  test('a reported fee carries no reason, so the call keeps its old shape', async () => {
    const params = await activationFeeParams({
      provider: 'kashier',
      transactionId: 'TX-5565791846',
      currency: 'EGP',
      orderId: 'o1',
      siblings: [{ id: 'o1', paidMinor: 10000 }],
      fetchFee: reported(KASHIER_RAW),
    });
    expect(params).toEqual({ p_actual_gateway_fee: 5.7, p_actual_fee_source: 'kashier_trx' });
    expect('p_fee_reason' in params).toBe(false);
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
    expect(params.p_fee_reason).toBe('fee_components_missing');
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

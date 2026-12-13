import { afterEach, describe, expect, test } from 'bun:test';
import { fetchKashierFee } from '../gateway-fee-actuals';

/**
 * The shape Kashier actually returns for GET /v2/aggregator/transactions/{id}.
 * The fee lives under body.order, which is what the docs show and what the
 * activation-side decision (kashierActivationFee) already understands. The fetch
 * used to read only `data` or the root, so a good 200 looked like a transaction
 * with no fee at all.
 */
const real = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = real;
});

const reply = (payload: unknown, status = 200) => {
  globalThis.fetch = (async () => new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  })) as unknown as typeof fetch;
};

describe('reading the Kashier transaction detail', () => {
  test('a body envelope carries the fee and its VAT', async () => {
    reply({
      message: 'The payment transaction has been retreived successfully',
      body: {
        transactionId: 'TX-5565791862',
        status: 'SUCCESS',
        order: { orderReference: 'TEST-ORD-193586070', feeTrxAmount: '13.06', feeVatAmount: '1.83' },
      },
    });
    const fee = await fetchKashierFee('TX-5565791862', { secretKey: 'ksk_test_x', apiBase: 'https://test-api.kashier.io' });
    expect(fee.fee).toBe(13.06);
    expect(fee.vat).toBe(1.83);
    expect(fee.source).toBe('kashier_trx');
  });

  test('a data envelope still reads, so an older shape does not regress', async () => {
    reply({ data: { order: { feeTrxAmount: '5.00', feeVatAmount: '0.70' } } });
    const fee = await fetchKashierFee('TX-1', { secretKey: 'k', apiBase: 'https://test-api.kashier.io' });
    expect(fee.fee).toBe(5);
    expect(fee.vat).toBe(0.7);
  });

  test('a 200 with no order block is fee_components_missing, not a zero fee', async () => {
    reply({ message: 'ok', body: { transactionId: 'TX-2', status: 'SUCCESS' } });
    await expect(fetchKashierFee('TX-2', { secretKey: 'k', apiBase: 'https://test-api.kashier.io' }))
      .rejects.toMatchObject({ detail: { kind: 'fee_components_missing', status: 200 } });
  });

  test('a 401 stays provider_unavailable with the status and the provider body', async () => {
    reply({ error: 'Authorization error', message: 'Not authorized to perform this action' }, 401);
    await expect(fetchKashierFee('TX-3', { secretKey: 'k', apiBase: 'https://test-api.kashier.io' }))
      .rejects.toMatchObject({ detail: { kind: 'provider_unavailable', status: 401 } });
  });
});

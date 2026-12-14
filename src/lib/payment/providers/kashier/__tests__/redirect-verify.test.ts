// =====================================================
// Kashier Adapter — the redirect back from the hosted page
// =====================================================
// Kashier returns the student to our /payment/return URL with the params it
// appended (paymentStatus, merchantOrderId, transactionId, amount, currency,
// mode) plus a `signature` computed with the Payment API Key. Our own labels
// (payment_callback, c, a) ride along on that URL and are never trusted.
// These tests use a made-up key; no real credentials are involved.

import { describe, test, expect } from 'bun:test';
import { KashierAdapter } from '../adapter';
import { buildKashierRedirectPayload } from '../hmac';
import { createHmac } from 'crypto';

const API_KEY = 'payment_api_key_test_only';
const CREDS = { secretKey: 'sk_test', apiKey: API_KEY, merchantId: 'MID-1' };
const ORDER_REF = 'f795b1b2-5e03-464e-9e85-31fc594f111f';

/** The shape of a real return: the gateway's params plus our own labels. */
function redirectParams(overrides: Record<string, string> = {}): Record<string, string> {
  return {
    payment_callback: 'success',
    c: 'مقرر دفع ٢',
    a: '500 EGP',
    paymentStatus: 'SUCCESS',
    cardDataToken: '94734991-1539-45f2-b004-530c36dc1bba',
    maskedCard: '450875******1019',
    merchantOrderId: ORDER_REF,
    orderId: 'f5269304-58e3-4041-be27-d8cef15fa12e',
    cardBrand: 'Visa',
    orderReference: 'TEST-ORD-193584455',
    transactionId: 'TX-5565791826',
    amount: '500',
    currency: 'EGP',
    mode: 'test',
    ...overrides,
  };
}

/**
 * Sign the params the way Kashier documents it: the fixed, ordered ten-field
 * payload from developers.kashier.io/docs/direct-api/hashing, HMAC-SHA256 with
 * the Payment API Key.
 */
function sign(params: Record<string, string>, key: string = API_KEY): string {
  return createHmac('sha256', key).update(buildKashierRedirectPayload(params)).digest('hex');
}

describe('Kashier redirect — the order reference', () => {
  test('the order the student paid is the merchantOrderId on the return', () => {
    const adapter = new KashierAdapter();
    expect(adapter.extractRedirectOrderRef(redirectParams())).toBe(ORDER_REF);
  });

  test('a return without merchantOrderId has no order to bind to', () => {
    const adapter = new KashierAdapter();
    expect(adapter.extractRedirectOrderRef(redirectParams({ merchantOrderId: '' }))).toBeNull();
  });
});

describe('Kashier redirect — signature', () => {
  test('a signed successful return verifies with the paid order and amount', async () => {
    const adapter = new KashierAdapter();
    const params = redirectParams();
    params.signature = sign(params);
    const result = await adapter.verifyRedirect(params, CREDS);
    expect(result.valid).toBe(true);
    expect(result.successful).toBe(true);
    expect(result.providerOrderRef).toBe(ORDER_REF);
    expect(result.transactionRef).toBe('TX-5565791826');
    expect(result.amountCents).toBe(50_000);
    expect(result.currency).toBe('EGP');
  });

  test('a signature over a sorted key set is refused — the gateway signs a fixed order', async () => {
    const adapter = new KashierAdapter();
    const params = redirectParams();
    const gatewayOnly = Object.fromEntries(
      Object.entries(params).filter(([k]) => !['payment_callback', 'c', 'a'].includes(k)),
    );
    // The construction this verifier used to accept: every key, alphabetical.
    const sorted = Object.keys(gatewayOnly).sort().map((k) => `${k}=${gatewayOnly[k]}`).join('&');
    params.signature = createHmac('sha256', API_KEY).update(sorted).digest('hex');
    const result = await adapter.verifyRedirect(params, CREDS);
    expect(result.valid).toBe(false);
  });

  test('a field missing from the redirect is signed as the literal null', async () => {
    const adapter = new KashierAdapter();
    const params = redirectParams();
    delete (params as Record<string, string>).cardBrand;
    params.signature = createHmac('sha256', API_KEY)
      .update(buildKashierRedirectPayload(params))
      .digest('hex');
    expect(buildKashierRedirectPayload(params)).toContain('cardBrand=null');
    const result = await adapter.verifyRedirect(params, CREDS);
    expect(result.valid).toBe(true);
  });

  test('an unsigned return proves nothing', async () => {
    const adapter = new KashierAdapter();
    const result = await adapter.verifyRedirect(redirectParams(), CREDS);
    expect(result.valid).toBe(false);
    expect(result.successful).toBe(false);
  });

  test('a tampered amount after signing is refused', async () => {
    const adapter = new KashierAdapter();
    const params = redirectParams();
    params.signature = sign(params);
    params.amount = '5';
    const result = await adapter.verifyRedirect(params, CREDS);
    expect(result.valid).toBe(false);
  });

  test('a tampered status after signing is refused', async () => {
    const adapter = new KashierAdapter();
    const params = redirectParams({ paymentStatus: 'FAILURE' });
    params.signature = sign(params);
    params.paymentStatus = 'SUCCESS';
    const result = await adapter.verifyRedirect(params, CREDS);
    expect(result.valid).toBe(false);
  });

  test('a signature made with another key is refused', async () => {
    const adapter = new KashierAdapter();
    const params = redirectParams();
    params.signature = sign(params, 'some_other_key');
    const result = await adapter.verifyRedirect(params, CREDS);
    expect(result.valid).toBe(false);
  });

  test('a signed failed payment is valid but never successful', async () => {
    const adapter = new KashierAdapter();
    const params = redirectParams({ paymentStatus: 'FAILURE' });
    params.signature = sign(params);
    const result = await adapter.verifyRedirect(params, CREDS);
    expect(result.valid).toBe(true);
    expect(result.successful).toBe(false);
  });

  test('our own payment_callback marker cannot make a return successful', async () => {
    const adapter = new KashierAdapter();
    // Our marker says success; the gateway's own status says FAILURE and the
    // signature covers what the gateway signed.
    const params = redirectParams({ paymentStatus: 'FAILURE', payment_callback: 'success' });
    params.signature = sign(params);
    const result = await adapter.verifyRedirect(params, CREDS);
    expect(result.valid).toBe(true);
    expect(result.successful).toBe(false);
  });
});

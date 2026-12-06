// =====================================================
// XPay Adapter — signature + webhook mapping tests
// =====================================================
// Shapes come from docs.xpay.app. No real XPay credentials are used, and
// nothing here contacts XPay.

import { describe, test, expect } from 'bun:test';
import { createHmac } from 'crypto';
import { verifyXPaySignature } from '../hmac';
import { XPayAdapter } from '../adapter';

const SECRET = 'whsec_test_only';
// Real time: handleWebhook enforces a 5-minute replay window, so a frozen
// timestamp in the past would be rejected as stale.
const NOW = Math.floor(Date.now() / 1000);

function sign(rawBody: string, secret: string, t: number): string {
  const v1 = createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex');
  return `t=${t},v1=${v1}`;
}

describe('XPay webhook signature', () => {
  test('accepts a correctly signed body', () => {
    const body = '{"object":"event","type":"checkout.session.completed"}';
    expect(verifyXPaySignature(body, sign(body, SECRET, NOW), SECRET, NOW).valid).toBe(true);
  });

  test('rejects a tampered body', () => {
    const body = '{"object":"event","type":"checkout.session.completed"}';
    const header = sign(body, SECRET, NOW);
    const check = verifyXPaySignature(body.replace('completed', 'expired'), header, SECRET, NOW);
    expect(check.valid).toBe(false);
    expect(check.reason).toBe('mismatch');
  });

  test('rejects a wrong secret', () => {
    const body = '{"a":1}';
    expect(verifyXPaySignature(body, sign(body, 'other', NOW), SECRET, NOW).valid).toBe(false);
  });

  test('rejects a stale timestamp outside the 5 minute window', () => {
    const body = '{"a":1}';
    const check = verifyXPaySignature(body, sign(body, SECRET, NOW - 301), SECRET, NOW);
    expect(check.valid).toBe(false);
    expect(check.reason).toBe('stale');
  });

  test('rejects a missing or malformed header', () => {
    expect(verifyXPaySignature('{}', undefined, SECRET, NOW).reason).toBe('missing_header');
    expect(verifyXPaySignature('{}', 'v1=abc', SECRET, NOW).reason).toBe('malformed');
  });
});

describe('XPay adapter webhook mapping', () => {
  const adapter = new XPayAdapter();
  const creds = { secretKey: 'sk_test_x', webhookSecret: SECRET };

  function body(overrides: Record<string, unknown> = {}): string {
    return JSON.stringify({
      object: 'event',
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_test_123',
          object: 'checkout.session',
          status: 'complete',
          paymentStatus: 'paid',
          amount: 25000,
          currency: 'EGP',
          paymentIntentId: 'pi_test_9',
          metadata: { order_id: 'order-uuid-1' },
          ...overrides,
        },
      },
    });
  }

  test('maps a paid session to our order and reference', async () => {
    const raw = body();
    const result = await adapter.handleWebhook(
      { rawBody: raw, headers: { 'xpay-signature': sign(raw, SECRET, NOW) } },
      creds,
    );
    expect(result.success).toBe(true);
    expect(result.status).toBe('paid');
    expect(result.orderId).toBe('order-uuid-1');
    expect(result.amount).toBe(250);
    expect(result.currency).toBe('EGP');
    // The paymentIntent id is what a refund needs.
    expect(result.paymentReference).toBe('pi_test_9');
    expect(result.providerTransactionId).toBe('pi_test_9');
  });

  test('an expired session becomes cancelled, never paid', async () => {
    const raw = JSON.stringify({
      object: 'event',
      type: 'checkout.session.expired',
      data: { object: { id: 'cs_test_123', status: 'expired', paymentStatus: 'unpaid', amount: 25000, currency: 'EGP', metadata: { order_id: 'order-uuid-1' } } },
    });
    const result = await adapter.handleWebhook(
      { rawBody: raw, headers: { 'xpay-signature': sign(raw, SECRET, NOW) } },
      creds,
    );
    expect(result.status).toBe('cancelled');
  });

  test('an unpaid (async) session stays pending', async () => {
    const raw = body({ paymentStatus: 'unpaid', status: 'open' });
    const result = await adapter.handleWebhook(
      { rawBody: raw, headers: { 'xpay-signature': sign(raw, SECRET, NOW) } },
      creds,
    );
    expect(result.status).toBe('pending');
    expect(result.metadata?.asyncPayment).toBe(true);
  });

  test('a bad signature never reaches the order', async () => {
    const raw = body();
    const result = await adapter.handleWebhook(
      { rawBody: raw, headers: { 'xpay-signature': sign(raw, 'wrong', NOW) } },
      creds,
    );
    expect(result.success).toBe(false);
    expect(result.status).toBe('pending');
    expect(result.orderId).toBeUndefined();
  });

  test('missing webhook secret refuses the event', async () => {
    const raw = body();
    const result = await adapter.handleWebhook(
      { rawBody: raw, headers: { 'xpay-signature': sign(raw, SECRET, NOW) } },
      { secretKey: 'sk_test_x' } as never,
    );
    expect(result.success).toBe(false);
  });

  test('refunds are declared unsupported until verified live', () => {
    expect(adapter.capabilities.supportsRefund).toBe(false);
    expect(adapter.capabilities.supportsRedirectCheckout).toBe(true);
  });
});

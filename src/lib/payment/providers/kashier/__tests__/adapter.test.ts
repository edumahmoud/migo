// =====================================================
// Kashier Adapter — signature + webhook mapping tests
// =====================================================
// Signature rule comes from developers.kashier.io/docs/webhooks: sort
// data.signatureKeys, build "k=urlencoded(v)&…", HMAC-SHA256 with the
// Payment API Key, compare with x-kashier-signature. No real keys are used.

import { describe, test, expect } from 'bun:test';
import { createHmac } from 'crypto';
import { buildKashierSignaturePayload, computeKashierSignature, verifyKashierSignature } from '../hmac';
import { KashierAdapter, resolveServerWebhook } from '../adapter';

const API_KEY = 'payment_api_key_test_only';

const DATA = {
  amount: 250,
  channel: 'online | e-commerce',
  currency: 'EGP',
  kashierOrderId: '9ad06b17-755b-4e21-9774-aff3e2726ac9',
  merchantOrderId: 'order-uuid-1',
  method: 'card',
  orderReference: 'TEST-ORD-38855',
  status: 'SUCCESS',
  transactionId: 'TX-249893963',
  transactionResponseCode: '00',
  signatureKeys: [
    'amount',
    'channel',
    'currency',
    'kashierOrderId',
    'merchantOrderId',
    'method',
    'orderReference',
    'status',
    'transactionId',
    'transactionResponseCode',
  ],
};

describe('Kashier signature payload', () => {
  test('sorts keys and URL-encodes values only', () => {
    const payload = buildKashierSignaturePayload(DATA, DATA.signatureKeys);
    expect(payload).toBe(
      'amount=250&channel=online%20%7C%20e-commerce&currency=EGP&kashierOrderId=9ad06b17-755b-4e21-9774-aff3e2726ac9&merchantOrderId=order-uuid-1&method=card&orderReference=TEST-ORD-38855&status=SUCCESS&transactionId=TX-249893963&transactionResponseCode=00',
    );
  });

  test('skips keys the payload does not carry', () => {
    const payload = buildKashierSignaturePayload({ a: 1 }, ['a', 'missing']);
    expect(payload).toBe('a=1');
  });
});

describe('Kashier signature verification', () => {
  function sign(data: typeof DATA): string {
    return createHmac('sha256', API_KEY).update(buildKashierSignaturePayload(data, data.signatureKeys)).digest('hex');
  }

  test('accepts the computed signature', () => {
    expect(verifyKashierSignature(DATA, DATA.signatureKeys, API_KEY, sign(DATA))).toBe(true);
  });

  test('rejects a tampered amount', () => {
    const tampered = { ...DATA, amount: 1 };
    expect(verifyKashierSignature(tampered, tampered.signatureKeys, API_KEY, sign(DATA))).toBe(false);
  });

  test('rejects a missing header or empty key list', () => {
    expect(verifyKashierSignature(DATA, DATA.signatureKeys, API_KEY, undefined)).toBe(false);
    expect(verifyKashierSignature(DATA, [], API_KEY, sign(DATA))).toBe(false);
  });

  test('computeKashierSignature matches the manual HMAC', () => {
    expect(computeKashierSignature(DATA, DATA.signatureKeys, API_KEY)).toBe(sign(DATA));
  });
});

describe('Kashier adapter webhook mapping', () => {
  const adapter = new KashierAdapter();
  const creds = { secretKey: 'secret_test', apiKey: API_KEY, merchantId: 'MID-TEST' };

  function sign(data: typeof DATA): string {
    return createHmac('sha256', API_KEY).update(buildKashierSignaturePayload(data, data.signatureKeys)).digest('hex');
  }

  test('maps a SUCCESS card payment to our order', async () => {
    const raw = JSON.stringify({ event: 'pay', data: DATA });
    const result = await adapter.handleWebhook(
      { rawBody: raw, headers: { 'x-kashier-signature': sign(DATA) } },
      creds,
    );
    expect(result.success).toBe(true);
    expect(result.status).toBe('paid');
    expect(result.orderId).toBe('order-uuid-1');
    // Major units: a 250.00 EGP payment arrives as 250, with no division.
    expect(result.amount).toBe(250);
    expect(result.providerTransactionId).toBe('TX-249893963');
  });

  test('event=pay with FAILURE is failed, not paid', async () => {
    const data = { ...DATA, status: 'FAILURE' };
    const raw = JSON.stringify({ event: 'pay', data });
    const result = await adapter.handleWebhook(
      { rawBody: raw, headers: { 'x-kashier-signature': sign(data) } },
      creds,
    );
    expect(result.status).toBe('failed');
  });

  test('PENDING stays pending', async () => {
    const data = { ...DATA, status: 'PENDING' };
    const raw = JSON.stringify({ event: 'pay', data });
    const result = await adapter.handleWebhook(
      { rawBody: raw, headers: { 'x-kashier-signature': sign(data) } },
      creds,
    );
    expect(result.status).toBe('pending');
  });

  test('a refund event with SUCCESS maps to refunded', async () => {
    const data = { ...DATA, status: 'SUCCESS' };
    const raw = JSON.stringify({ event: 'refund', data });
    const result = await adapter.handleWebhook(
      { rawBody: raw, headers: { 'x-kashier-signature': sign(data) } },
      creds,
    );
    expect(result.status).toBe('refunded');
  });

  test('a bad signature never reaches the order', async () => {
    const raw = JSON.stringify({ event: 'pay', data: DATA });
    const result = await adapter.handleWebhook(
      { rawBody: raw, headers: { 'x-kashier-signature': 'deadbeef' } },
      creds,
    );
    expect(result.success).toBe(false);
    expect(result.orderId).toBe('order-uuid-1');
    expect(result.status).toBe('pending');
  });

  test('missing api key refuses the event', async () => {
    const raw = JSON.stringify({ event: 'pay', data: DATA });
    const result = await adapter.handleWebhook(
      { rawBody: raw, headers: { 'x-kashier-signature': sign(DATA) } },
      { secretKey: 'secret_test', merchantId: 'MID-TEST' } as never,
    );
    expect(result.success).toBe(false);
  });

  test('methods come from the saved allowedMethods setting', () => {
    expect(adapter.listMethods({}, { allowedMethods: 'card' })).toEqual(['card']);
    expect(adapter.listMethods({}, {})).toEqual(['card', 'wallet']);
  });

  test('refunds are on, and the capability carries the implementation', () => {
    expect(adapter.capabilities.supportsRefund).toBe(true);
    expect(typeof adapter.refundPayment).toBe('function');
  });
});

describe('Kashier session amount', () => {
  test('sends the amount in major units, as a decimal string', async () => {
    // Kashier's own request example sends "100.00" for 100 EGP and its hosted
    // page renders whatever value it is given. Sending 35000 showed the student
    // 35,000.00, so the amount stays in major units end to end.
    const calls: Array<Record<string, unknown>> = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      calls.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      return new Response(JSON.stringify({ _id: 'sess-1', sessionUrl: 'https://pay.kashier.io/sess-1' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;
    try {
      await new KashierAdapter().createPayment(
        { orderId: 'order-1', amount: 350, currency: 'EGP' },
        { secretKey: 'sk', apiKey: 'ak', merchantId: 'MID-1' },
        { mode: 'test', merchantRedirect: 'https://app.example/?payment_callback=success' },
      );
    } finally {
      globalThis.fetch = original;
    }
    expect(calls[0]?.amount).toBe('350.00');
    // Round trip: what we send must read back as the order's own major-unit
    // amount. A value that does not is what produced a 35,000 EGP charge for a
    // 350 EGP course.
    expect(Number(calls[0]?.amount)).toBe(350);
    expect(Number(calls[0]?.amount)).not.toBe(35000);
  });

  test('keeps the cents of an amount that is not a round number', async () => {
    const calls: Array<Record<string, unknown>> = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      calls.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      return new Response(JSON.stringify({ _id: 'sess-2', sessionUrl: 'https://pay.kashier.io/sess-2' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;
    try {
      await new KashierAdapter().createPayment(
        { orderId: 'order-2', amount: 350.5, currency: 'EGP' },
        { secretKey: 'sk', apiKey: 'ak', merchantId: 'MID-1' },
        { mode: 'test', merchantRedirect: 'https://app.example/?payment_callback=success' },
      );
    } finally {
      globalThis.fetch = original;
    }
    expect(calls[0]?.amount).toBe('350.50');
    expect(Number(calls[0]?.amount)).toBe(350.5);
  });
});

describe('Kashier webhook amount', () => {
  const creds = { secretKey: 'sk', apiKey: API_KEY, merchantId: 'MID-1' };
  const adapter = new KashierAdapter();
  function sign(data: typeof DATA): string {
    return createHmac('sha256', API_KEY).update(buildKashierSignaturePayload(data, data.signatureKeys)).digest('hex');
  }

  test('reports the provider amount in major units, undivided', async () => {
    const data = { ...DATA, amount: 35000 };
    const result = await adapter.handleWebhook(
      { rawBody: JSON.stringify({ event: 'pay', data }), headers: { 'x-kashier-signature': sign(data) } },
      creds,
    );
    // 35,000 EGP charged stays 35,000 here, so the webhook route's own check
    // rejects it against a 350 EGP order instead of activating it.
    expect(result.amount).toBe(35000);
  });

  test('a 350.00 EGP payment reports 350', async () => {
    const data = { ...DATA, amount: 350 };
    const result = await adapter.handleWebhook(
      { rawBody: JSON.stringify({ event: 'pay', data }), headers: { 'x-kashier-signature': sign(data) } },
      creds,
    );
    expect(result.amount).toBe(350);
  });
});

// ── The webhook URL must travel with every session ──────────────────
// Kashier cannot be read back, so a session created without serverWebhook
// takes the money and never reports it. The URL is derived from the redirect
// origin when the gateway config leaves it empty.
describe('resolveServerWebhook', () => {
  const redirect = 'https://lms-attendo.vercel.app/?payment_callback=success';

  test('derives the webhook from the redirect origin when config is empty', () => {
    expect(resolveServerWebhook({ merchantRedirect: redirect }, redirect)).toBe(
      'https://lms-attendo.vercel.app/api/payment/webhook?provider=kashier',
    );
  });

  test('keeps a configured webhook URL', () => {
    const configured = 'https://example.com/api/payment/webhook?provider=kashier';
    expect(resolveServerWebhook({ merchantRedirect: redirect, serverWebhook: configured }, redirect)).toBe(configured);
  });

  test('pins the gateway id once, even when the configured URL already has one', () => {
    const configured = 'https://example.com/api/payment/webhook?provider=kashier&gateway_id=gw-1';
    expect(
      resolveServerWebhook({ merchantRedirect: redirect, serverWebhook: configured, gatewayId: 'gw-1' }, redirect),
    ).toBe(configured);
    expect(resolveServerWebhook({ merchantRedirect: redirect, gatewayId: 'gw-2' }, redirect)).toBe(
      'https://lms-attendo.vercel.app/api/payment/webhook?provider=kashier&gateway_id=gw-2',
    );
  });

  test('returns undefined when neither a config URL nor a usable redirect exists', () => {
    expect(resolveServerWebhook({ merchantRedirect: 'not-a-url' }, 'not-a-url')).toBeUndefined();
  });
});

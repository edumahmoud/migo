// =====================================================
// Paymob Adapter — Accept API Integration Tests
// =====================================================
// Updated for Phase 14: switched from Intention API (intake.paymob.com,
// NXDOMAIN) to Accept API (accept.paymob.com, working).
//
// Accept API flow (3 steps + redirect):
//   1. POST /api/auth/tokens           → auth token
//   2. POST /api/ecommerce/orders      → Paymob order ID
//   3. POST /api/acceptance/payment_keys → payment token
//   4. Redirect to /api/acceptance/iframes/{id}?payment_token={token}
//
// Tests: createPayment, handleWebhook, verifyPayment, testConnection
// Uses mock fetch responses — no real Paymob API calls.

import { describe, test, expect, mock, beforeEach } from 'bun:test';
import { createHmac } from 'crypto';
import { PaymobAdapter } from '../adapter';
import type { GatewayCredentials, GatewayConfiguration } from '../../types';

// ─── Test credentials + configuration (fake — not real Paymob keys) ───
const TEST_CREDENTIALS: GatewayCredentials = {
  secretKey: 'sk_test_fake_key_for_unit_tests_12345',
  hmacSecret: 'hmac_test_secret_for_unit_tests_67890',
  integrationIds: [123456],
};

const TEST_CONFIG: GatewayConfiguration = {
  notificationUrl: 'https://example.com/api/payment/webhook?provider=paymob&gateway_id=test-gw-id',
  redirectionUrl: 'https://example.com/?payment_callback=success',
  paymentMethods: ['card'],
  gatewayId: 'test-gw-id',
};

// ─── Mock fetch ───
const originalFetch = globalThis.fetch;

function mockFetch(responses: Record<string, { status: number; body: unknown }>) {
  const fetchMock = mock(async (url: string | URL, init?: RequestInit) => {
    const urlStr = typeof url === 'string' ? url : url.toString();
    const matchingKey = Object.keys(responses).find(k => urlStr.includes(k));

    if (matchingKey) {
      const { status, body } = responses[matchingKey];
      return new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    return new Response('Not Found', { status: 404 });
  });

  globalThis.fetch = fetchMock as any;
  return fetchMock;
}

// ─── Helper: mock all 3 Accept API endpoints ───
function mockAcceptApi(overrides?: {
  authToken?: string;
  orderId?: number;
  paymentToken?: string;
}) {
  return mockFetch({
    'auth/tokens': {
      status: 200,
      body: { token: overrides?.authToken ?? 'auth_token_test_123' },
    },
    'ecommerce/orders': {
      status: 201,
      body: {
        id: overrides?.orderId ?? 987654,
        merchant_order_id: 'order-uuid-123',
        amount_cents: 10000,
        currency: 'EGP',
      },
    },
    'payment_keys': {
      status: 201,
      body: { token: overrides?.paymentToken ?? 'payment_token_test_789' },
    },
  });
}

beforeEach(() => {
  globalThis.fetch = originalFetch;
});

// ─── Tests ───

describe('PaymobAdapter', () => {
  const adapter = new PaymobAdapter();

  test('provider is "paymob"', () => {
    expect(adapter.provider).toBe('paymob');
  });

  test('capabilities are correct', () => {
    expect(adapter.capabilities.supportsRefund).toBe(true);
    expect(adapter.capabilities.supportsVerify).toBe(true);
    expect(adapter.capabilities.supportsWebhook).toBe(true);
    expect(adapter.capabilities.supportsRedirectCheckout).toBe(true);
    expect(adapter.capabilities.supportsEmbeddedCheckout).toBe(false);
  });

  test('adapter does NOT have activate_subscription_after_payment method', () => {
    expect((adapter as any).activateSubscription).toBeUndefined();
    expect((adapter as any).activate_subscription_after_payment).toBeUndefined();
  });

  test('adapter does NOT have methods to modify subject_students or orders', () => {
    expect((adapter as any).updateOrderStatus).toBeUndefined();
    expect((adapter as any).markAsPaid).toBeUndefined();
    expect((adapter as any).createEnrollment).toBeUndefined();
  });
});

describe('PaymobAdapter.createPayment', () => {
  const adapter = new PaymobAdapter();

  test('returns checkout URL (iframe) + payment token on success', async () => {
    mockAcceptApi();

    const result = await adapter.createPayment(
      {
        orderId: 'order-uuid-123',
        amount: 100.00,
        currency: 'EGP',
        customerEmail: 'student@example.com',
        customerName: 'Test Student',
        description: 'Test Course',
      },
      TEST_CREDENTIALS,
      TEST_CONFIG,
    );

    expect(result.success).toBe(true);
    expect(result.provider).toBe('paymob');
    expect(result.checkoutUrl).toContain('accept.paymob.com/api/acceptance/iframes/123456');
    expect(result.checkoutUrl).toContain('payment_token=payment_token_test_789');
    expect(result.paymentReference).toBe('987654'); // Paymob order ID
    expect(result.clientSecret).toBe('payment_token_test_789');
  });

  test('amount is converted to cents (100 EGP → 10000)', async () => {
    const fetchMock = mockAcceptApi();

    await adapter.createPayment(
      { orderId: 'test', amount: 100, currency: 'EGP' },
      TEST_CREDENTIALS,
      TEST_CONFIG,
    );

    // Check the body sent to /api/ecommerce/orders — amount should be in cents
    // The 2nd call (index 1) is the createOrder call
    const orderCall = fetchMock.mock.calls[1];
    const body = JSON.parse(orderCall[1].body);
    expect(body.amount_cents).toBe(10000);
  });

  test('items array uses amount_cents (NOT amount) — Paymob Accept API requirement', async () => {
    const fetchMock = mockAcceptApi();

    await adapter.createPayment(
      { orderId: 'test', amount: 100, currency: 'EGP', description: 'Test Course' },
      TEST_CREDENTIALS,
      TEST_CONFIG,
    );

    const orderCall = fetchMock.mock.calls[1];
    const body = JSON.parse(orderCall[1].body);
    expect(body.items).toBeDefined();
    expect(Array.isArray(body.items)).toBe(true);
    expect(body.items[0].amount_cents).toBe(10000);
    // The legacy `amount` field should NOT be present in items
    expect(body.items[0].amount).toBeUndefined();
  });

  test('phone number is normalized to E.164 (+20 prefix) for Egyptian numbers', async () => {
    const fetchMock = mockAcceptApi();

    // Pass an Egyptian local-format phone
    await adapter.createPayment(
      {
        orderId: 'test',
        amount: 100,
        currency: 'EGP',
        customerPhone: '01012345678',
        customerEmail: 'test@example.com',
      },
      TEST_CREDENTIALS,
      TEST_CONFIG,
    );

    // The 3rd call (index 2) is the payment_keys call
    const paymentKeyCall = fetchMock.mock.calls[2];
    const body = JSON.parse(paymentKeyCall[1].body);
    expect(body.billing_data.phone_number).toBe('+201012345678');
  });

  test('phone with country code already present is kept', async () => {
    const fetchMock = mockAcceptApi();

    await adapter.createPayment(
      {
        orderId: 'test',
        amount: 100,
        currency: 'EGP',
        customerPhone: '+201012345678',
      },
      TEST_CREDENTIALS,
      TEST_CONFIG,
    );

    const paymentKeyCall = fetchMock.mock.calls[2];
    const body = JSON.parse(paymentKeyCall[1].body);
    expect(body.billing_data.phone_number).toBe('+201012345678');
  });

  test('missing phone falls back to valid Egyptian test number', async () => {
    const fetchMock = mockAcceptApi();

    await adapter.createPayment(
      { orderId: 'test', amount: 100, currency: 'EGP' },
      TEST_CREDENTIALS,
      TEST_CONFIG,
    );

    const paymentKeyCall = fetchMock.mock.calls[2];
    const body = JSON.parse(paymentKeyCall[1].body);
    expect(body.billing_data.phone_number).toBe('+201000000000');
  });

  test('iframeId is used in iframe URL when set (NOT integrationId)', async () => {
    mockAcceptApi();

    const result = await adapter.createPayment(
      { orderId: 'test', amount: 100, currency: 'EGP' },
      {
        ...TEST_CREDENTIALS,
        // Set iframeId to a DIFFERENT number from integrationIds[0] (123456)
        iframeId: 999888,
      },
      TEST_CONFIG,
    );

    // The iframe URL should use iframeId (999888), not integrationId (123456)
    expect(result.checkoutUrl).toContain('/iframes/999888');
    expect(result.checkoutUrl).not.toContain('/iframes/123456');
  });

  test('falls back to integrationId in iframe URL when iframeId is NOT set', async () => {
    mockAcceptApi();

    const result = await adapter.createPayment(
      { orderId: 'test', amount: 100, currency: 'EGP' },
      TEST_CREDENTIALS, // no iframeId set
      TEST_CONFIG,
    );

    // Should fall back to integrationIds[0] (123456)
    expect(result.checkoutUrl).toContain('/iframes/123456');
  });

  test('credentials do NOT appear in the result', async () => {
    mockAcceptApi();

    const result = await adapter.createPayment(
      { orderId: 'test', amount: 50, currency: 'EGP' },
      TEST_CREDENTIALS,
      TEST_CONFIG,
    );

    const resultStr = JSON.stringify(result);
    expect(resultStr).not.toContain(TEST_CREDENTIALS.secretKey);
    expect(resultStr).not.toContain(TEST_CREDENTIALS.hmacSecret);
    expect(resultStr).not.toContain('sk_test_fake');
    expect(resultStr).not.toContain('hmac_test_secret');
  });

  test('invalid amount (0) throws PaymentCreationFailedError', async () => {
    await expect(
      adapter.createPayment(
        { orderId: 'test', amount: 0, currency: 'EGP' },
        TEST_CREDENTIALS,
        TEST_CONFIG,
      ),
    ).rejects.toThrow('Amount must be > 0');
  });

  test('missing secretKey throws GatewayConfigurationInvalidError', async () => {
    await expect(
      adapter.createPayment(
        { orderId: 'test', amount: 100, currency: 'EGP' },
        { hmacSecret: 'test', integrationIds: [123] }, // missing secretKey
        TEST_CONFIG,
      ),
    ).rejects.toThrow('Missing or invalid API Key');
  });

  test('missing hmacSecret throws GatewayConfigurationInvalidError', async () => {
    await expect(
      adapter.createPayment(
        { orderId: 'test', amount: 100, currency: 'EGP' },
        { secretKey: 'test', integrationIds: [123] }, // missing hmacSecret
        TEST_CONFIG,
      ),
    ).rejects.toThrow('Missing or invalid hmacSecret');
  });

  test('missing integrationIds throws GatewayConfigurationInvalidError', async () => {
    await expect(
      adapter.createPayment(
        { orderId: 'test', amount: 100, currency: 'EGP' },
        { secretKey: 'valid_key_12345', hmacSecret: 'valid_hmac_12345' }, // missing integrationIds
        TEST_CONFIG,
      ),
    ).rejects.toThrow('Missing integrationIds');
  });

  test('missing notificationUrl throws GatewayConfigurationInvalidError', async () => {
    await expect(
      adapter.createPayment(
        { orderId: 'test', amount: 100, currency: 'EGP' },
        TEST_CREDENTIALS,
        { redirectionUrl: 'https://example.com' }, // missing notificationUrl
      ),
    ).rejects.toThrow('Missing notificationUrl');
  });
});

describe('PaymobAdapter.handleWebhook', () => {
  const adapter = new PaymobAdapter();

  // Helper: compute a valid HMAC for a callback obj
  function computeHmac(obj: Record<string, unknown>): string {
    const fields = [
      'amount_cents', 'created_at', 'currency', 'error_occured',
      'has_parent_transaction', 'id', 'integration_id',
      'is_3d_secure', 'is_auth', 'is_capture', 'is_refunded',
      'is_standalone_payment', 'is_voided',
      'order', 'owner', 'pending', 'source_data_pan', 'source_data_sub_type',
      'source_data_type', 'success',
    ].sort();

    const parts = fields.map(f => {
      if (f.startsWith('source_data_')) {
        const sub = f.replace('source_data_', '');
        const sd = obj['source_data'] as Record<string, unknown> | undefined;
        const v = sd?.[sub];
        return v !== undefined && v !== null ? String(v) : '';
      }
      if (f === 'order') {
        const o = obj['order'];
        if (o && typeof o === 'object') return String((o as Record<string, unknown>)?.id ?? '');
        return o !== undefined && o !== null ? String(o) : '';
      }
      const v = obj[f];
      return v !== undefined && v !== null ? String(v) : '';
    });

    return createHmac('sha512', TEST_CREDENTIALS.hmacSecret)
      .update(parts.join(''), 'utf8')
      .digest('hex');
  }

  test('refund transaction callback is never read as a payment (status=refunded + parent id)', async () => {
    const obj = {
      amount_cents: 10000, created_at: '2024-01-01T00:00:00Z', currency: 'EGP', error_occured: false,
      has_parent_transaction: true, id: 777, integration_id: 1, is_refunded: false, is_refund: true,
      is_standalone_payment: true, order: 'order_test', owner: 'test', pending: false,
      source_data: { pan: '****', sub_type: 'CARD', type: 'card' }, success: true,
      parent_transaction: 586565490, special_reference: 'order-uuid-123',
    };
    const hmac = computeHmac(obj);
    const result = await adapter.handleWebhook(
      { rawBody: JSON.stringify({ type: 'transaction', obj, hmac }), headers: {} }, TEST_CREDENTIALS, TEST_CONFIG,
    );
    expect(result.status).toBe('refunded');
    expect(result.providerTransactionId).toBe('777');
    expect(result.amount).toBe(100);
    expect((result.metadata as { isRefund?: boolean }).isRefund).toBe(true);
    expect((result.metadata as { parentTransactionId?: string }).parentTransactionId).toBe('586565490');
  });

  test('a tampered refund callback is rejected', async () => {
    const obj = {
      amount_cents: 10000, created_at: '2024-01-01T00:00:00Z', currency: 'EGP', error_occured: false,
      has_parent_transaction: true, id: 777, integration_id: 1, is_refunded: false, is_refund: true,
      is_standalone_payment: true, order: 'order_test', owner: 'test', pending: false,
      source_data: { pan: '****', sub_type: 'CARD', type: 'card' }, success: true, parent_transaction: 1,
    };
    const hmac = computeHmac(obj);
    const forged = { ...obj, amount_cents: 99999999 };
    await expect(
      adapter.handleWebhook({ rawBody: JSON.stringify({ type: 'transaction', obj: forged, hmac }), headers: {} }, TEST_CREDENTIALS, TEST_CONFIG),
    ).rejects.toThrow();
  });

  test('successful payment callback with special_reference → status=paid', async () => {
    const obj = {
      amount_cents: 10000,
      created_at: '2024-01-01T00:00:00Z',
      currency: 'EGP',
      error_occured: false,
      has_parent_transaction: false,
      id: 'txn_paymob_123',
      integration_id: 1,
      is_3D_secure_authentication: false,
      is_refunded: false,
      is_standalone_payment: true,
      order: 'order_test',
      owner: 'test',
      pending: false,
      source_data: { pan: '****', sub_type: 'CARD', type: 'card' },
      success: true,
      special_reference: 'order-uuid-123',
    };

    const hmac = computeHmac(obj);
    const rawBody = JSON.stringify({ type: 'transaction', obj, hmac });

    const result = await adapter.handleWebhook(
      { rawBody, headers: {} },
      TEST_CREDENTIALS,
      TEST_CONFIG,
    );

    expect(result.success).toBe(true);
    expect(result.status).toBe('paid');
    expect(result.orderId).toBe('order-uuid-123');
    expect(result.providerTransactionId).toBe('txn_paymob_123');
    expect(result.amount).toBe(100);
    expect(result.currency).toBe('EGP');
  });

  test('Accept API callback with order.merchant_order_id → extracts order ID', async () => {
    // The Accept API callback uses obj.order.merchant_order_id instead of
    // obj.special_reference. The adapter must extract it.
    const obj = {
      amount_cents: 10000,
      created_at: '2024-01-01T00:00:00Z',
      currency: 'EGP',
      error_occured: false,
      has_parent_transaction: false,
      id: 'txn_accept_123',
      integration_id: 123456,
      is_3D_secure_authentication: false,
      is_refunded: false,
      is_standalone_payment: true,
      order: { id: 987654, merchant_order_id: 'order-uuid-accept' },
      owner: 'test',
      pending: false,
      source_data: { pan: '****', sub_type: 'CARD', type: 'card' },
      success: true,
    };

    const hmac = computeHmac(obj);
    const rawBody = JSON.stringify({ type: 'transaction', obj, hmac });

    const result = await adapter.handleWebhook(
      { rawBody, headers: {} },
      TEST_CREDENTIALS,
      TEST_CONFIG,
    );

    expect(result.success).toBe(true);
    expect(result.status).toBe('paid');
    expect(result.orderId).toBe('order-uuid-accept'); // extracted from order.merchant_order_id
  });

  test('failed payment callback → status=failed', async () => {
    const obj = {
      success: false,
      pending: false,
      id: 'txn_fail',
      amount_cents: 10000,
      currency: 'EGP',
      special_reference: 'order-uuid-fail',
    };
    const hmac = computeHmac(obj);
    const rawBody = JSON.stringify({ obj, hmac });

    const result = await adapter.handleWebhook(
      { rawBody, headers: {} },
      TEST_CREDENTIALS,
      TEST_CONFIG,
    );

    expect(result.success).toBe(false);
    expect(result.status).toBe('failed');
  });

  test('pending payment callback → status=pending', async () => {
    const obj = {
      success: false,
      pending: true,
      id: 'txn_pending',
      special_reference: 'order-uuid-pending',
    };
    const hmac = computeHmac(obj);
    const rawBody = JSON.stringify({ obj, hmac });

    const result = await adapter.handleWebhook(
      { rawBody, headers: {} },
      TEST_CREDENTIALS,
      TEST_CONFIG,
    );

    expect(result.status).toBe('pending');
  });

  test('invalid HMAC is rejected', async () => {
    const rawBody = JSON.stringify({
      obj: { success: true, amount_cents: 10000 },
      hmac: '0000000000000000', // wrong
    });

    await expect(
      adapter.handleWebhook({ rawBody, headers: {} }, TEST_CREDENTIALS, TEST_CONFIG),
    ).rejects.toThrow();
  });

  test('modified amount is rejected (HMAC mismatch)', async () => {
    const obj = { success: true, amount_cents: 10000, id: 'txn_1' };
    const hmac = computeHmac(obj);

    const tampered = { ...obj, amount_cents: 1 };
    const rawBody = JSON.stringify({ obj: tampered, hmac });

    await expect(
      adapter.handleWebhook({ rawBody, headers: {} }, TEST_CREDENTIALS, TEST_CONFIG),
    ).rejects.toThrow();
  });

  test('credentials do NOT appear in webhook result', async () => {
    const obj = { success: true, id: 'txn_1', special_reference: 'order-1', amount_cents: 100, currency: 'EGP' };
    const hmac = computeHmac(obj);
    const rawBody = JSON.stringify({ obj, hmac });

    const result = await adapter.handleWebhook(
      { rawBody, headers: {} },
      TEST_CREDENTIALS,
      TEST_CONFIG,
    );

    const resultStr = JSON.stringify(result);
    expect(resultStr).not.toContain(TEST_CREDENTIALS.secretKey);
    expect(resultStr).not.toContain(TEST_CREDENTIALS.hmacSecret);
  });

  test('adapter does NOT call activate_subscription_after_payment', () => {
    const fs = require('fs');
    const path = require('path');
    const source = fs.readFileSync(
      path.join(__dirname, '..', 'adapter.ts'),
      'utf8',
    );

    expect(source).not.toContain('activate_subscription_after_payment');
    expect(source).not.toContain('subject_students');
    expect(source).not.toContain('rpc(');
  });
});

describe('PaymobAdapter.testConnection', () => {
  const adapter = new PaymobAdapter();

  // Helper: mock just the /api/auth/tokens endpoint for testConnection
  function mockAuthTokenResponse(status: number, body: unknown) {
    return mockFetch({
      'auth/tokens': { status, body },
    });
  }

  test('valid credentials + Paymob returns token → success', async () => {
    // Mock Paymob returning a valid auth token
    mockAuthTokenResponse(200, { token: 'auth_token_test_123' });

    const result = await adapter.testConnection(TEST_CREDENTIALS);
    expect(result.success).toBe(true);
    expect(result.provider).toBe('paymob');
  });

  test('Paymob rejects API key (401) → failure with Paymob message', async () => {
    // Mock Paymob returning 401 Unauthorized
    mockAuthTokenResponse(401, { detail: 'Invalid API key' });

    const result = await adapter.testConnection(TEST_CREDENTIALS);
    expect(result.success).toBe(false);
    expect(result.provider).toBe('paymob');
    // The message should mention the Paymob rejection
    expect(result.message).toMatch(/Paymob|فشل|HTTP 401/i);
  });

  test('Paymob returns 500 (server error) → failure with Paymob message', async () => {
    // Mock Paymob returning 500
    mockAuthTokenResponse(500, { detail: 'Internal server error' });

    const result = await adapter.testConnection(TEST_CREDENTIALS);
    expect(result.success).toBe(false);
    expect(result.provider).toBe('paymob');
  });

  test('network failure (fetch throws) → failure with connection error', async () => {
    // Mock fetch throwing a network error
    globalThis.fetch = mock(async () => {
      throw new Error('ECONNREFUSED');
    }) as any;

    const result = await adapter.testConnection(TEST_CREDENTIALS);
    expect(result.success).toBe(false);
    expect(result.provider).toBe('paymob');
    expect(result.message).toMatch(/connect|Paymob|فشل/i);
  });

  test('missing secretKey → failure (not throw)', async () => {
    const result = await adapter.testConnection({ hmacSecret: 'test', integrationIds: [123] });
    expect(result.success).toBe(false);
    expect(result.message).toMatch(/API Key|secretKey/i);
  });

  test('missing hmacSecret → failure (not throw)', async () => {
    const result = await adapter.testConnection({ secretKey: 'test', integrationIds: [123] });
    expect(result.success).toBe(false);
    expect(result.message).toMatch(/hmacSecret/i);
  });

  test('missing integrationIds → failure (not throw)', async () => {
    const result = await adapter.testConnection({ secretKey: 'valid_key_12345', hmacSecret: 'valid_hmac_12345' });
    expect(result.success).toBe(false);
    expect(result.message).toMatch(/integrationIds/i);
  });

  // When publicKey is set, checkout uses the Intention API — the test
  // must probe /v1/intention/ (the path checkout uses), NOT the legacy
  // /api/auth/tokens endpoint, which accepts the OLD API Key and can
  // pass while every real checkout fails with HTTP 401.
  const CREDS_WITH_PUBLIC_KEY: GatewayCredentials = {
    ...TEST_CREDENTIALS,
    publicKey: 'pk_test_fake_public_key',
  };

  test('publicKey set + Intention probe 401 → failure naming the Secret Key', async () => {
    // Paymob rejects the Token on /v1/intention/ (invalid Secret Key).
    // Also mock auth/tokens as VALID to prove the legacy endpoint is not consulted.
    mockFetch({
      'v1/intention': { status: 401, body: { detail: 'Authentication credentials were not provided.' } },
      'auth/tokens': { status: 200, body: { token: 'auth_token_test_123' } },
    });

    const result = await adapter.testConnection(CREDS_WITH_PUBLIC_KEY);
    expect(result.success).toBe(false);
    expect(result.provider).toBe('paymob');
    expect(result.message).toContain('Secret Key');
  });

  test('publicKey set + Intention probe 400 (auth OK, body rejected) → success', async () => {
    // Paymob authenticates first, then rejects the intentionally-empty
    // probe body with 400 — a non-401 means the Secret Key was accepted.
    mockFetch({
      'v1/intention': { status: 400, body: { amount: ['This field is required.'] } },
    });

    const result = await adapter.testConnection(CREDS_WITH_PUBLIC_KEY);
    expect(result.success).toBe(true);
    expect(result.provider).toBe('paymob');
  });
});

describe('PaymobAdapter.verifyPayment', () => {
  const adapter = new PaymobAdapter();

  test('returns paid status for successful transaction', async () => {
    mockFetch({
      'auth/tokens': { status: 200, body: { token: 'auth_token' } },
      'transactions': {
        status: 200,
        body: {
          id: 12345,
          success: true,
          pending: false,
          is_refunded: false,
          amount_cents: 10000,
          currency: 'EGP',
          order: { id: 67890, merchant_order_id: 'order-uuid-123' },
        },
      },
    });

    const result = await adapter.verifyPayment(
      { paymentReference: '12345' },
      TEST_CREDENTIALS,
      TEST_CONFIG,
    );

    expect(result.success).toBe(true);
    expect(result.status).toBe('paid');
    expect(result.amount).toBe(100);
    expect(result.currency).toBe('EGP');
  });

  test('returns pending status for pending transaction', async () => {
    mockFetch({
      'auth/tokens': { status: 200, body: { token: 'auth_token' } },
      'transactions': {
        status: 200,
        body: {
          id: 12346,
          success: false,
          pending: true,
          is_refunded: false,
          amount_cents: 5000,
          currency: 'EGP',
        },
      },
    });

    const result = await adapter.verifyPayment(
      { paymentReference: '12346' },
      TEST_CREDENTIALS,
      TEST_CONFIG,
    );

    expect(result.status).toBe('pending');
    expect(result.success).toBe(false);
  });

  test('credentials do NOT appear in verify result', async () => {
    mockFetch({
      'auth/tokens': { status: 200, body: { token: 'auth_token' } },
      'transactions': {
        status: 200,
        body: { id: 12347, success: true, pending: false, is_refunded: false, amount_cents: 100, currency: 'EGP' },
      },
    });

    const result = await adapter.verifyPayment(
      { paymentReference: '12347' },
      TEST_CREDENTIALS,
      TEST_CONFIG,
    );

    const resultStr = JSON.stringify(result);
    expect(resultStr).not.toContain(TEST_CREDENTIALS.secretKey);
    expect(resultStr).not.toContain(TEST_CREDENTIALS.hmacSecret);
  });
});

describe('PaymobAdapter.refundPayment (mocked, no real Paymob call)', () => {
  const adapter = new PaymobAdapter();

  test('sends transaction_id and amount in cents with the secret key', async () => {
    const fetchMock = mockFetch({
      'void_refund/refund': { status: 200, body: { id: 999, success: true, pending: false, amount_cents: 45000 } },
    });
    const result = await adapter.refundPayment!(
      { paymentReference: '12345', amount: 450 },
      TEST_CREDENTIALS,
      TEST_CONFIG,
    );
    expect(result.success).toBe(true);
    expect(result.status).toBe('completed');
    expect(result.refundReference).toBe('999');
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(String(url)).toContain('/api/acceptance/void_refund/refund');
    expect(JSON.parse(String(init.body))).toEqual({ transaction_id: 12345, amount_cents: 45000 });
    expect((init.headers as Record<string, string>).Authorization).toBe(`Token ${TEST_CREDENTIALS.secretKey}`);
  });

  test('pending refund is accepted as pending', async () => {
    mockFetch({ 'void_refund/refund': { status: 200, body: { id: 1000, success: false, pending: true } } });
    const result = await adapter.refundPayment!({ paymentReference: '12345', amount: 10 }, TEST_CREDENTIALS, TEST_CONFIG);
    expect(result.success).toBe(true);
    expect(result.status).toBe('pending');
  });

  test('rejected refund is reported as failed', async () => {
    mockFetch({ 'void_refund/refund': { status: 200, body: { id: 1001, success: false, pending: false } } });
    const result = await adapter.refundPayment!({ paymentReference: '12345', amount: 10 }, TEST_CREDENTIALS, TEST_CONFIG);
    expect(result.success).toBe(false);
    expect(result.status).toBe('failed');
  });

  test('HTTP error from Paymob throws', async () => {
    mockFetch({ 'void_refund/refund': { status: 400, body: { detail: 'already refunded' } } });
    await expect(
      adapter.refundPayment!({ paymentReference: '12345', amount: 10 }, TEST_CREDENTIALS, TEST_CONFIG),
    ).rejects.toThrow();
  });

  test('accepts the stored "<txId>:<orderUuid>" form and sends only the numeric txId', async () => {
    const fetchMock = mockFetch({
      'void_refund/refund': { status: 200, body: { id: 1002, success: true, pending: false } },
    });
    const result = await adapter.refundPayment!(
      { paymentReference: '587497310:faa3ed74-72f2-4a2d-961f-989485f66c43', amount: 400 },
      TEST_CREDENTIALS,
      TEST_CONFIG,
    );
    expect(result.success).toBe(true);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({ transaction_id: 587497310, amount_cents: 40000 });
  });

  test('rejects a non-numeric transaction id without calling Paymob', async () => {
    const fetchMock = mockFetch({});
    await expect(
      adapter.refundPayment!({ paymentReference: 'fallback_abc', amount: 10 }, TEST_CREDENTIALS, TEST_CONFIG),
    ).rejects.toThrow();
    expect(fetchMock.mock.calls.length).toBe(0);
  });
});

import { beforeEach, describe, expect, mock, test } from 'bun:test';
import { NextRequest } from 'next/server';
import * as __realProvider from '@/lib/coins/provider';

/**
 * The Coins checkout route with the gateway layer stubbed.
 *
 * What it pins down is the route's own behaviour: the provider is pinned on the order before the
 * payment exists, a gateway failure closes the order instead of showing a checkout that pays
 * nothing, and with no usable gateway the route refuses — the local mock page is returned only when
 * COINS_MOCK_CHECKOUT is explicitly on.
 */

const state = {
  packageRow: { id: 'pkg-1', name: 'تجربة', coins: 1000, price_egp: 100, currency: 'EGP', is_active: true, audience: 'both' } as Record<string, unknown> | null,
  inserted: [] as Record<string, unknown>[],
  updates: [] as Record<string, unknown>[],
  resolution: { ok: true, gateway: { id: 'gw-paymob', provider: 'paymob' } } as Record<string, unknown>,
  session: { provider: 'paymob', gatewayId: 'gw-paymob', checkoutUrl: 'https://pay.example/checkout', paymentReference: 'pay-123', providerOrderReference: 'ord-123' } as Record<string, unknown> | null,
  lastInput: null as Record<string, unknown> | null,
};

function builder(table: string) {
  const chain: Record<string, unknown> = {};
  const self = () => chain;
  chain.select = self;
  chain.eq = self;
  chain.in = self;
  chain.update = (payload: Record<string, unknown>) => {
    state.updates.push({ table, ...payload });
    return chain;
  };
  chain.insert = (payload: Record<string, unknown>) => {
    state.inserted.push({ table, ...payload });
    return chain;
  };
  chain.maybeSingle = async () => ({ data: table === 'coin_packages' ? state.packageRow : null, error: null });
  chain.single = async () => ({ data: { id: 'order-1', price_egp: 100, currency: 'EGP', coins: 1000 }, error: null });
  chain.then = (resolve: (v: unknown) => unknown) => resolve({ data: null, error: null });
  return chain as Record<string, unknown>;
}

const realSupabaseModule = await import('@/lib/supabase-server');
mock.module('@/lib/supabase-server', () => ({
  ...realSupabaseModule,
  supabaseServer: { from: (table: string) => builder(table), rpc: async () => ({ data: null, error: null }) },
}));

const realAuth = await import('@/lib/auth-helpers');
mock.module('@/lib/auth-helpers', () => ({
  ...realAuth,
  authenticateRequest: async () => ({ success: true, user: { id: 'user-1', email: 'u@example.com' } }),
  getUserRole: async () => 'student',
}));

mock.module('@/lib/coins/gateway', () => ({
  resolveCoinGateway: async () => state.resolution,
  COIN_GATEWAY_MESSAGES: { no_enabled_gateway: 'لا توجد بوابة', ambiguous_gateway: 'أكثر من بوابة', unsupported_provider: 'غير مدعومة', missing_credentials: 'بيانات ناقصة', undecryptable_credentials: 'تعذّر القراءة' },
}));

mock.module('@/lib/coins/provider', () => ({
  ...__realProvider,
  createCoinCheckout: async (input: Record<string, unknown>) => {
    state.lastInput = input;
    return state.session;
  },
}));

const { POST } = await import('@/app/api/coins/checkout/route');

function request(): NextRequest {
  return new NextRequest('https://app.example/api/coins/checkout', {
    method: 'POST',
    body: JSON.stringify({ packageId: 'pkg-1' }),
    headers: { 'Content-Type': 'application/json' },
  });
}

beforeEach(() => {
  state.inserted = [];
  state.updates = [];
  state.packageRow = { id: 'pkg-1', name: 'تجربة', coins: 1000, price_egp: 100, currency: 'EGP', is_active: true, audience: 'both' };
  state.resolution = { ok: true, gateway: { id: 'gw-paymob', provider: 'paymob' } };
  state.session = { provider: 'paymob', gatewayId: 'gw-paymob', checkoutUrl: 'https://pay.example/checkout', paymentReference: 'pay-123', providerOrderReference: 'ord-123' };
  state.lastInput = null;
  delete process.env.COINS_MOCK_CHECKOUT;
});

describe('POST /api/coins/checkout — active gateway', () => {
  test('pins the provider on the order before the payment exists', async () => {
    const res = await POST(request());
    expect(res.status).toBe(200);
    const json = await res.json() as Record<string, unknown>;
    expect(json.mode).toBe('provider');
    expect(json.provider).toBe('paymob');
    const insert = state.inserted.find((row) => row.table === 'coin_orders');
    expect(insert?.provider).toBe('paymob');
    expect(insert?.gateway_id).toBe('gw-paymob');
    expect((json.order as Record<string, unknown>).checkout_url).toBe('https://pay.example/checkout');
  });

  test('hands the provider an absolute redirect URL, back into the app and never the mock page', async () => {
    // Kashier answers 400 "merchantRedirect" must be a valid URL to a relative path, and the
    // order then dies before any checkout page exists. A buyer coming back from the gateway must
    // also land on our own screen, not on the test page that cannot confirm a real payment.
    await POST(request());
    const redirect = String(state.lastInput?.redirectUrl ?? '');
    expect(redirect.startsWith('https://app.example/')).toBe(true);
    expect(redirect).toContain('coins_topup=coin_');
    expect(redirect).not.toContain('sandbox-pay');
  });

  test('sends the buyer as the customer, so the hosted checkout accepts the session', async () => {
    // Kashier answers 400 "customer" is required when the session carries none.
    await POST(request());
    expect(String(state.lastInput?.customerEmail ?? '')).toBe('u@example.com');
  });

  test('stores the provider payment reference for read-back', async () => {
    await POST(request());
    const update = state.updates.find((row) => row.table === 'coin_orders' && 'provider_payment_ref' in row);
    expect(update?.provider_payment_ref).toBe('pay-123');
    expect(update?.provider_order_ref).toBe('ord-123');
  });

  test('no usable gateway: refuses, and creates no order at all', async () => {
    state.resolution = { ok: false, reason: 'no_enabled_gateway', detail: 'none' };
    const res = await POST(request());
    expect(res.status).toBe(503);
    const json = await res.json() as Record<string, unknown>;
    expect(json.code).toBe('COINS_GATEWAY_UNAVAILABLE');
    expect(json.reason).toBe('no_enabled_gateway');
    expect(state.inserted.length).toBe(0);
  });

  test('unsupported provider: refuses with the reason, never a fake checkout', async () => {
    state.resolution = { ok: false, reason: 'unsupported_provider', detail: 'kashier: no read-back' };
    const res = await POST(request());
    expect(res.status).toBe(503);
    const json = await res.json() as Record<string, unknown>;
    expect(json.reason).toBe('unsupported_provider');
    expect(state.inserted.length).toBe(0);
  });

  test('gateway fails to create a payment: the order is closed, not turned into a mock page', async () => {
    state.session = null;
    const res = await POST(request());
    expect(res.status).toBe(502);
    const json = await res.json() as Record<string, unknown>;
    expect(json.code).toBe('COINS_GATEWAY_FAILED');
    const failed = state.updates.find((row) => row.status === 'failed');
    expect(failed).toBeTruthy();
    expect(JSON.stringify(json)).not.toContain('sandbox-pay');
  });

  test('the mock page appears only when COINS_MOCK_CHECKOUT is explicitly on', async () => {
    state.resolution = { ok: false, reason: 'no_enabled_gateway', detail: 'none' };
    process.env.COINS_MOCK_CHECKOUT = 'true';
    const res = await POST(request());
    expect(res.status).toBe(200);
    const json = await res.json() as Record<string, unknown>;
    expect(json.mode).toBe('mock');
    expect(json.mock_reason).toBe('no_enabled_gateway');
    expect(String((json.order as Record<string, unknown>).checkout_url)).toContain('sandbox-pay');
  });

  test('an inactive package is refused before any gateway work', async () => {
    state.packageRow = { id: 'pkg-1', name: 'x', coins: 1, price_egp: 1, currency: 'EGP', is_active: false, audience: 'both' };
    const res = await POST(request());
    expect(res.status).toBe(404);
    expect(state.inserted.length).toBe(0);
  });
});

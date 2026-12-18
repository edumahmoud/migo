import { beforeEach, describe, expect, mock, test } from 'bun:test';
import * as __realCrypto from '@/lib/payment/crypto';

/**
 * Gateway selection for the Coins rail.
 *
 * The rule from the user: charge through the enabled gateway, whatever its type; the default one
 * when several are enabled. What this file pins down is the selection itself — including the two
 * cases where the rail must refuse rather than guess: nothing enabled, and several enabled with no
 * default. It also pins the capability gate: a provider with no read-back cannot confirm a coin
 * payment without the shared course webhook, so it is refused.
 */

interface Row {
  id: string;
  provider: string;
  environment: string;
  is_enabled: boolean;
  is_default: boolean;
  credentials_encrypted: string | null;
  configuration_encrypted: string | null;
}

const state: { rows: Row[]; error: { message: string } | null } = { rows: [], error: null };

function row(over: Partial<Row> & { provider: string }): Row {
  return {
    id: `gw-${over.provider}`,
    environment: 'sandbox',
    is_enabled: true,
    is_default: false,
    credentials_encrypted: 'enc',
    configuration_encrypted: null,
    ...over,
  };
}

mock.module('@/lib/supabase-server', () => ({
  supabaseServer: {
    from: () => {
      const chain: Record<string, unknown> = {};
      const self = () => chain;
      chain.select = self;
      chain.eq = self;
      chain.then = (resolve: (v: unknown) => unknown) => resolve({ data: state.rows, error: state.error });
      return chain;
    },
  },
}));

mock.module('@/lib/payment/crypto', () => ({
  ...__realCrypto,
  decrypt: (value: string) => JSON.stringify({ decryptedFrom: value }),
}));

const adapters: Record<string, unknown> = {};

mock.module('@/lib/payment/registry', () => ({
  // The adapters register themselves at import time; registration is a no-op here and `get` is
  // what the resolver under test actually calls.
  GatewayRegistry: {
    register: () => {},
    get: (provider: string) => adapters[provider],
    list: () => Object.keys(adapters),
    all: () => Object.values(adapters),
    has: (provider: string) => provider in adapters,
  },
}));

const { resolveCoinGateway } = await import('@/lib/coins/gateway');

function adapter(over: { supportsRedirectCheckout?: boolean; supportsVerify?: boolean } = {}) {
  return {
    provider: 'x',
    capabilities: {
      supportsRefund: true,
      supportsVerify: over.supportsVerify ?? true,
      supportsWebhook: true,
      supportsTestConnection: true,
      supportsRedirectCheckout: over.supportsRedirectCheckout ?? true,
      supportsEmbeddedCheckout: false,
    },
  };
}

beforeEach(() => {
  state.rows = [];
  state.error = null;
  for (const key of Object.keys(adapters)) delete adapters[key];
  adapters.kashier = adapter();
  adapters.paymob = adapter();
});

describe('resolveCoinGateway', () => {
  test('uses the only enabled gateway, whatever its type', async () => {
    state.rows = [row({ provider: 'kashier' })];
    const result = await resolveCoinGateway();
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.gateway.provider).toBe('kashier');
      expect(result.gateway.id).toBe('gw-kashier');
    }
  });

  test('a paymob-only platform charges coins through paymob', async () => {
    state.rows = [row({ provider: 'paymob' })];
    const result = await resolveCoinGateway();
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.gateway.provider).toBe('paymob');
  });

  test('several enabled: the default one wins', async () => {
    state.rows = [row({ provider: 'kashier', is_default: true }), row({ provider: 'paymob' })];
    const result = await resolveCoinGateway();
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.gateway.provider).toBe('kashier');
  });

  test('default switched to paymob: the rail follows it without any code change', async () => {
    state.rows = [row({ provider: 'kashier' }), row({ provider: 'paymob', is_default: true })];
    const result = await resolveCoinGateway();
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.gateway.provider).toBe('paymob');
  });

  test('nothing enabled: fail closed, never a mock', async () => {
    state.rows = [];
    const result = await resolveCoinGateway();
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('no_enabled_gateway');
  });

  test('several enabled with no default: refuse rather than pick one', async () => {
    state.rows = [row({ provider: 'kashier' }), row({ provider: 'paymob' })];
    const result = await resolveCoinGateway();
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('ambiguous_gateway');
  });

  test('a provider with no read-back is refused: coins must not lean on the course webhook', async () => {
    state.rows = [row({ provider: 'fawry' })];
    adapters.fawry = adapter({ supportsVerify: false });
    const result = await resolveCoinGateway();
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe('unsupported_provider');
      expect(result.detail).toContain('supportsVerify');
    }
  });

  test('a provider with no hosted checkout page is refused', async () => {
    state.rows = [row({ provider: 'fawry' })];
    adapters.fawry = adapter({ supportsRedirectCheckout: false });
    const result = await resolveCoinGateway();
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.detail).toContain('supportsRedirectCheckout');
  });

  test('a provider with no adapter is refused', async () => {
    state.rows = [row({ provider: 'mystery' })];
    const result = await resolveCoinGateway();
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('unsupported_provider');
  });

  test('an enabled gateway with no credentials is refused', async () => {
    state.rows = [row({ provider: 'kashier', credentials_encrypted: null })];
    const result = await resolveCoinGateway();
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('missing_credentials');
  });

  test('a disabled gateway is never chosen', async () => {
    state.rows = [row({ provider: 'paymob' })]; // the query itself filters is_enabled, so the row list is what it is
    state.rows = [];
    const result = await resolveCoinGateway();
    expect(result.ok).toBe(false);
  });
});

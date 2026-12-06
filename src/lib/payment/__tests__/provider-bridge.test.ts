// =====================================================
// Payment provider bridge — every provider path
// =====================================================
// The routes no longer name a provider: they ask the bridge, which asks the
// gateway's adapter. These tests pin that down for each registered provider,
// so adding a gateway cannot quietly fall back to Paymob.

import { describe, expect, test, beforeEach } from 'bun:test';
import { GatewayRegistry } from '../registry';
import {
  adapterFor,
  listProviderMethods,
  providerPaymentMethod,
  providerRedirectOrderRef,
  providerTransactionRef,
} from '../provider-bridge';
import { PaymobAdapter } from '../providers/paymob/adapter';
import { FawryAdapter } from '../providers/fawry/adapter';

const paymobCredentials = {
  secretKey: 'egy_sk_test',
  publicKey: 'pk_test',
  hmacSecret: 'hmac-secret',
  integrationIds: [123],
  iframeId: 456,
  walletIntegrationId: 789,
};
const fawryCredentials = { merchantCode: 'merchant', securityKey: 'security' };

beforeEach(() => {
  // The real adapters, registered under their own provider names.
  GatewayRegistry.register('paymob', new PaymobAdapter());
  GatewayRegistry.register('fawry', new FawryAdapter());
});

describe('adapterFor', () => {
  test('finds the adapter registered for a provider', () => {
    expect(adapterFor('paymob')).toBeInstanceOf(PaymobAdapter);
    expect(adapterFor('fawry')).toBeInstanceOf(FawryAdapter);
  });

  test('returns null for a provider with no adapter', () => {
    expect(adapterFor('not-a-gateway')).toBeNull();
  });
});

describe('redirect order reference', () => {
  test('paymob reads its numeric order param', () => {
    expect(providerRedirectOrderRef('paymob', { order: '625912253', id: '998877' })).toBe('625912253');
    expect(providerRedirectOrderRef('paymob', { order: 'pi_test_123' })).toBeNull();
    expect(providerRedirectOrderRef('paymob', {})).toBeNull();
  });

  test('fawry has no redirect to read', () => {
    expect(providerRedirectOrderRef('fawry', { order: '625912253' })).toBeNull();
  });
});

describe('payment methods per provider', () => {
  test('paymob offers cards, and the wallet only when an integration id is saved', () => {
    expect(listProviderMethods('paymob', paymobCredentials)).toEqual(['card', 'wallet']);
    expect(listProviderMethods('paymob', { ...paymobCredentials, walletIntegrationId: 0 })).toEqual(['card']);
  });

  test('fawry offers only its reference code', () => {
    expect(listProviderMethods('fawry', fawryCredentials)).toEqual(['fawry']);
  });

  test('an unknown provider offers nothing', () => {
    expect(listProviderMethods('not-a-gateway', {})).toEqual([]);
  });
});

describe('transaction reference', () => {
  test('paymob keeps only the transaction id from "<txId>:<orderUuid>"', () => {
    expect(providerTransactionRef('paymob', '998877:0b1c2d3e-1111-2222-3333-444455556666')).toBe('998877');
    expect(providerTransactionRef('paymob', '998877')).toBe('998877');
    expect(providerTransactionRef('paymob', null)).toBeNull();
  });

  test('fawry keeps its own reference code', () => {
    expect(providerTransactionRef('fawry', '841234567')).toBe('841234567');
  });

  test('with no provider the stored form is still split correctly', () => {
    expect(providerTransactionRef(null, '998877:0b1c2d3e-1111-2222-3333-444455556666')).toBe('998877');
    expect(providerTransactionRef(undefined, 'REF-1')).toBe('REF-1');
  });
});

describe('payment method from a callback payload', () => {
  test('paymob maps its source_data to a masked card', () => {
    const method = providerPaymentMethod('paymob', { type: 'card', sub_type: 'visa', pan: '4000000000002346' });
    expect(method?.kind).toBe('card');
    expect(method?.masked).toContain('2346');
  });

  test('fawry reports a cash-at-machine payment', () => {
    expect(providerPaymentMethod('fawry', {})).toEqual({ kind: 'other' });
  });

  test('an unknown provider reports nothing', () => {
    expect(providerPaymentMethod('not-a-gateway', { type: 'card' })).toBeUndefined();
  });
});

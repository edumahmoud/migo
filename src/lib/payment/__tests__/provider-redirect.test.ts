// =====================================================
// Redirect verification per provider
// =====================================================
// A redirect back from a gateway is only trusted when that gateway's own
// adapter verifies its signature. Paymob keeps its exact rule (HMAC over the
// redirect params + the success flags); Fawry has no redirect at all.

import { describe, expect, test } from 'bun:test';
import { PaymobAdapter } from '../providers/paymob/adapter';
import { FawryAdapter } from '../providers/fawry/adapter';

const credentials = {
  secretKey: 'egy_sk_test',
  publicKey: 'pk_test',
  hmacSecret: 'hmac-secret',
  integrationIds: [123],
  iframeId: 456,
};

const params = (over: Record<string, string> = {}) => ({
  order: '625912253',
  id: '998877',
  success: 'true',
  amount_cents: '30000',
  currency: 'EGP',
  hmac: 'not-the-right-signature',
  ...over,
});

describe('paymob redirect verification', () => {
  const adapter = new PaymobAdapter();

  test('a redirect with no signature is not valid', async () => {
    const result = await adapter.verifyRedirect(params({ hmac: '' }), credentials);
    expect(result.valid).toBe(false);
    expect(result.successful).toBe(false);
  });

  test('a wrong signature is not valid', async () => {
    const result = await adapter.verifyRedirect(params(), credentials);
    expect(result.valid).toBe(false);
  });

  test('a gateway with no HMAC secret verifies nothing', async () => {
    const result = await adapter.verifyRedirect(params(), { ...credentials, hmacSecret: '' });
    expect(result.valid).toBe(false);
  });
});

describe('fawry has no redirect verification', () => {
  test('the adapter does not implement verifyRedirect', () => {
    expect(new FawryAdapter().verifyRedirect).toBeUndefined();
  });
});

describe('paymob transaction inquiry needs its own credential', () => {
  test('without the legacy API key nothing is queried', async () => {
    const adapter = new PaymobAdapter();
    expect(await adapter.listTransactions('625912253', credentials)).toEqual([]);
    const facts = await adapter.inspectPayment('998877', credentials);
    expect(facts.checked).toBe(false);
    expect(facts.refundedCents).toBeNull();
  });

  test('a single transaction lookup without the API key returns nothing', async () => {
    expect(await new PaymobAdapter().getTransaction('998877', credentials)).toBeNull();
  });
});

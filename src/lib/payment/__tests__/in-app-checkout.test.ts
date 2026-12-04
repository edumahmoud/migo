import { afterEach, describe, expect, it } from 'bun:test';
import { buildInAppCheckout, isInAppCheckoutEnabled, publicKeyFromResult } from '../in-app-checkout';

const originalFlag = process.env.INAPP_CHECKOUT_ENABLED;

afterEach(() => {
  if (originalFlag === undefined) delete process.env.INAPP_CHECKOUT_ENABLED;
  else process.env.INAPP_CHECKOUT_ENABLED = originalFlag;
});

describe('in-app-checkout flag', () => {
  it('is off unless explicitly switched on', () => {
    delete process.env.INAPP_CHECKOUT_ENABLED;
    expect(isInAppCheckoutEnabled()).toBe(false);
    process.env.INAPP_CHECKOUT_ENABLED = '0';
    expect(isInAppCheckoutEnabled()).toBe(false);
    process.env.INAPP_CHECKOUT_ENABLED = 'yes';
    expect(isInAppCheckoutEnabled()).toBe(false);
  });

  it('accepts 1 and true', () => {
    process.env.INAPP_CHECKOUT_ENABLED = '1';
    expect(isInAppCheckoutEnabled()).toBe(true);
    process.env.INAPP_CHECKOUT_ENABLED = 'TRUE';
    expect(isInAppCheckoutEnabled()).toBe(true);
  });
});

describe('buildInAppCheckout', () => {
  it('returns nothing while the flag is off', () => {
    expect(buildInAppCheckout({
      enabled: false,
      provider: 'paymob',
      clientSecret: 'cs_1',
      publicKey: 'pk_1',
    })).toBeNull();
  });

  it('returns the public key and client secret for a paymob card attempt', () => {
    expect(buildInAppCheckout({
      enabled: true,
      provider: 'paymob',
      clientSecret: 'cs_1',
      publicKey: 'pk_1',
    })).toEqual({ client_secret: 'cs_1', public_key: 'pk_1' });
  });

  it('never offers the embedded form for fawry', () => {
    expect(buildInAppCheckout({
      enabled: true,
      provider: 'fawry',
      clientSecret: 'cs_1',
      publicKey: 'pk_1',
    })).toBeNull();
  });

  it('falls back to hosted checkout when either credential is missing', () => {
    const base = { enabled: true, provider: 'paymob' as const };
    expect(buildInAppCheckout({ ...base, clientSecret: null, publicKey: 'pk_1' })).toBeNull();
    expect(buildInAppCheckout({ ...base, clientSecret: 'cs_1', publicKey: null })).toBeNull();
    expect(buildInAppCheckout({ ...base, clientSecret: '  ', publicKey: 'pk_1' })).toBeNull();
  });
});

describe('publicKeyFromResult', () => {
  it('reads the public key the adapter put in metadata', () => {
    expect(publicKeyFromResult({ success: true, provider: 'paymob', metadata: { publicKey: 'pk_1' } })).toBe('pk_1');
  });

  it('returns null when there is no public key', () => {
    expect(publicKeyFromResult(null)).toBeNull();
    expect(publicKeyFromResult({ success: true, provider: 'paymob' })).toBeNull();
    expect(publicKeyFromResult({ success: true, provider: 'paymob', metadata: { publicKey: 42 } })).toBeNull();
  });
});

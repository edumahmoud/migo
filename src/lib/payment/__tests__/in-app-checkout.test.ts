import { afterEach, describe, expect, it } from 'bun:test';
import {
  PIXEL_SDK_VERSION,
  buildInAppCheckout,
  isInAppCheckoutEnabled,
  isInAppCheckoutQaAccount,
  normalizeWalletMsisdn,
  pixelFailureCode,
  pixelScriptPath,
  publicKeyFromResult,
} from '../in-app-checkout';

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

describe('the embedded form is card-only', () => {
  it('never offers Pixel for a wallet attempt', () => {
    expect(buildInAppCheckout({
      enabled: true,
      provider: 'paymob',
      paymentMethod: 'wallet',
      clientSecret: 'cs_1',
      publicKey: 'pk_1',
    })).toBeNull();
  });

  it('keeps offering it for a card attempt', () => {
    expect(buildInAppCheckout({
      enabled: true,
      provider: 'paymob',
      paymentMethod: 'card',
      clientSecret: 'cs_1',
      publicKey: 'pk_1',
    })).toEqual({ client_secret: 'cs_1', public_key: 'pk_1' });
  });
});

describe('pixelScriptPath', () => {
  it('is same-origin and pinned to a version, not a floating CDN tag', () => {
    expect(pixelScriptPath()).toBe(`/vendor/paymob-pixel/${PIXEL_SDK_VERSION}/main.js`);
    expect(pixelScriptPath()).not.toContain('jsdelivr');
    expect(pixelScriptPath()).not.toContain('@latest');
  });
});

describe('pixelFailureCode', () => {
  it('names every failure the sheet can report', () => {
    expect(pixelFailureCode('script_error')).toBe('PX-1');
    expect(pixelFailureCode('script_timeout')).toBe('PX-2');
    expect(pixelFailureCode('no_global')).toBe('PX-3');
    expect(pixelFailureCode('container_missing')).toBe('PX-4');
    expect(pixelFailureCode('init_failed')).toBe('PX-5');
  });

  it('has an answer for a reason it does not know', () => {
    expect(pixelFailureCode('something_new')).toBe('PX-0');
    expect(pixelFailureCode('')).toBe('PX-0');
  });
});

describe('normalizeWalletMsisdn', () => {
  it('accepts what students actually type', () => {
    expect(normalizeWalletMsisdn('01012345678')).toBe('01012345678');
    expect(normalizeWalletMsisdn('0101 234 5678')).toBe('01012345678');
    expect(normalizeWalletMsisdn('+20 101 234 5678')).toBe('01012345678');
    expect(normalizeWalletMsisdn('00201012345678')).toBe('01012345678');
    expect(normalizeWalletMsisdn('201012345678')).toBe('01012345678');
    expect(normalizeWalletMsisdn('1012345678')).toBe('01012345678');
  });

  it('accepts the four Egyptian mobile prefixes only', () => {
    for (const prefix of ['010', '011', '012', '015']) {
      expect(normalizeWalletMsisdn(`${prefix}12345678`)).toBe(`${prefix}12345678`);
    }
    expect(normalizeWalletMsisdn('01312345678')).toBeNull();
    expect(normalizeWalletMsisdn('01412345678')).toBeNull();
  });

  it('rejects anything that is not an Egyptian mobile number', () => {
    expect(normalizeWalletMsisdn('')).toBeNull();
    expect(normalizeWalletMsisdn('   ')).toBeNull();
    expect(normalizeWalletMsisdn('0101234567')).toBeNull();   // one digit short
    expect(normalizeWalletMsisdn('010123456789')).toBeNull(); // one digit long
    expect(normalizeWalletMsisdn('abc')).toBeNull();
    expect(normalizeWalletMsisdn('0223456789')).toBeNull();   // landline
  });
});

describe('the QA preview gate', () => {
  it('matches only the reserved test domain', () => {
    expect(isInAppCheckoutQaAccount('qa-reel-student@attendo-qa.test')).toBe(true);
    expect(isInAppCheckoutQaAccount('  QA-Test@Attendo-QA.Test ')).toBe(true);
  });

  it('matches a named QA account without opening the door to other real addresses', () => {
    expect(isInAppCheckoutQaAccount('migom8225@gmail.com')).toBe(true);
    expect(isInAppCheckoutQaAccount('  MIGOM8225@Gmail.com ')).toBe(true);
    expect(isInAppCheckoutQaAccount('migom8225@gmail.co')).toBe(false);
    expect(isInAppCheckoutQaAccount('migom8225+1@gmail.com')).toBe(false);
  });

  it('never matches a real address or the bare domain', () => {
    expect(isInAppCheckoutQaAccount('student@gmail.com')).toBe(false);
    expect(isInAppCheckoutQaAccount('someone@notattendo-qa.test')).toBe(false);
    expect(isInAppCheckoutQaAccount('@attendo-qa.test')).toBe(false);
    expect(isInAppCheckoutQaAccount('')).toBe(false);
    expect(isInAppCheckoutQaAccount(null)).toBe(false);
    expect(isInAppCheckoutQaAccount(undefined)).toBe(false);
  });

  it('marks the payload so the browser may render it while the flag is off', () => {
    expect(buildInAppCheckout({
      enabled: true,
      qa: true,
      provider: 'paymob',
      paymentMethod: 'card',
      clientSecret: 'cs_1',
      publicKey: 'pk_1',
    })).toEqual({ client_secret: 'cs_1', public_key: 'pk_1', qa: true });
  });

  it('leaves a normal payload unmarked', () => {
    expect(buildInAppCheckout({
      enabled: true,
      provider: 'paymob',
      paymentMethod: 'card',
      clientSecret: 'cs_1',
      publicKey: 'pk_1',
    })).not.toHaveProperty('qa');
  });
});

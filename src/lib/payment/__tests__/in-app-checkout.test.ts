import { afterEach, describe, expect, it } from 'bun:test';
import {
  KASHIER_CHECKOUT_ORIGIN,
  PIXEL_SDK_VERSION,
  buildIframeCheckout,
  buildInAppCheckout,
  kashierSessionUrl,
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
  it('is on when nothing is set', () => {
    delete process.env.INAPP_CHECKOUT_ENABLED;
    expect(isInAppCheckoutEnabled()).toBe(true);
  });

  it('accepts 1 and true', () => {
    process.env.INAPP_CHECKOUT_ENABLED = '1';
    expect(isInAppCheckoutEnabled()).toBe(true);
    process.env.INAPP_CHECKOUT_ENABLED = 'TRUE';
    expect(isInAppCheckoutEnabled()).toBe(true);
  });

  it('turns off only when explicitly switched off', () => {
    for (const value of ['0', 'false', 'OFF', ' no ']) {
      process.env.INAPP_CHECKOUT_ENABLED = value;
      expect(isInAppCheckoutEnabled()).toBe(false);
    }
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

describe('iframe-hosted checkout (Kashier)', () => {
  it('builds the session URL per environment', () => {
    expect(kashierSessionUrl('sess_1', 'test')).toBe(`${KASHIER_CHECKOUT_ORIGIN}/session/sess_1?mode=test`);
    expect(kashierSessionUrl('sess_1', 'live')).toBe(`${KASHIER_CHECKOUT_ORIGIN}/session/sess_1?mode=live`);
    expect(kashierSessionUrl('sess_1')).toBe(`${KASHIER_CHECKOUT_ORIGIN}/session/sess_1?mode=live`);
  });

  it('encodes the session id', () => {
    expect(kashierSessionUrl('a/b', 'test')).toBe(`${KASHIER_CHECKOUT_ORIGIN}/session/a%2Fb?mode=test`);
  });

  it('embeds a Kashier card session', () => {
    expect(buildIframeCheckout({ enabled: true, provider: 'kashier', paymentMethod: 'card', sessionId: 'sess_1', mode: 'test' })).toEqual({
      provider: 'kashier',
      session_id: 'sess_1',
      session_url: `${KASHIER_CHECKOUT_ORIGIN}/session/sess_1?mode=test`,
    });
  });

  it('marks the QA payload so the sheet can be exercised on prod', () => {
    const payload = buildIframeCheckout({ enabled: true, provider: 'kashier', paymentMethod: 'card', sessionId: 's', qa: true });
    expect(payload?.qa).toBe(true);
  });

  it('refuses to embed when switched off, for another gateway, a non-card method, or no session', () => {
    expect(buildIframeCheckout({ enabled: false, provider: 'kashier', paymentMethod: 'card', sessionId: 's' })).toBeNull();
    expect(buildIframeCheckout({ enabled: true, provider: 'paymob', paymentMethod: 'card', sessionId: 's' })).toBeNull();
    expect(buildIframeCheckout({ enabled: true, provider: 'kashier', paymentMethod: 'wallet', sessionId: 's' })).toBeNull();
    expect(buildIframeCheckout({ enabled: true, provider: 'kashier', paymentMethod: 'card', sessionId: '' })).toBeNull();
    expect(buildIframeCheckout({ enabled: true, provider: 'kashier', paymentMethod: 'card' })).toBeNull();
  });

  it('accepts the provider name in any case', () => {
    expect(buildIframeCheckout({ enabled: true, provider: ' Kashier ', paymentMethod: 'card', sessionId: 's' })?.provider).toBe('kashier');
  });
});

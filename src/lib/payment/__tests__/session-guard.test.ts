import { describe, expect, it } from 'vitest';
import { decideSessionAction, isKashierCheckoutUrl } from '../session-guard';

const kashierUrl = 'https://checkout.kashier.io/?merchantId=MID-1&orderId=ord-1&sessionId=sess-1&mode=test';
const paymobUrl = 'https://accept.paymob.com/unifiedcheckout/?publicKey=pk&clientSecret=cs';

describe('isKashierCheckoutUrl', () => {
  it('recognises a Kashier session URL', () => {
    expect(isKashierCheckoutUrl(kashierUrl)).toBe(true);
  });

  it('rejects Paymob, empty and malformed URLs', () => {
    expect(isKashierCheckoutUrl(paymobUrl)).toBe(false);
    expect(isKashierCheckoutUrl(null)).toBe(false);
    expect(isKashierCheckoutUrl('')).toBe(false);
    expect(isKashierCheckoutUrl('not a url')).toBe(false);
  });
});

describe('decideSessionAction', () => {
  it('starts a session when nothing is stored', () => {
    expect(decideSessionAction({ providerRef: null, checkoutUrl: null, previousStatus: null })).toBe('new');
  });

  it('refuses a new session when the stored Kashier session is paid (late webhook)', () => {
    // Sheet closed after a successful 3-DS step, webhook not yet processed.
    expect(
      decideSessionAction({ providerRef: 'sess-1', checkoutUrl: kashierUrl, previousStatus: 'paid' }),
    ).toBe('refuse-paid');
  });

  it('reuses the stored session while Kashier still reports it pending (sheet closed at 3-DS)', () => {
    // Closing the sheet does not cancel a Kashier session, so it can still be
    // paid: a second session would be a second collectible charge.
    expect(
      decideSessionAction({ providerRef: 'sess-1', checkoutUrl: kashierUrl, previousStatus: 'pending' }),
    ).toBe('reuse');
  });

  it('starts a new session once the stored Kashier session has failed', () => {
    expect(
      decideSessionAction({ providerRef: 'sess-1', checkoutUrl: kashierUrl, previousStatus: 'failed' }),
    ).toBe('new');
  });

  it('starts a new session when the gateway cannot be asked', () => {
    expect(
      decideSessionAction({ providerRef: 'sess-1', checkoutUrl: kashierUrl, previousStatus: null }),
    ).toBe('new');
  });

  it('leaves Paymob alone: its stored reference is an intention, not a session', () => {
    expect(
      decideSessionAction({ providerRef: 'intention-1', checkoutUrl: paymobUrl, previousStatus: 'paid' }),
    ).toBe('new');
    expect(
      decideSessionAction({ providerRef: 'intention-1', checkoutUrl: paymobUrl, previousStatus: 'pending' }),
    ).toBe('new');
  });

  it('starts a new session when a reference exists but no URL was stored', () => {
    expect(
      decideSessionAction({ providerRef: 'sess-1', checkoutUrl: null, previousStatus: 'pending' }),
    ).toBe('new');
  });
});

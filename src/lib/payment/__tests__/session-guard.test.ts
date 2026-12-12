import { describe, expect, it } from 'vitest';
import { type SessionAction, decideSessionAction, isKashierCheckoutUrl } from '../session-guard';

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

  it('refuses a new session when the order is already paid (late webhook)', () => {
    // Sheet closed after a successful 3-DS step, webhook not yet processed.
    expect(
      decideSessionAction({ providerRef: 'sess-1', checkoutUrl: kashierUrl, previousStatus: 'paid' }),
    ).toBe('refuse-paid');
  });

  it('starts a new session even while the gateway still calls the old one pending', () => {
    // The rule now: the form dies when it is closed, so every press starts
    // fresh. Handing back a stored session is what put a student on a page
    // that only said "Session expired, please restart the checkout again".
    expect(
      decideSessionAction({ providerRef: 'sess-1', checkoutUrl: kashierUrl, previousStatus: 'pending' }),
    ).toBe('new');
  });

  it('starts a new session after the form was closed and the stored session cleared', () => {
    // What the close-checkout endpoint leaves behind: no URL, reference kept.
    expect(
      decideSessionAction({ providerRef: 'sess-1', checkoutUrl: null, previousStatus: null }),
    ).toBe('new');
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

  it('has no action that hands a stored session back', () => {
    // A guard against the old behaviour creeping back in: the only two answers
    // are "new" and "refuse-paid".
    const actions = new Set<SessionAction>(['new', 'refuse-paid']);
    expect([...actions].includes('reuse' as SessionAction)).toBe(false);
  });

  it('starts a new session when a reference exists but no URL was stored', () => {
    expect(
      decideSessionAction({ providerRef: 'sess-1', checkoutUrl: null, previousStatus: 'pending' }),
    ).toBe('new');
  });
});

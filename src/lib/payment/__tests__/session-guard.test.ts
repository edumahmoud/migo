import { describe, expect, it } from 'bun:test';
import { decideSessionAction, isKashierCheckoutUrl, MAX_REUSE_AGE_MS } from '../session-guard';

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
  const base = { providerRef: 'sess-1', checkoutUrl: kashierUrl };

  it('starts a session when nothing is stored', () => {
    expect(decideSessionAction({ providerRef: null, checkoutUrl: null, previousStatus: null })).toBe('new');
  });

  it('refuses a new session when the stored session is paid (late webhook)', () => {
    expect(decideSessionAction({ ...base, previousStatus: 'paid' })).toBe('refuse-paid');
  });

  it('reuses a fresh session the gateway still reports pending', () => {
    expect(decideSessionAction({ ...base, previousStatus: 'pending', attemptAgeMs: 60_000 })).toBe('reuse');
  });

  it('does not reuse a pending session older than the reuse window', () => {
    expect(
      decideSessionAction({ ...base, previousStatus: 'pending', attemptAgeMs: MAX_REUSE_AGE_MS + 1 }),
    ).toBe('new');
  });

  it('starts a new session when the gateway could not be asked', () => {
    // 'unknown' is not 'pending': parking the student on a session we cannot
    // confirm is how a dead session kept being handed back.
    expect(decideSessionAction({ ...base, previousStatus: 'unknown', attemptAgeMs: 60_000 })).toBe('new');
    expect(decideSessionAction({ ...base, previousStatus: null, attemptAgeMs: 60_000 })).toBe('new');
  });

  it('starts a new session once the stored session has failed', () => {
    expect(decideSessionAction({ ...base, previousStatus: 'failed', attemptAgeMs: 60_000 })).toBe('new');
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
    expect(decideSessionAction({ providerRef: 'sess-1', checkoutUrl: null, previousStatus: 'pending' })).toBe('new');
  });
});

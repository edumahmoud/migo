import { describe, expect, it } from 'bun:test';
import { PAYMENT_ATTEMPT_REUSE_MS, shouldReuseAttempt } from '../attempt-reuse';

const now = Date.parse('2026-12-08T12:00:00Z');
// Inside the two-minute window, and inside Paymob's intention lifetime.
const fresh = new Date(now - 60_000).toISOString();
const stale = new Date(now - PAYMENT_ATTEMPT_REUSE_MS - 60_000).toISOString();

describe('shouldReuseAttempt', () => {
  it('reuses a fresh card session', () => {
    expect(shouldReuseAttempt({ checkoutUrl: 'https://accept.paymob.com/unifiedcheckout/?publicKey=x&clientSecret=y', attemptAt: fresh, attemptMethod: 'card', requestedMethod: 'card', now })).toBe(true);
  });
  it('starts a new attempt once the window has passed', () => {
    expect(shouldReuseAttempt({ checkoutUrl: 'https://pay', attemptAt: stale, attemptMethod: 'card', requestedMethod: 'card', now })).toBe(false);
  });
  it('never reuses a wallet approval page for a card attempt', () => {
    expect(shouldReuseAttempt({ checkoutUrl: 'https://pay', attemptAt: fresh, attemptMethod: 'wallet', requestedMethod: 'card', now })).toBe(false);
    expect(shouldReuseAttempt({ checkoutUrl: 'https://pay', attemptAt: fresh, attemptMethod: 'card', requestedMethod: 'wallet', now })).toBe(false);
  });
  it('does not reuse without a URL or a timestamp', () => {
    expect(shouldReuseAttempt({ checkoutUrl: null, attemptAt: fresh, attemptMethod: 'card', requestedMethod: 'card', now })).toBe(false);
    expect(shouldReuseAttempt({ checkoutUrl: '   ', attemptAt: fresh, attemptMethod: 'card', requestedMethod: 'card', now })).toBe(false);
    expect(shouldReuseAttempt({ checkoutUrl: 'https://pay', attemptAt: null, attemptMethod: 'card', requestedMethod: 'card', now })).toBe(false);
    expect(shouldReuseAttempt({ checkoutUrl: 'https://pay', attemptAt: 'not-a-date', attemptMethod: 'card', requestedMethod: 'card', now })).toBe(false);
  });
  it('treats a timestamp in the future as unusable', () => {
    const future = new Date(now + 60_000).toISOString();
    expect(shouldReuseAttempt({ checkoutUrl: 'https://pay', attemptAt: future, attemptMethod: 'card', requestedMethod: 'card', now })).toBe(false);
  });
});

import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { verifyPayoutCallbackToken } from '../webhook-security';

const SECRET = 's'.repeat(40);
let saved: string | undefined;
beforeEach(() => { saved = process.env.PAYOUT_WEBHOOK_SECRET; });
afterEach(() => {
  if (saved === undefined) delete process.env.PAYOUT_WEBHOOK_SECRET; else process.env.PAYOUT_WEBHOOK_SECRET = saved;
});

describe('verifyPayoutCallbackToken', () => {
  it('accepts the exact secret', () => {
    process.env.PAYOUT_WEBHOOK_SECRET = SECRET;
    expect(verifyPayoutCallbackToken(SECRET)).toBe(true);
  });
  it('rejects wrong, empty and missing tokens', () => {
    process.env.PAYOUT_WEBHOOK_SECRET = SECRET;
    expect(verifyPayoutCallbackToken('x'.repeat(40))).toBe(false);
    expect(verifyPayoutCallbackToken('')).toBe(false);
    expect(verifyPayoutCallbackToken(null)).toBe(false);
  });
  it('fails closed when the secret is missing or short', () => {
    delete process.env.PAYOUT_WEBHOOK_SECRET;
    expect(verifyPayoutCallbackToken(SECRET)).toBe(false);
    process.env.PAYOUT_WEBHOOK_SECRET = 'short';
    expect(verifyPayoutCallbackToken('short')).toBe(false);
  });
});

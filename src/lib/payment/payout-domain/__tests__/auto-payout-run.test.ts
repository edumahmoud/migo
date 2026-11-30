import { describe, it, expect } from 'bun:test';
import { autoPayoutCapEgp, runAutoPayout } from '../auto-payout-run';

describe('auto payout run', () => {
  it('default cap is 10000 and env overrides', () => {
    delete process.env.PAYMOB_PAYOUT_AUTO_MAX_EGP;
    expect(autoPayoutCapEgp()).toBe(10000);
    process.env.PAYMOB_PAYOUT_AUTO_MAX_EGP = '500';
    expect(autoPayoutCapEgp()).toBe(500);
    process.env.PAYMOB_PAYOUT_AUTO_MAX_EGP = 'abc';
    expect(autoPayoutCapEgp()).toBe(10000);
    delete process.env.PAYMOB_PAYOUT_AUTO_MAX_EGP;
  });
  it('is a no-op while the feature flag is off', async () => {
    delete process.env.AUTO_PAYOUT_FEATURE_ENABLED;
    const r = await runAutoPayout('t1', 'a1');
    expect(r).toEqual({ status: 'skipped', reason: 'feature_off' });
  });
});

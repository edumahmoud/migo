import { afterEach, describe, expect, test } from 'bun:test';
import { coinsRolloutState } from '../rollout';

const saved = { ...process.env };
afterEach(() => {
  for (const key of ['COINS_ENABLED', 'COINS_LEGACY_FREE_UNKNOWN', 'COINS_ALLOW_UNVERIFIED_EXAMS']) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
});

describe('the rollout gate', () => {
  test('off unless explicitly enabled', () => {
    delete process.env.COINS_ENABLED;
    expect(coinsRolloutState().enabled).toBe(false);
  });

  test('legacy clients without a quiz id block the rollout', () => {
    process.env.COINS_ENABLED = 'true';
    process.env.COINS_LEGACY_FREE_UNKNOWN = 'true';
    const state = coinsRolloutState();
    expect(state.enabled).toBe(false);
    expect(state.blockers.join(' ')).toContain('quiz id');
  });

  test('unverified exam grading blocks the rollout', () => {
    process.env.COINS_ENABLED = 'true';
    delete process.env.COINS_LEGACY_FREE_UNKNOWN;
    process.env.COINS_ALLOW_UNVERIFIED_EXAMS = 'true';
    expect(coinsRolloutState().enabled).toBe(false);
  });

  test('with no blockers it enables', () => {
    process.env.COINS_ENABLED = 'true';
    delete process.env.COINS_LEGACY_FREE_UNKNOWN;
    delete process.env.COINS_ALLOW_UNVERIFIED_EXAMS;
    expect(coinsRolloutState().enabled).toBe(true);
  });
});

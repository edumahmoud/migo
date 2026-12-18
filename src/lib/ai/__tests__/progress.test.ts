import { describe, expect, test } from 'bun:test';
import { MAX_RUNNING_PERCENT, keepHighest, progressPercent } from '@/lib/ai/progress';

/**
 * The progress bar must never walk backwards. The old curve did: 95% at 60s,
 * 92% at 62s, 60% at 90s — which is what the user reported as "it goes back
 * right before finishing".
 */

describe('progressPercent', () => {
  test('starts at zero and rises from there', () => {
    expect(progressPercent(0, 60_000)).toBe(0);
    expect(progressPercent(1_000, 60_000)).toBeGreaterThan(0);
  });

  test('is monotonic across a whole run, including past the estimate', () => {
    let previous = -1;
    for (let ms = 0; ms <= 600_000; ms += 500) {
      const p = progressPercent(ms, 60_000);
      expect(p).toBeGreaterThanOrEqual(previous);
      previous = p;
    }
  });

  test('the case the user hit: after the estimate it keeps rising, never falls', () => {
    const at60 = progressPercent(60_000, 60_000);
    const at62 = progressPercent(62_000, 60_000);
    const at90 = progressPercent(90_000, 60_000);
    const at180 = progressPercent(180_000, 60_000);
    expect(at62).toBeGreaterThan(at60);
    expect(at90).toBeGreaterThan(at62);
    expect(at180).toBeGreaterThan(at90);
  });

  test('lands on 90% at the estimate and never reaches the ceiling', () => {
    expect(progressPercent(60_000, 60_000)).toBe(Math.round(0.9 * MAX_RUNNING_PERCENT));
    expect(progressPercent(10 * 60_000, 60_000)).toBeLessThanOrEqual(MAX_RUNNING_PERCENT);
    expect(progressPercent(60 * 60_000, 60_000)).toBeLessThanOrEqual(MAX_RUNNING_PERCENT);
  });

  test('survives a nonsense estimate without dividing by zero', () => {
    expect(progressPercent(30_000, 0)).toBeGreaterThan(0);
    expect(progressPercent(30_000, Number.NaN)).toBeGreaterThan(0);
  });
});

describe('keepHighest', () => {
  test('a lower reading never replaces a higher one', () => {
    expect(keepHighest(90, 60)).toBe(90);
    expect(keepHighest(60, 90)).toBe(90);
  });
});

describe('the summary progress hook', () => {
  const view = require('node:fs').readFileSync('src/components/shared/summary-view.tsx', 'utf8') as string;

  test('it drives the bar from the monotonic curve, not the old shrinking estimate', () => {
    expect(view).toContain('progressPercent(elapsed, estimatedDurationMs)');
    expect(view).not.toContain('dynamicEstimate');
  });

  test('it keeps the highest reading so a re-render cannot move the bar back', () => {
    expect(view).toContain('keepHighest(highWaterRef.current');
  });
});

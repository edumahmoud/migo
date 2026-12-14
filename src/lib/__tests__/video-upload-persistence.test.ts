import { describe, test, expect } from 'bun:test';
import { rateAndEta } from '../video-upload-persistence';

const MB = 1024 * 1024;

describe('upload speed and time left', () => {
  test('no previous sample gives no speed', () => {
    expect(rateAndEta(null, 10 * MB, 1000, 100 * MB)).toEqual({ bytesPerSecond: 0, etaSeconds: null });
  });

  test('speed is bytes over elapsed time, and the time left follows from the remainder', () => {
    // 10 MB in 2 seconds = 5 MB/s; 90 MB left = 18 seconds.
    const { bytesPerSecond, etaSeconds } = rateAndEta({ bytes: 0, at: 0 }, 10 * MB, 2000, 100 * MB);
    expect(bytesPerSecond).toBeCloseTo(5 * MB, 0);
    expect(etaSeconds).toBe(18);
  });

  test('a sample at the same instant, or going backwards, reports nothing rather than infinity', () => {
    expect(rateAndEta({ bytes: 5 * MB, at: 1000 }, 5 * MB, 1000, 100 * MB).bytesPerSecond).toBe(0);
    expect(rateAndEta({ bytes: 5 * MB, at: 2000 }, 5 * MB, 1000, 100 * MB).bytesPerSecond).toBe(0);
  });

  test('the last chunk finishes with no time left', () => {
    const { etaSeconds } = rateAndEta({ bytes: 95 * MB, at: 0 }, 100 * MB, 1000, 100 * MB);
    expect(etaSeconds).toBe(0);
  });
});

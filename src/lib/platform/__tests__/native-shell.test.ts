import { afterEach, describe, expect, it } from 'bun:test';
import { isNativeApp } from '../native-shell';

type Win = { Capacitor?: { isNativePlatform?: () => boolean }; navigator: { userAgent: string } };

const g = globalThis as unknown as { window?: Win };
const original = g.window;

afterEach(() => {
  if (original === undefined) delete g.window;
  else g.window = original;
});

function stubWindow(cap: Win['Capacitor'], userAgent: string) {
  g.window = { Capacitor: cap, navigator: { userAgent } };
}

describe('isNativeApp', () => {
  it('is false during SSR (no window)', () => {
    delete g.window;
    expect(isNativeApp()).toBe(false);
  });

  it('is true when the Capacitor bridge reports a native platform', () => {
    stubWindow({ isNativePlatform: () => true }, 'Mozilla/5.0 Chrome/120');
    expect(isNativeApp()).toBe(true);
  });

  it('falls back to the app user agent when the bridge is absent', () => {
    stubWindow(undefined, 'Mozilla/5.0 (Linux; Android 14) AttenDoApp/2.3');
    expect(isNativeApp()).toBe(true);
  });

  it('is false in a plain mobile browser, so the hosted redirect stays', () => {
    stubWindow({ isNativePlatform: () => false }, 'Mozilla/5.0 (Linux; Android 14) Chrome/120 Mobile');
    expect(isNativeApp()).toBe(false);
  });

  it('survives a bridge that throws', () => {
    stubWindow({ isNativePlatform: () => { throw new Error('bridge'); } }, 'Mozilla/5.0 Chrome/120');
    expect(isNativeApp()).toBe(false);
  });
});

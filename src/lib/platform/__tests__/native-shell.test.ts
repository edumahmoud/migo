import { afterEach, describe, expect, it } from 'bun:test';
import { isNativeApp, openExternal } from '../native-shell';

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

describe('openExternal', () => {
  it('refuses an empty url', () => {
    stubWindow({ isNativePlatform: () => true }, 'AttenDoApp/2.3');
    expect(openExternal('')).toBe(false);
  });

  it('navigates the page itself inside the app, so the payment never leaves the WebView', () => {
    const opened: string[] = [];
    const w = {
      Capacitor: { isNativePlatform: () => true },
      navigator: { userAgent: 'AttenDoApp/2.3' },
      location: { href: 'https://lms-attendo.vercel.app/dashboard' },
      open: (u: string) => { opened.push(u); return {}; },
    };
    g.window = w as unknown as Win;
    expect(openExternal('https://accept.paymob.com/wallet/approve')).toBe(true);
    expect(w.location.href).toBe('https://accept.paymob.com/wallet/approve');
    // The system browser is never asked to take over from inside the app.
    expect(opened).toEqual([]);
  });

  it('opens a new tab on the web and reports a blocked popup', () => {
    const w = {
      navigator: { userAgent: 'Mozilla/5.0 Chrome/120' },
      location: { href: 'https://lms-attendo.vercel.app/dashboard' },
      open: (_u: string) => ({}) as unknown,
    };
    g.window = w as unknown as Win;
    expect(openExternal('https://accept.paymob.com/wallet/approve')).toBe(true);
    expect(w.location.href).toBe('https://lms-attendo.vercel.app/dashboard');

    const blocked = {
      navigator: { userAgent: 'Mozilla/5.0 Chrome/120' },
      location: { href: 'https://lms-attendo.vercel.app/dashboard' },
      open: (_u: string) => null,
    };
    g.window = blocked as unknown as Win;
    expect(openExternal('https://accept.paymob.com/wallet/approve')).toBe(false);
  });
});

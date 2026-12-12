import { afterEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { isNativeApp } from '@/lib/platform/native-shell';

const component = readFileSync('src/components/auth/app-download-link.tsx', 'utf8');
type TestWindow = {
  navigator: { userAgent: string; standalone?: boolean };
  Capacitor?: { isNativePlatform: () => boolean };
  matchMedia: (query: string) => { matches: boolean };
};
const globals = globalThis as unknown as { window?: TestWindow };
const original = globals.window;
afterEach(() => {
  if (original === undefined) delete globals.window;
  else globals.window = original;
});

const webWindow = (standalone: boolean): TestWindow => ({
  navigator: { userAgent: 'Mozilla/5.0 (Linux; Android 14) Chrome/120 Mobile', standalone },
  matchMedia: (query) => ({ matches: standalone && query === '(display-mode: standalone)' }),
});

describe('login app download link', () => {
  test('uses the shared native-shell detector to hide the entire prompt', () => {
    expect(component).toContain('useSyncExternalStore(subscribeToHost, isNativeApp, hideUntilHydrated)');
    expect(component).toContain('if (hideDownloadLink) return null;');
    expect(component).toContain('href="/download/apk?src=site"');
  });

  test('the Capacitor shell is native', () => {
    globals.window = { ...webWindow(false), Capacitor: { isNativePlatform: () => true } };
    expect(isNativeApp()).toBe(true);
  });

  test('a normal browser and a standalone PWA both remain web surfaces', () => {
    for (const standalone of [false, true]) {
      globals.window = webWindow(standalone);
      expect(globals.window.matchMedia('(display-mode: standalone)').matches).toBe(standalone);
      expect(isNativeApp()).toBe(false);
    }
  });
});

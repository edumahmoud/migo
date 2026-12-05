import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { downloadFile, isNativeApp, saveWithNativeBridge } from '../native-download';

type Win = Record<string, unknown>;

const setWindow = (value: Win | undefined) => {
  if (value === undefined) delete (globalThis as Win).window;
  else (globalThis as Win).window = value;
};

const setNavigator = (value: unknown) => {
  Object.defineProperty(globalThis, 'navigator', { value, configurable: true, writable: true });
};

const blob = () => new Blob([new Uint8Array([1, 2, 3])], { type: 'text/csv' });

const nativeWindow = (bridge: unknown) => ({ Capacitor: { isNativePlatform: () => true }, AttendoNative: bridge });

beforeEach(() => {
  setWindow(undefined);
  setNavigator({});
});

afterEach(() => {
  setWindow(undefined);
  setNavigator({});
});

describe('native download', () => {
  it('is not native without a Capacitor bridge', () => {
    expect(isNativeApp()).toBe(false);
    setWindow({});
    expect(isNativeApp()).toBe(false);
    setWindow(nativeWindow(undefined));
    expect(isNativeApp()).toBe(true);
  });

  it('has no native route when the app exposes no file bridge', async () => {
    setWindow(nativeWindow(undefined));
    expect(await saveWithNativeBridge(blob(), 'a.csv', 'text/csv')).toBeNull();
  });

  it('hands the bytes to saveFileResult and reports saved', async () => {
    const calls: Array<[string, string, string]> = [];
    setWindow(nativeWindow({
      saveFileResult: (b64: string, name: string, mime: string) => {
        calls.push([b64, name, mime]);
        return JSON.stringify({ ok: true, where: 'Downloads' });
      },
    }));
    expect(await saveWithNativeBridge(blob(), 'teacher-statement-2026-12.csv', 'text/csv')).toBe('saved');
    expect(calls).toHaveLength(1);
    expect(calls[0][1]).toBe('teacher-statement-2026-12.csv');
    expect(calls[0][2]).toBe('text/csv');
    expect(calls[0][0]).toBe(btoa(String.fromCharCode(1, 2, 3)));
  });

  it('falls back to the legacy saveFile boolean', async () => {
    setWindow(nativeWindow({ saveFile: () => true }));
    expect(await saveWithNativeBridge(blob(), 'a.xlsx', 'application/x-xlsx')).toBe('saved');
  });

  it('shares when saving is refused', async () => {
    setWindow(nativeWindow({
      saveFileResult: () => JSON.stringify({ ok: false, error: 'denied' }),
      shareFileResult: () => JSON.stringify({ ok: true }),
    }));
    expect(await saveWithNativeBridge(blob(), 'a.pdf', 'application/pdf')).toBe('shared');
  });

  it('downloadFile saves through the app when the bridge is there', async () => {
    setWindow(nativeWindow({ saveFile: () => true }));
    expect(await downloadFile(blob(), 'a.csv', 'text/csv')).toBe('saved');
  });

  it('downloadFile says unsupported in an app build without the bridge', async () => {
    setWindow(nativeWindow(undefined));
    expect(await downloadFile(blob(), 'a.csv', 'text/csv')).toBe('unsupported');
  });

  it('downloadFile downloads with an anchor in a browser', async () => {
    const clicked: string[] = [];
    setWindow({});
    (globalThis as Win).document = {
      createElement: () => ({ set href(v: string) { clicked.push(v); }, click: () => clicked.push('click'), remove: () => undefined }),
      body: { appendChild: () => undefined },
    };
    const result = await downloadFile(blob(), 'a.csv', 'text/csv');
    expect(result).toBe('browser');
    expect(clicked).toContain('click');
    delete (globalThis as Win).document;
  });
});

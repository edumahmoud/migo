import { describe, expect, it } from 'bun:test';
import { callNative, hasNativeBridge, hasNativeListener, nativeGet, nativeValue } from '../native-bridge';

type Win = Record<string, unknown>;

/** Stand-in for the AttendoBridge object the app injects through the WebMessageListener. */
const handlers: Array<(e: { data: string }) => void> = [];
const listener = {
  postMessage(data: string) {
    const msg = JSON.parse(data) as { id: string; method: string };
    if (msg.method === 'silent') return; // the app never answers
    const result = msg.method === 'getFcmToken' ? 'chan-token' : 'yes';
    const reply = JSON.stringify({ id: msg.id, ok: true, result });
    setTimeout(() => handlers.forEach((h) => h({ data: reply })), 0);
  },
  addEventListener(_t: 'message', cb: (e: { data: string }) => void) {
    handlers.push(cb);
  },
};

const setWindow = (value: Win) => {
  (globalThis as Win).window = value;
};

describe('native bridge channel', () => {
  it('reports no bridge in a plain browser', () => {
    setWindow({});
    expect(hasNativeListener()).toBe(false);
    expect(hasNativeBridge()).toBe(false);
  });

  it('uses the old injected object when the app has no listener', async () => {
    setWindow({ AttendoNative: { getFcmToken: () => 'legacy-token' } });
    expect(hasNativeListener()).toBe(false);
    expect(hasNativeBridge()).toBe(true);
    // Synchronous on purpose: another test file may swap window while a test awaits.
    expect(nativeValue('AttendoNative', 'getFcmToken', () => 'legacy-token')).toBe('legacy-token');
  });

  it('prefers the listener channel and answers through it', async () => {
    setWindow({ AttendoBridge: listener, AttendoNative: { getFcmToken: () => 'legacy-token' } });
    expect(hasNativeListener()).toBe(true);
    expect(await callNative<string>('AttendoNative', 'getFcmToken')).toBe('chan-token');
    expect(await nativeGet('AttendoNative', 'getFcmToken')).toBe('chan-token');
  });

  it('fills the synchronous cache from the listener', async () => {
    setWindow({ AttendoBridge: listener, AttendoNative: { getFcmToken: () => 'legacy-token' } });
    // The first synchronous read can still land before the listener has answered.
    nativeValue('AttendoNative', 'getFcmToken', () => 'legacy-token');
    await new Promise((r) => setTimeout(r, 30));
    expect(nativeValue('AttendoNative', 'getFcmToken', () => 'legacy-token')).toBe('chan-token');
  });

  it('resolves undefined instead of hanging when the app never answers', async () => {
    setWindow({ AttendoBridge: listener, AttendoNative: {} });
    expect(await callNative<string>('AttendoNative', 'silent', [], 20)).toBeUndefined();
  });
});

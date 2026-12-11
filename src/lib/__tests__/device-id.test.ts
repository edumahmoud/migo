import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { ensureDeviceId } from '@/lib/device-id';

const jar = new Map<string, string>();

const fakeDocument = {
  get cookie() {
    return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  },
  set cookie(value: string) {
    const pair = value.split(';')[0];
    const eq = pair.indexOf('=');
    jar.set(pair.slice(0, eq), pair.slice(eq + 1));
  },
};

const g = globalThis as unknown as { document?: unknown; window?: Record<string, unknown> };

beforeEach(() => {
  jar.clear();
  g.document = fakeDocument;
  g.window = {};
});

afterEach(() => {
  delete g.document;
  delete g.window;
});

describe('ensureDeviceId', () => {
  it('creates one id and keeps it across calls', () => {
    const first = ensureDeviceId();
    const second = ensureDeviceId();
    expect(first).not.toBe('');
    expect(second).toBe(first);
    expect(jar.get('attendo_did')).toBe(first);
  });

  it('marks a browser request as web', () => {
    ensureDeviceId();
    expect(jar.get('attendo_client')).toBe('web');
  });

  it('uses the app hardware id inside the app, so one phone is one device', () => {
    g.window = { AttendoNative: { getDeviceId: () => 'android-abc-123' } };
    expect(ensureDeviceId()).toBe('android-abc-123');
    expect(jar.get('attendo_did')).toBe('android-abc-123');
  });

  it('replaces an older random cookie with the hardware id in the app', () => {
    jar.set('attendo_did', 'old-random-id');
    g.window = { AttendoNative: { getDeviceId: () => 'android-abc-123' } };
    expect(ensureDeviceId()).toBe('android-abc-123');
    expect(jar.get('attendo_did')).toBe('android-abc-123');
  });

  it('falls back to the cookie when the app reports nothing', () => {
    jar.set('attendo_did', 'kept-id');
    g.window = { AttendoNative: { getDeviceId: () => '' } };
    expect(ensureDeviceId()).toBe('kept-id');
  });

  it('returns nothing when there is no document (server render)', () => {
    delete g.document;
    expect(ensureDeviceId()).toBe('');
  });
});

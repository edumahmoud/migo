import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { endThisSessionFirst } from '@/lib/session-end';

const calls: Array<{ url: string; init?: RequestInit }> = [];
const realFetch = globalThis.fetch;

const client = (token?: string) => ({
  auth: { getSession: async () => ({ data: { session: token ? { access_token: token } : null } }) },
});

beforeEach(() => {
  calls.length = 0;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    return { ok: true } as Response;
  }) as unknown as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

describe('endThisSessionFirst', () => {
  it('posts the access token to the session-end route', async () => {
    expect(await endThisSessionFirst(client('tok-1'))).toBe(true);
    expect(calls.length).toBe(1);
    expect(calls[0].url).toBe('/api/auth/session/end');
    expect((calls[0].init?.headers as Record<string, string>).Authorization).toBe('Bearer tok-1');
  });

  it('does nothing when there is no session', async () => {
    expect(await endThisSessionFirst(client())).toBe(false);
    expect(calls.length).toBe(0);
  });

  it('never throws — the global sign-out that follows must still run', async () => {
    globalThis.fetch = (async () => { throw new Error('offline'); }) as unknown as typeof fetch;
    expect(await endThisSessionFirst(client('tok-1'))).toBe(false);
  });
});

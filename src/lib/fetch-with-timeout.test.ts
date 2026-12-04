import { describe, expect, it, mock, afterEach } from 'bun:test';
import { fetchWithTimeout, isRetryableStatus, RETRY_DELAYS_MS } from './fetch-with-timeout';

const realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
});

describe('isRetryableStatus', () => {
  it('retries session/gateway answers', () => {
    for (const s of [0, 401, 403, 408, 425, 429, 500, 502, 503]) expect(isRetryableStatus(s)).toBe(true);
  });

  it('does not retry definitive answers', () => {
    for (const s of [200, 400, 404, 409, 422]) expect(isRetryableStatus(s)).toBe(false);
  });
});

describe('RETRY_DELAYS_MS', () => {
  it('waits longer than the 10s server-side role cache in total', () => {
    const total = RETRY_DELAYS_MS.reduce((a, b) => a + b, 0);
    expect(total).toBeGreaterThan(10_000);
  });
});

describe('fetchWithTimeout', () => {
  it('returns the response when the request finishes in time', async () => {
    globalThis.fetch = mock(async () => new Response('{"success":true}', { status: 200 })) as unknown as typeof fetch;
    const res = await fetchWithTimeout('/api/x', {}, 1000);
    expect(res.status).toBe(200);
  });

  it('aborts and throws when the request stalls', async () => {
    globalThis.fetch = ((_input: string, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      })) as unknown as typeof fetch;
    await expect(fetchWithTimeout('/api/x', {}, 20)).rejects.toThrow('aborted');
  });
});

import { describe, expect, it, mock, beforeEach } from 'bun:test';

// Every number in the downloads section follows the chosen period; days=0 is the only way to ask
// for the since-start figure, so a period card can never quietly show an all-time number.
type Q = { table: string; filters: Record<string, unknown> };
let queries: Q[] = [];

mock.module('@/lib/supabase-server', () => ({
  supabaseServer: {
    from: (table: string) => {
      const q: Q = { table, filters: {} };
      queries.push(q);
      const chain: Record<string, unknown> = {};
      const self = () => chain;
      chain.select = self;
      chain.eq = (col: string, v: unknown) => { q.filters[col] = v; return chain; };
      chain.gte = (col: string, v: unknown) => { q.filters['gte:' + col] = v; return chain; };
      chain.order = self;
      chain.limit = self;
      chain.in = self;
      chain.then = (res: (v: unknown) => unknown) => Promise.resolve(res({ data: [], count: 0, error: null })).then(res);
      return chain;
    },
  },
}));

mock.module('@/lib/auth-helpers', async () => {
  const actual = await import('@/lib/auth-helpers');
  return {
    ...actual,
    requireAdmin: async () => ({ success: true, user: { id: 'admin-1' } }),
    authErrorResponse: () => new Response('{}', { status: 401 }),
  };
});

import { GET } from '@/app/api/admin/downloads/route';

const call = async (query: string) => {
  const res = await GET({ url: 'https://app/api/admin/downloads' + query, headers: new Headers() } as unknown as Parameters<typeof GET>[0]);
  return (await res.json()) as Record<string, unknown>;
};

describe('downloads counters and the chosen period', () => {
  beforeEach(() => { queries = []; });

  it('bounds the period counts by the requested window', async () => {
    const body = await call('?days=7');
    expect(body.days).toBe(7);
    const period = body.period as { apkClicks: number; devicesOpened: number; pwaInstalls: number };
    expect(period.apkClicks).toBe(0);
    // the period reads must carry a lower bound; the all-time reads must not
    const bounded = queries.filter((q) => Object.keys(q.filters).some((k) => k.startsWith('gte:created_at') || k.startsWith('gte:last_seen') || k.startsWith('gte:first_seen')));
    expect(bounded.length).toBeGreaterThan(0);
    // the period APK read is the counted one: site button, Android browser, inside the window
    const apkPeriod = queries.find((q) => q.table === 'download_events' && q.filters['gte:created_at'] && q.filters.kind === 'apk' && q.filters.source === 'site');
    expect(apkPeriod).toBeTruthy();
    expect(apkPeriod?.filters.os).toBe('Android');
  });

  it('treats days=0 as since the start: the period figures are the all-time ones, with no extra windowed reads', async () => {
    const body = await call('?days=0');
    expect(body.days).toBe(0);
    const period = body.period as { apkClicks: number };
    const apk = body.apk as { clicks: number };
    expect(period.apkClicks).toBe(apk.clicks);
    const windowed = queries.filter((q) => q.filters['gte:first_seen']).length;
    expect(windowed).toBe(0);
  });

  it('defaults to 30 days when no period is given', async () => {
    const body = await call('');
    expect(body.days).toBe(30);
  });
});

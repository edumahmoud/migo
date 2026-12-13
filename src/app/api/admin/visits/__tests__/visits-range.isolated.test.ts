// =====================================================
// One selection moves the whole section.
//
// The chart, the top countries and the top cities all come out of the same two
// instants, so a range the admin picks has to reach every one of them. This pins
// the bounds the route hands to the database, not the drawing.
// =====================================================

import { describe, it, expect, mock, beforeEach } from 'bun:test';

type RpcCall = { name: string; args: Record<string, string> };
let rpcCalls: RpcCall[] = [];
let countWindows: Array<{ from?: string; to?: string }> = [];

mock.module('@/lib/supabase-server', () => ({
  supabaseServer: {
    rpc: async (name: string, args: Record<string, string>) => {
      rpcCalls.push({ name, args });
      return { data: name.includes('series') ? [] : null, error: null };
    },
    from: () => {
      const chain: Record<string, unknown> = {};
      const self = () => chain;
      const window: { from?: string; to?: string } = {};
      chain.select = self;
      chain.eq = self;
      chain.gte = (_col: string, value: string) => { window.from = value; return chain; };
      chain.lt = (_col: string, value: string) => { window.to = value; return chain; };
      chain.then = (res: (v: unknown) => unknown) => {
        countWindows.push({ ...window });
        return Promise.resolve(res({ count: 0, data: [], error: null })).then(res);
      };
      return chain;
    },
  },
}));

mock.module('@/lib/auth-helpers', async () => {
  const actual = await import('@/lib/auth-helpers');
  return {
    ...actual,
    requireAdmin: async () => ({ success: true, user: { id: 'admin-1', app_metadata: {} }, role: 'admin' }),
    authErrorResponse: () => new Response('{}', { status: 401 }),
  };
});

mock.module('@/lib/github-downloads', () => ({
  getDownloadStats: async () => ({ total: 0, latest_version: null, latest_downloads: 0 }),
}));

import { GET } from '@/app/api/admin/visits/route';

async function call(query: string) {
  const res = await GET({ url: `https://lms-attendo.vercel.app/api/admin/visits?${query}`, headers: new Headers() } as unknown as Parameters<typeof GET>[0]);
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

const boundsOf = (name: string) => rpcCalls.find((c) => c.name === name)?.args;

describe('the visits window reaches every list in the section', () => {
  beforeEach(() => { rpcCalls = []; countWindows = []; });

  it('gives the chart and the place lists the same custom range', async () => {
    const { status, body } = await call('period=custom&from=2026-12-01&to=2026-12-03');
    expect(status).toBe(200);

    const summary = boundsOf('visits_summary');
    const series = boundsOf('visits_series');
    const split = boundsOf('visits_series_split');
    // 1 December 00:00 Cairo through 4 December 00:00 Cairo: the third is counted whole.
    expect(summary?.p_since).toBe('2026-11-30T22:00:00.000Z');
    expect(summary?.p_until).toBe('2026-12-03T22:00:00.000Z');
    expect(series?.p_since).toBe(summary?.p_since);
    expect(series?.p_until).toBe(summary?.p_until);
    expect(split?.p_since).toBe(summary?.p_since);
    expect(split?.p_until).toBe(summary?.p_until);

    // The screen is told which range it is showing, so the place cards can say it too.
    expect(body.range_from).toBe('2026-12-01');
    expect(body.range_to).toBe('2026-12-03');
  });

  it('compares the place lists against a window of exactly the same length', async () => {
    await call('period=custom&from=2026-12-01&to=2026-12-03');
    const summaryCalls = rpcCalls.filter((c) => c.name === 'visits_summary');
    expect(summaryCalls.length).toBe(2);
    const current = summaryCalls[0].args;
    const previous = summaryCalls[1].args;
    const length = Date.parse(current.p_until) - Date.parse(current.p_since);
    expect(Date.parse(current.p_since) - Date.parse(previous.p_until)).toBe(0);
    expect(Date.parse(previous.p_until) - Date.parse(previous.p_since)).toBe(length);
  });

  it('counts the downloads over the same window as the lists', async () => {
    await call('period=custom&from=2026-12-01&to=2026-12-03');
    // Three download counts share one window each: the selected range, the equal-length
    // window before it, and the all-time count which has no lower bound at all.
    const froms = countWindows.map((w) => w.from);
    // The selected window counts from its own start with no upper bound (it runs to now)...
    expect(froms).toContain('2026-11-30T22:00:00.000Z');
    // ...the previous window ends exactly where the selected one starts...
    const previous = countWindows.find((w) => w.from && Date.parse(w.from) < Date.parse('2026-11-30T22:00:00.000Z'));
    expect(previous?.to).toBe('2026-11-30T22:00:00.000Z');
    // ...and the all-time count has no lower bound at all.
    expect(froms).toContain(undefined);
  });

  it('falls back to the last seven days when the range is unusable, and still moves everything together', async () => {
    const { status, body } = await call('period=custom&from=2026-12-05&to=2026-12-01');
    expect(status).toBe(200);
    const summary = boundsOf('visits_summary');
    const series = boundsOf('visits_series');
    expect(series?.p_since).toBe(summary?.p_since);
    expect(Date.parse(String(summary?.p_until)) - Date.parse(String(summary?.p_since))).toBeGreaterThan(6 * 86_400_000);
    expect(body.range_from).toBeTruthy();
  });
});

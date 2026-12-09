import { withGetSupabaseServerClient } from '@/lib/__tests__/supabase-server-mock';
import { describe, it, expect, mock, beforeEach } from 'bun:test';

const state = { count: 0, error: null as null | { message: string }, alerts: [] as string[] };

mock.module('@/lib/supabase-server', () => withGetSupabaseServerClient(({
  supabaseServer: {
    from: () => ({
      select: () => ({ gte: async () => ({ count: state.count, error: state.error }) }),
    }),
  },
})));
mock.module('@/lib/ops-alert', () => ({
  raiseOpsAlert: async (_cat: string, _key: string, msg: string) => { state.alerts.push(msg); return true; },
}));

const { GET } = await import('../route');

beforeEach(() => {
  state.count = 0;
  state.error = null;
  state.alerts = [];
});

describe('GET /api/cron/signup-burst-check', () => {
  it('stays quiet below the burst threshold', async () => {
    state.count = 14;
    const res = await GET();
    expect(res.status).toBe(200);
    expect(state.alerts.length).toBe(0);
  });
  it('raises a security ops alert on a signup burst', async () => {
    state.count = 20;
    const res = await GET();
    expect(res.status).toBe(200);
    expect(state.alerts.length).toBe(1);
    expect(state.alerts[0]).toContain('20');
  });
  it('never fails outward when the count query errors', async () => {
    state.error = { message: 'db down' };
    const res = await GET();
    expect(res.status).toBe(200);
    expect(state.alerts.length).toBe(0);
  });
});

import { beforeEach, describe, expect, mock, test } from 'bun:test';
import { NextRequest } from 'next/server';
import * as __realAuthHelpers from '@/lib/auth-helpers';

const state: { row: Record<string, unknown> | null; consumed: boolean; sessions: unknown[] } = {
  row: null, consumed: true, sessions: [],
};

mock.module('@/lib/rate-limit-server', () => ({ checkRateLimitDistributed: async () => ({ allowed: true, retryAfterMs: 0 }) }));
mock.module('@/lib/auth-helpers', () => ({
  ...__realAuthHelpers,
  authenticateRequest: async () => ({ success: true, user: { id: 'u1' } }),
  authErrorResponse: () => new Response('no', { status: 401 }),
}));
mock.module('@/lib/mfa-server', () => ({ getRequestSessionId: async () => 'sid-1' }));
mock.module('@/lib/supabase-server', () => ({
  supabaseServer: {
    from: () => ({
      select: () => ({
        eq: () => ({
          eq: () => ({
            eq: () => ({
              eq: () => ({ maybeSingle: async () => ({ data: state.row }) }),
            }),
          }),
        }),
      }),
      upsert: async (row: unknown) => { state.sessions.push(row); return { error: null }; },
    }),
    rpc: async () => ({ data: state.consumed ? 'ok' : null }),
  },
}));

const { POST } = await import('@/app/api/auth/2fa/otp-login/route');
const call = (body: Record<string, unknown>) =>
  POST(new NextRequest('https://example.test/api/auth/2fa/otp-login', {
    method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' },
  }));

describe('the second factor stays required', () => {
  beforeEach(() => { state.row = null; state.consumed = true; state.sessions = []; });

  test('a session with no proof at all is refused', async () => {
    expect((await call({})).status).toBe(400);
    expect(state.sessions).toHaveLength(0);
  });

  test('an unknown or expired proof is refused and no session is marked verified', async () => {
    state.row = null;
    expect((await call({ proof: 'not-a-real-proof' })).status).toBe(401);
    expect(state.sessions).toHaveLength(0);
  });

  test('a proof already used once cannot mark a second session', async () => {
    state.row = { id: 'p1', expires_at: new Date(Date.now() + 60_000).toISOString() };
    state.consumed = false;
    expect((await call({ proof: 'replayed' })).status).toBe(400);
    expect(state.sessions).toHaveLength(0);
  });
});

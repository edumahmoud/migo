import { describe, it, expect, mock, beforeEach } from 'bun:test';
import type { NextRequest } from 'next/server';

type Outcome =
  | 'same' | 'registered' | 'replaced' | 'takeover'
  | 'conflict-logged' | 'refused' | 'revoked';

const db = {
  policy: { enforcement: 'log', max_active_sessions: 1, stale_after_minutes: 60 } as
    | { enforcement: string; max_active_sessions: number; stale_after_minutes: number }
    | null,
  policyError: null as null | { message: string },
  outcome: 'same' as Outcome,
  rpcError: null as null | { message: string },
  rpcCalls: [] as Array<{ name: string; args: Record<string, unknown> }>,
  endResult: true as boolean,
};

// Keep the real module's other exports: mock.module is process-wide in bun, and a
// partial replacement breaks every other test that imports this module.
const actualSupabaseServer = await import('@/lib/supabase-server');

mock.module('@/lib/supabase-server', () => ({
  ...actualSupabaseServer,
  supabaseServer: {
    from: () => ({
      select: () => ({
        maybeSingle: async () => ({ data: db.policy, error: db.policyError }),
      }),
    }),
    rpc: async (name: string, args: Record<string, unknown>) => {
      db.rpcCalls.push({ name, args });
      if (db.rpcError) return { data: null, error: db.rpcError };
      if (name === 'session_end') return { data: db.endResult, error: null };
      if (name === 'session_revoke_others') return { data: 3, error: null };
      return { data: { outcome: db.outcome }, error: null };
    },
  },
}));

const actualAuditContext = await import('@/lib/audit-context');

mock.module('@/lib/audit-context', () => ({
  ...actualAuditContext,
  describeRequestDevice: () => ({
    client: 'web',
    os: 'Android',
    browser: 'Chrome',
    deviceId: 'dev-1',
    userAgent: 'UA/1',
    ip: '1.2.3.4',
  }),
}));

const {
  getSessionPolicy,
  forgetSessionPolicy,
  checkRequestSession,
  endRequestSession,
  revokeOtherSessions,
  forgetSessionCheck,
} = await import('@/lib/session-registry');

const b64url = (value: unknown) =>
  Buffer.from(JSON.stringify(value), 'utf8').toString('base64')
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

const token = (sessionId: string | null) =>
  `${b64url({ alg: 'HS256' })}.${b64url(sessionId ? { session_id: sessionId, iat: 1765000000 } : { iat: 1765000000 })}.sig`;

const request = (sessionId: string | null) =>
  ({
    headers: new Headers({ authorization: `Bearer ${token(sessionId)}` }),
    cookies: { getAll: () => [] },
  }) as unknown as NextRequest;

beforeEach(() => {
  db.policy = { enforcement: 'log', max_active_sessions: 1, stale_after_minutes: 60 };
  db.policyError = null;
  db.outcome = 'same';
  db.rpcError = null;
  db.rpcCalls = [];
  db.endResult = true;
  forgetSessionPolicy();
  for (const id of ['sess-1', 'sess-2', 'sess-3']) forgetSessionCheck(id);
});

describe('getSessionPolicy', () => {
  it('reads the row and defaults to log, not enforce', async () => {
    const policy = await getSessionPolicy();
    expect(policy).toEqual({ enforcement: 'log', maxActiveSessions: 1, staleAfterMinutes: 60 });
  });

  it('falls back to the safe defaults when the row cannot be read', async () => {
    db.policy = null;
    db.policyError = { message: 'boom' };
    const policy = await getSessionPolicy();
    expect(policy.enforcement).toBe('log');
  });

  it('treats an unrecognised enforcement value as log', async () => {
    db.policy = { enforcement: 'whatever', max_active_sessions: 1, stale_after_minutes: 60 };
    expect((await getSessionPolicy()).enforcement).toBe('log');
  });

  it('caches the row for a minute instead of reading it per request', async () => {
    await getSessionPolicy();
    await getSessionPolicy();
    expect(db.rpcCalls.length).toBe(0);
  });
});

describe('checkRequestSession', () => {
  it('allows the same session twice — a refresh or a second tab is not a conflict', async () => {
    db.outcome = 'same';
    const first = await checkRequestSession(request('sess-1'), 'u1');
    const second = await checkRequestSession(request('sess-1'), 'u1');
    expect(first.verdict).toBe('allow');
    expect(second.verdict).toBe('allow');
    // The second call is answered from the per-session cache, not a new round-trip.
    expect(db.rpcCalls.filter((c) => c.name === 'session_register').length).toBe(1);
  });

  it('lets a second device in but records it while the policy is log-only', async () => {
    db.outcome = 'conflict-logged';
    const result = await checkRequestSession(request('sess-2'), 'u1');
    expect(result.verdict).toBe('allow-and-log');
    expect(result.outcome).toBe('conflict-logged');
    expect(result.mode).toBe('log');
  });

  it('refuses a second device once the policy enforces', async () => {
    db.policy = { enforcement: 'enforce', max_active_sessions: 1, stale_after_minutes: 60 };
    forgetSessionPolicy();
    db.outcome = 'refused';
    const result = await checkRequestSession(request('sess-2'), 'u1');
    expect(result.verdict).toBe('refuse');
    expect(result.mode).toBe('enforce');
  });

  it('allows a revoked session in log mode and refuses it in enforce mode', async () => {
    db.outcome = 'revoked';
    expect((await checkRequestSession(request('sess-2'), 'u1')).verdict).toBe('allow-and-log');
    forgetSessionCheck('sess-2');
    db.policy = { enforcement: 'enforce', max_active_sessions: 1, stale_after_minutes: 60 };
    forgetSessionPolicy();
    expect((await checkRequestSession(request('sess-2'), 'u1')).verdict).toBe('refuse');
  });

  it('fails open when the database errors', async () => {
    db.rpcError = { message: 'connection reset' };
    const result = await checkRequestSession(request('sess-3'), 'u1');
    expect(result.verdict).toBe('allow');
    expect(result.outcome).toBeNull();
  });

  it('does no work at all when the policy is off', async () => {
    db.policy = { enforcement: 'off', max_active_sessions: 1, stale_after_minutes: 60 };
    forgetSessionPolicy();
    const result = await checkRequestSession(request('sess-1'), 'u1');
    expect(result.verdict).toBe('allow');
    expect(result.mode).toBe('off');
    expect(db.rpcCalls.length).toBe(0);
  });

  it('has no opinion about a token that carries no session id', async () => {
    const result = await checkRequestSession(request(null), 'u1');
    expect(result.verdict).toBe('allow');
    expect(result.outcome).toBeNull();
    expect(db.rpcCalls.length).toBe(0);
  });
});

describe('endRequestSession', () => {
  it('ends the session behind the request', async () => {
    expect(await endRequestSession(request('sess-1'), 'u1')).toBe(true);
    expect(db.rpcCalls[0]).toEqual({
      name: 'session_end',
      args: { p_user: 'u1', p_session: 'sess-1', p_reason: 'signout' },
    });
  });

  it('reports a failure without throwing', async () => {
    db.rpcError = { message: 'nope' };
    expect(await endRequestSession(request('sess-1'), 'u1')).toBe(false);
  });

  it('cannot end a session it cannot identify', async () => {
    expect(await endRequestSession(request(null), 'u1')).toBe(false);
    expect(db.rpcCalls.length).toBe(0);
  });
});

describe('revokeOtherSessions', () => {
  it('keeps the calling session and returns how many were ended', async () => {
    expect(await revokeOtherSessions(request('sess-1'), 'u1')).toBe(3);
    expect(db.rpcCalls[0].args).toEqual({
      p_user: 'u1', p_keep_session: 'sess-1', p_reason: 'revoked-by-user',
    });
  });

  it('reports zero on a database error instead of throwing', async () => {
    db.rpcError = { message: 'nope' };
    expect(await revokeOtherSessions(request('sess-1'), 'u1')).toBe(0);
  });
});

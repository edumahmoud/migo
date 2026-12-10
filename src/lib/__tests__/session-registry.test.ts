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
  sessionRows: [] as Array<Record<string, unknown>>,
  listError: null as null | { message: string },
  deviceOutcome: 'same' as string,
};

// Keep the real module's other exports: mock.module is process-wide in bun, and a
// partial replacement breaks every other test that imports this module.
const actualSupabaseServer = await import('@/lib/supabase-server');

mock.module('@/lib/supabase-server', () => ({
  ...actualSupabaseServer,
  supabaseServer: {
    from: (table: string) => {
      if (table === 'session_policy') {
        return { select: () => ({ maybeSingle: async () => ({ data: db.policy, error: db.policyError }) }) };
      }
      // The devices screen's list query: every builder step is a no-op that returns
      // the chain, and the terminal `limit` answers.
      const chain = {
        select: () => chain,
        eq: () => chain,
        not: () => chain,
        order: () => chain,
        limit: async () => ({ data: db.sessionRows, error: db.listError }),
      };
      return chain;
    },
    rpc: async (name: string, args: Record<string, unknown>) => {
      db.rpcCalls.push({ name, args });
      if (db.rpcError) return { data: null, error: db.rpcError };
      if (name === 'device_claim') return { data: { outcome: db.deviceOutcome }, error: null };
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
  listRequestSessions,
  revokeSessionById,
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
  db.sessionRows = [];
  db.listError = null;
  db.deviceOutcome = 'same';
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

describe('the devices screen', () => {
  it('lists the account sessions and marks the one asking', async () => {
    db.sessionRows = [
      {
        id: 'row-1', supabase_session_id: 'sess-1', label: 'متصفح · Android', device_id: 'dev-1',
        user_agent: 'UA/1', ip_address: '1.2.3.4', last_activity: '2026-12-11T00:00:00Z',
        created_at: '2026-12-10T00:00:00Z', is_active: true, revoked_at: null, revoked_reason: null,
      },
      {
        id: 'row-2', supabase_session_id: 'sess-2', label: 'تطبيق أندرويد', device_id: 'dev-2',
        user_agent: 'UA/2', ip_address: '5.6.7.8', last_activity: '2026-12-10T00:00:00Z',
        created_at: '2026-12-09T00:00:00Z', is_active: false, revoked_at: '2026-12-10T01:00:00Z',
        revoked_reason: 'revoked-by-user',
      },
    ];
    const rows = await listRequestSessions(request('sess-1'), 'u1');
    expect(rows.length).toBe(2);
    expect(rows[0].current).toBe(true);
    expect(rows[0].isActive).toBe(true);
    expect(rows[1].current).toBe(false);
    expect(rows[1].isActive).toBe(false);
  });

  it('an ended session is not shown as active', async () => {
    db.sessionRows = [{
      id: 'row-1', supabase_session_id: 'sess-1', label: null, device_id: null, user_agent: null,
      ip_address: null, last_activity: null, created_at: null, is_active: true,
      revoked_at: '2026-12-11T00:00:00Z', revoked_reason: 'signout',
    }];
    const rows = await listRequestSessions(request('sess-1'), 'u1');
    expect(rows[0].isActive).toBe(false);
  });

  it('returns an empty list instead of throwing when the database errors', async () => {
    db.listError = { message: 'boom' };
    expect(await listRequestSessions(request('sess-1'), 'u1')).toEqual([]);
  });

  it('revokes one of the account sessions by id', async () => {
    expect(await revokeSessionById('u1', 'sess-2')).toBe(true);
    expect(db.rpcCalls[0]).toEqual({
      name: 'session_end',
      args: { p_user: 'u1', p_session: 'sess-2', p_reason: 'revoked-by-user' },
    });
  });

  it('reports an unknown or already-ended session as not revoked', async () => {
    db.endResult = false;
    expect(await revokeSessionById('u1', 'sess-9')).toBe(false);
  });
});

describe('one account per device', () => {
  it('lets the same account use the device again', async () => {
    db.deviceOutcome = 'same';
    const result = await checkRequestSession(request('sess-1'), 'u1');
    expect(result.verdict).toBe('allow');
  });

  it('allows an admin-marked shared device', async () => {
    db.deviceOutcome = 'shared';
    expect((await checkRequestSession(request('sess-2'), 'u1')).verdict).toBe('allow');
  });

  it('records a switch of account and lets it through while not enforcing', async () => {
    db.deviceOutcome = 'switch-logged';
    const result = await checkRequestSession(request('sess-2'), 'u1');
    expect(result.verdict).toBe('allow-and-log');
  });

  it('refuses a device held by another account once the policy enforces', async () => {
    db.policy = { enforcement: 'enforce', max_active_sessions: 1, stale_after_minutes: 60 };
    forgetSessionPolicy();
    db.deviceOutcome = 'refused';
    expect((await checkRequestSession(request('sess-2'), 'u1')).verdict).toBe('refuse');
  });

  it('still fails open when the device check cannot answer', async () => {
    db.deviceOutcome = 'same';
    db.rpcError = { message: 'boom' };
    expect((await checkRequestSession(request('sess-3'), 'u1')).verdict).toBe('allow');
  });
});

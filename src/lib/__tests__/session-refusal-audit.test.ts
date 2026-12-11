import { describe, it, expect, beforeEach } from 'bun:test';
import { NextRequest } from 'next/server';

const inserted: Array<Record<string, unknown>> = [];
let insertError: { message: string } | null = null;

const actualSupabaseServer = await import('@/lib/supabase-server');
// mock.module is process-wide in bun: keep the real module's other exports.
const { mock } = await import('bun:test');
mock.module('@/lib/supabase-server', () => ({
  ...actualSupabaseServer,
  supabaseServer: {
    from: (table: string) => ({
      insert: async (row: Record<string, unknown>) => {
        if (table === 'audit_events') inserted.push(row);
        return { error: insertError };
      },
    }),
  },
}));

const actualAuditContext = await import('@/lib/audit-context');
// Another test file in the same process mocks this module too (bun's mock.module is
// process-wide), so the device facts are pinned here instead of depending on order.
mock.module('@/lib/audit-context', () => ({
  ...actualAuditContext,
  describeRequestDevice: (request: { headers: { get(name: string): string | null } }) => {
    const cookie = request.headers.get('cookie') ?? '';
    const did = /attendo_did=([^;]+)/.exec(cookie)?.[1] ?? null;
    return {
      ip: '10.0.0.9',
      userAgent: request.headers.get('user-agent') ?? null,
      deviceType: 'mobile',
      os: 'Android',
      browser: 'Chrome',
      deviceId: did,
      client: 'web',
      requestId: null,
    };
  },
}));

const { recordSessionRefusal, forgetRefusalLog } = await import('@/lib/session-registry');

/** A request carrying a token whose payload names a session, plus a device cookie. */
function requestWithSession(sessionId: string): NextRequest {
  const payload = Buffer.from(JSON.stringify({ session_id: sessionId, iat: 1 })).toString('base64url');
  const token = `h.${payload}.s`;
  return new NextRequest('https://lms-attendo.vercel.app/api/auth/me', {
    headers: {
      authorization: `Bearer ${token}`,
      'user-agent': 'Mozilla/5.0 (Linux; Android 14)',
      cookie: 'attendo_did=dev-abc; attendo_client=web',
    },
  });
}

beforeEach(() => {
  inserted.length = 0;
  insertError = null;
  forgetRefusalLog();
});

describe('recordSessionRefusal', () => {
  it('writes a denied audit row naming the session, the device and the reason', async () => {
    await recordSessionRefusal(requestWithSession('sess-1'), 'user-1', 'refused', 'enforce');
    expect(inserted).toHaveLength(1);
    const row = inserted[0];
    expect(row.category).toBe('auth');
    expect(row.action).toBe('auth.session_refused');
    expect(row.outcome).toBe('denied');
    expect(row.severity).toBe('warning');
    expect(row.actor_id).toBe('user-1');
    expect(row.target_id).toBe('sess-1');
    expect(row.reason).toBe('refused');
    expect(row.device_id).toBe('dev-abc');
    expect((row.metadata as Record<string, unknown>).mode).toBe('enforce');
  });

  it('records a would-refuse conflict in log mode as information, not a denial', async () => {
    await recordSessionRefusal(requestWithSession('sess-2'), 'user-1', 'conflict-logged', 'log');
    expect(inserted).toHaveLength(1);
    expect(inserted[0].action).toBe('auth.session_conflict');
    expect(inserted[0].outcome).toBe('success');
    expect(inserted[0].severity).toBe('info');
  });

  it('writes one row per session and outcome every ten minutes', async () => {
    await recordSessionRefusal(requestWithSession('sess-3'), 'user-1', 'refused', 'enforce');
    await recordSessionRefusal(requestWithSession('sess-3'), 'user-1', 'refused', 'enforce');
    await recordSessionRefusal(requestWithSession('sess-3'), 'user-1', 'refused', 'enforce');
    expect(inserted).toHaveLength(1);
  });

  it('still records a different outcome for the same session', async () => {
    await recordSessionRefusal(requestWithSession('sess-4'), 'user-1', 'refused', 'enforce');
    await recordSessionRefusal(requestWithSession('sess-4'), 'user-1', 'revoked', 'enforce');
    expect(inserted).toHaveLength(2);
  });

  it('never throws when the insert fails', async () => {
    insertError = { message: 'permission denied' };
    await expect(recordSessionRefusal(requestWithSession('sess-5'), 'user-1', 'refused', 'enforce')).resolves.toBeUndefined();
  });
});

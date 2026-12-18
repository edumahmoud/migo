import { withGetSupabaseServerClient } from '@/lib/__tests__/supabase-server-mock';
import { describe, it, expect, mock, beforeEach } from 'bun:test';
import * as __realAuthHelpers from '@/lib/auth-helpers';

type Row = Record<string, unknown> | null;
const db: { users: Record<string, Row>; ban: Row; updates: Array<Record<string, unknown>> } = { users: {}, ban: null, updates: [] };

mock.module('@/lib/auth-helpers', () => ({
  ...__realAuthHelpers,
  authenticateRequest: async () => ({ success: true, user: { id: 'admin-1' } }),
  requireAdmin: async () => ({ success: true, user: { id: 'admin-1' } }),
  requireCapability: async () => ({ success: true, user: { id: 'admin-1' }, role: 'superadmin', capabilities: [] }),
  authErrorResponse: () => new Response('x', { status: 401 }),
  requireSuperAdmin: async () => ({ success: true, user: { id: 'test-user' }, role: 'superadmin' }),
  requireTeacher: async () => ({ success: true, user: { id: 'test-user' }, role: 'teacher' }),
  requireStudent: async () => ({ success: true, user: { id: 'test-user' }, role: 'student' }),
  requireActiveStudent: async () => ({ success: true, user: { id: 'test-user' }, role: 'student' }),
  requirePendingStudent: async () => ({ success: true, user: { id: 'test-user' }, role: 'student' }),
  requireEligibleStudent: async () => ({ success: true, user: { id: 'test-user' }, role: 'student' }),
  requireAgent: async () => ({ success: true, user: { id: 'test-user' } }),
  getUserRole: async () => 'superadmin',
  getUserCapabilities: async () => [],
  isSessionRevoked: async () => false,
  verifyOwnership: () => null,
}));
mock.module('@/lib/supabase-server', () => withGetSupabaseServerClient(({
  supabaseServer: {
    from(table: string) {
      let id: string | null = null;
      const q: Record<string, unknown> = {};
      q.select = () => q;
      q.eq = (_c: string, v: string) => { id = v; return q; };
      q.maybeSingle = async () => ({ data: table === 'banned_users' ? db.ban : db.users[id ?? ''] ?? null });
      q.update = (patch: Record<string, unknown>) => ({ eq: async () => { db.updates.push(patch); return { error: null }; } });
      return q;
    },
  },
})));

const { POST } = await import('../route');
const call = (id: string, body: unknown) =>
  POST({ json: async () => body } as never, { params: Promise.resolve({ id }) });

beforeEach(() => {
  db.updates = [];
  db.ban = null;
  db.users = {
    'admin-1': { id: 'admin-1', role: 'admin', email: 'a@x' },
    's1': { id: 's1', role: 'student', email: 's@x', account_status: 'active' },
    't1': { id: 't1', role: 'teacher', email: 't@x', account_status: 'active' },
    'sa': { id: 'sa', role: 'superadmin', email: 'sa@x', account_status: 'active' },
    'ad2': { id: 'ad2', role: 'admin', email: 'ad2@x', account_status: 'active' },
  };
});

describe('POST /api/admin/users/[id]/status', () => {
  it('rejects an invalid status', async () => {
    expect((await call('s1', { status: 'blocked' })).status).toBe(400);
  });
  it('blocks changing your own account', async () => {
    expect((await call('admin-1', { status: 'active' })).status).toBe(403);
  });
  it('blocks changing a superadmin', async () => {
    expect((await call('sa', { status: 'pending' })).status).toBe(403);
  });
  it('only a superadmin may change an admin', async () => {
    expect((await call('ad2', { status: 'active' })).status).toBe(403);
  });
  it('pending is for students only', async () => {
    expect((await call('t1', { status: 'pending' })).status).toBe(400);
    expect(db.updates.length).toBe(0);
  });
  it('refuses pending for a blocked student', async () => {
    db.ban = { is_active: true, ban_until: null };
    expect((await call('s1', { status: 'pending' })).status).toBe(409);
  });
  it('student active -> pending writes the status', async () => {
    const r = await call('s1', { status: 'pending' });
    expect(r.status).toBe(200);
    expect(db.updates[0].account_status).toBe('pending');
  });
  it('same status is a no-op', async () => {
    const r = await call('s1', { status: 'active' });
    expect((await r.json()).unchanged).toBe(true);
    expect(db.updates.length).toBe(0);
  });
  it('unknown user is 404', async () => {
    expect((await call('nope', { status: 'active' })).status).toBe(404);
  });
});

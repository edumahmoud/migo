import { withGetSupabaseServerClient } from '@/lib/__tests__/supabase-server-mock';
import { describe, it, expect, mock, beforeEach } from 'bun:test';
import * as __realAuthHelpers from '@/lib/auth-helpers';

type Row = Record<string, unknown> | null;
const db: {
  users: Record<string, Row>;
  updates: Array<Record<string, unknown>>;
  audits: Array<Record<string, unknown>>;
  forgotten: string[];
} = { users: {}, updates: [], audits: [], forgotten: [] };

mock.module('@/lib/auth-helpers', () => ({
  ...__realAuthHelpers,
  authenticateRequest: async () => ({ success: true, user: { id: 'admin-1', email: 'a@x' } }),
  requireAdmin: async () => ({ success: true, user: { id: 'admin-1', email: 'a@x' } }),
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
mock.module('@/lib/auth-session-cache', () => ({
  forgetUserAuthCache: (id: string) => { db.forgotten.push(id); },
  roleStatusCache: new Map(),
}));
mock.module('@/lib/supabase-server', () => withGetSupabaseServerClient(({
  supabaseServer: {
    from(table: string) {
      let id: string | null = null;
      const q: Record<string, unknown> = {};
      q.select = () => q;
      q.eq = (_c: string, v: string) => { id = v; return q; };
      q.maybeSingle = async () => ({ data: db.users[id ?? ''] ?? null });
      q.update = (patch: Record<string, unknown>) => ({
        eq: async (_c: string, v: string) => { db.updates.push({ id: v, ...patch }); return { error: null }; },
      });
      q.insert = async (row: Record<string, unknown>) => { db.audits.push(row); return { error: null }; };
      void table;
      return q;
    },
  },
})));

const { POST } = await import('../route');
const call = (id: string) => POST({} as never, { params: Promise.resolve({ id }) });

beforeEach(() => {
  db.updates = [];
  db.audits = [];
  db.forgotten = [];
  db.users = {
    'admin-1': { id: 'admin-1', role: 'admin', email: 'a@x', name: 'Admin' },
    s1: { id: 's1', role: 'student', email: 's@x', name: 'Student' },
    t1: { id: 't1', role: 'teacher', email: 't@x', name: 'Teacher' },
    sa: { id: 'sa', role: 'superadmin', email: 'sa@x', name: 'Owner' },
    ad2: { id: 'ad2', role: 'admin', email: 'ad2@x', name: 'Second admin' },
  };
});

describe('POST /api/admin/users/[id]/sign-out-all', () => {
  it('stamps sessions_revoked_at for a student', async () => {
    const res = await call('s1');
    expect(res.status).toBe(200);
    expect(db.updates).toHaveLength(1);
    expect(db.updates[0].id).toBe('s1');
    expect(typeof db.updates[0].sessions_revoked_at).toBe('string');
    expect(db.forgotten).toEqual(['s1']);
  });

  it('works for a teacher too', async () => {
    expect((await call('t1')).status).toBe(200);
    expect(db.updates[0].id).toBe('t1');
  });

  it('refuses your own account', async () => {
    expect((await call('admin-1')).status).toBe(403);
    expect(db.updates).toHaveLength(0);
  });

  it('refuses a superadmin', async () => {
    expect((await call('sa')).status).toBe(403);
    expect(db.updates).toHaveLength(0);
  });

  it('an admin may not sign out another admin', async () => {
    expect((await call('ad2')).status).toBe(403);
    expect(db.updates).toHaveLength(0);
  });

  it('unknown user is 404', async () => {
    expect((await call('nope')).status).toBe(404);
  });

  it('writes one audit event naming the action', async () => {
    await call('s1');
    expect(db.audits).toHaveLength(1);
    expect(db.audits[0].action).toBe('admin_sign_out_all');
    expect(db.audits[0].target_id).toBe('s1');
  });
});

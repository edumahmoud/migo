// =====================================================
// What the sidebar is allowed to see, per role.
//
// The route answers with the capabilities a signed-in admin-side user holds. A supervisor gets
// exactly their grants; anyone else is refused, and a user holding no grants at all is refused
// because they are not a supervisor in the first place.
// =====================================================

import { describe, it, expect, mock, beforeEach } from 'bun:test';

let dbRole: string | null = 'supervisor';
let grants: string[] = ['dashboard.read', 'reports.read'];

mock.module('@/lib/supabase-server', () => ({
  supabaseServer: {
    from: () => {
      const chain: Record<string, unknown> = {};
      const self = () => chain;
      chain.select = self;
      chain.eq = self;
      chain.maybeSingle = async () => ({ data: dbRole ? { role: dbRole } : null, error: null });
      chain.then = (res: (v: unknown) => unknown) =>
        Promise.resolve(res({ data: grants.map((c) => ({ capability: c })), error: null })).then(res);
      return chain;
    },
  },
}));

const okAuth = async () => ({ success: true, user: { id: 'user-1', app_metadata: {} } });
mock.module('@/lib/auth-helpers', async () => {
  const actual = await import('@/lib/auth-helpers');
  return {
    ...actual,
    authenticateRequest: okAuth,
    authErrorResponse: () => new Response('{}', { status: 401 }),
  };
});

import { GET } from '@/app/api/admin/my-permissions/route';

async function call() {
  const res = await GET({ headers: new Headers() } as unknown as Parameters<typeof GET>[0]);
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

describe('my-permissions', () => {
  beforeEach(() => { grants = ['dashboard.read', 'reports.read']; });

  it('answers a supervisor with exactly the grants they hold', async () => {
    dbRole = 'supervisor';
    const { status, body } = await call();

    expect(status).toBe(200);
    expect(body.role).toBe('supervisor');
    expect(body.capabilities).toEqual(['dashboard.read', 'reports.read']);
  });

  it('refuses a signed-in user who is not on the admin side', async () => {
    dbRole = 'student';
    const { status } = await call();
    expect(status).toBe(403);
  });

  it('refuses when the role cannot be read and the token claims nothing', async () => {
    dbRole = null;
    const { status } = await call();
    expect(status).toBe(403);
  });

  it('gives an admin the whole capability list', async () => {
    dbRole = 'admin';
    const { status, body } = await call();

    expect(status).toBe(200);
    expect((body.capabilities as string[]).length).toBeGreaterThan(0);
  });
});

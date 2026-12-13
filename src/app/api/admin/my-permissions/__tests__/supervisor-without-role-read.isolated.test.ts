// =====================================================
// A supervisor keeps their sections when the role read comes back empty.
//
// The sidebar is built from this route. On production the role read returned nothing for a
// supervisor whose row says role='supervisor', and the route answered 403 — an empty sidebar.
// The grants in supervisor_capabilities are the second witness, so the route now reads them
// directly and answers with them even when the role is missing.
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
  const res = await GET({ headers: new Headers() } as never);
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

describe('a supervisor whose role read is empty', () => {
  beforeEach(() => { grants = ['dashboard.read', 'reports.read']; });

  it('still gets their granted capabilities, not a 403', async () => {
    dbRole = null;
    const { status, body } = await call();

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.role).toBe('supervisor');
    expect(body.capabilities).toEqual(['dashboard.read', 'reports.read']);
  });

  it('is still refused when they hold no grants at all', async () => {
    dbRole = null;
    grants = [];
    const { status } = await call();
    expect(status).toBe(403);
  });
});

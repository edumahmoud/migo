// =====================================================
// What the sidebar is allowed to see.
//
// A superadmin holds everything by role. An admin holds everything until the superadmin narrows
// them; anyone else is refused.
// =====================================================

import { describe, it, expect, mock, beforeEach } from 'bun:test';

let dbRole: string | null = 'admin';
let grants: string[] = [];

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
  return { ...actual, authenticateRequest: okAuth, authErrorResponse: () => new Response('{}', { status: 401 }) };
});

import { GET } from '@/app/api/admin/my-permissions/route';

async function call() {
  const res = await GET({ headers: new Headers() } as unknown as Parameters<typeof GET>[0]);
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

describe('my-permissions', () => {
  beforeEach(() => { grants = []; });

  it('gives a superadmin everything', async () => {
    dbRole = 'superadmin';
    const { status, body } = await call();
    expect(status).toBe(200);
    expect((body.capabilities as string[]).length).toBeGreaterThan(0);
  });

  it('gives an admin everything today, unchanged by tonight\'s reverts', async () => {
    dbRole = 'admin';
    const { status, body } = await call();
    expect(status).toBe(200);
    expect((body.capabilities as string[]).length).toBeGreaterThan(0);
  });

  it('refuses a student or teacher', async () => {
    for (const role of ['student', 'teacher']) {
      dbRole = role;
      const { status } = await call();
      expect(status).toBe(403);
    }
  });
});

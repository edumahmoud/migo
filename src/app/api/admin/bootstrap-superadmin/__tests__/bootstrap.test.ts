import { describe, test, expect } from 'bun:test';
import { bootstrapSuperadmin } from '@/lib/auth/bootstrap-superadmin';

const SECRET = 'bootstrap-secret-for-tests-0123456789abc';

function client(opts: { superadmins?: number; target?: { id: string; email: string; role: string } | null } = {}) {
  const updates: Array<{ table: string; payload: unknown }> = [];
  const authUpdates: Array<{ id: string; attrs: unknown }> = [];
  return {
    updates,
    authUpdates,
    from(table: string) {
      const b: Record<string, unknown> = {};
      b.select = () => b;
      b.eq = () => b;
      b.update = (payload: unknown) => {
        updates.push({ table, payload });
        return b;
      };
      b.maybeSingle = async () => ({
        data: opts.target === undefined ? { id: 'u1', email: 'owner@example.com', role: 'student' } : opts.target,
        error: null,
      });
      b.then = (resolve: (v: unknown) => void) => resolve({ count: opts.superadmins ?? 0, error: null });
      return b;
    },
    auth: {
      admin: {
        updateUserById: async (id: string, attrs: unknown) => {
          authUpdates.push({ id, attrs });
        },
      },
    },
  };
}

describe('superadmin bootstrap', () => {
  test('a login never promotes: callback no longer calls bootstrap at all', () => {
    // Guard against regressions: the callback must not import the bootstrap helper.
    const src = require('fs').readFileSync('src/app/auth/callback/route.ts', 'utf8');
    expect(src).not.toContain('bootstrapSuperadmin');
    expect(src).not.toContain("role: 'superadmin'");
    expect(src).toContain("const defaultRole = 'student';");
  });

  test('disabled without a server secret', async () => {
    const r = await bootstrapSuperadmin({ client: client() as never, secret: undefined, providedSecret: SECRET }, 'owner@example.com');
    expect(r).toEqual({ ok: false, status: 503, error: 'bootstrap_disabled' });
  });

  test('refuses a short secret', async () => {
    const r = await bootstrapSuperadmin({ client: client() as never, secret: 'short', providedSecret: 'short' }, 'owner@example.com');
    expect(r).toEqual({ ok: false, status: 503, error: 'bootstrap_disabled' });
  });

  test('refuses a wrong secret', async () => {
    const r = await bootstrapSuperadmin({ client: client() as never, secret: SECRET, providedSecret: 'nope' }, 'owner@example.com');
    expect(r).toEqual({ ok: false, status: 403, error: 'invalid_secret' });
  });

  test('refuses when a superadmin already exists', async () => {
    const r = await bootstrapSuperadmin({ client: client({ superadmins: 1 }) as never, secret: SECRET, providedSecret: SECRET }, 'owner@example.com');
    expect(r).toEqual({ ok: false, status: 409, error: 'superadmin_exists' });
  });

  test('promotes the named user when no superadmin exists', async () => {
    const c = client({ superadmins: 0 });
    const r = await bootstrapSuperadmin({ client: c as never, secret: SECRET, providedSecret: SECRET }, 'owner@example.com');
    expect(r.ok).toBe(true);
    expect(c.updates.some((u) => u.table === 'users' && (u.payload as { role?: string }).role === 'superadmin')).toBe(true);
    expect(c.authUpdates.length).toBe(1);
  });

  test('an unknown email is not promoted', async () => {
    const r = await bootstrapSuperadmin({ client: client({ superadmins: 0, target: null }) as never, secret: SECRET, providedSecret: SECRET }, 'ghost@example.com');
    expect(r).toEqual({ ok: false, status: 404, error: 'user_not_found' });
  });
});

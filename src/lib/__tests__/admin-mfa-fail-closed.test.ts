import { beforeEach, describe, expect, mock, test } from 'bun:test';
import { NextRequest } from 'next/server';

/**
 * Admin MFA must never be silently switched off by a failing factor read.
 *
 * The factor list is stubbed, so these assertions are about what the deployed code
 * would answer: no factor → admin unaffected, factor + aal1 → 401 as before,
 * unreadable factor list → 503 that says retry, and a read that recovers on the
 * retry → the normal answer.
 */

let factorMode: 'none' | 'totp' | 'error' | 'error-once' = 'none';
let calls = 0;

mock.module('@/lib/supabase-server', () => ({
  supabaseServer: {
    auth: {
      admin: {
        mfa: {
          listFactors: async () => {
            calls++;
            if (factorMode === 'error') return { data: null, error: { message: 'boom' } };
            if (factorMode === 'error-once' && calls === 1) return { data: null, error: { message: 'boom' } };
            const factors = factorMode === 'totp' || factorMode === 'error-once'
              ? [{ factor_type: 'totp', status: 'verified' }]
              : [];
            return { data: { factors }, error: null };
          },
        },
      },
    },
  },
  getSupabaseServerClient: async () => ({ auth: { getSession: async () => ({ data: { session: null } }) } }),
}));

const { checkAdminMfa, invalidateMfaCache } = await import('@/lib/mfa-server');

function aal1Request() {
  const payload = Buffer.from(JSON.stringify({ aal: 'aal1' })).toString('base64url');
  return new NextRequest('https://attendo-lms.vercel.app/api/admin/users', {
    headers: { authorization: `Bearer x.${payload}.y` },
  });
}

beforeEach(() => {
  invalidateMfaCache('admin-1');
  calls = 0;
});

describe('admin MFA', () => {
  test('an admin with no factor is unaffected', async () => {
    factorMode = 'none';
    expect(await checkAdminMfa(aal1Request(), 'admin-1')).toBeNull();
  });

  test('an admin with a factor on an aal1 session is refused as before', async () => {
    factorMode = 'totp';
    const res = await checkAdminMfa(aal1Request(), 'admin-1');
    expect(res?.status).toBe(401);
  });

  test('an unreadable factor list refuses with 503 instead of letting the admin through', async () => {
    factorMode = 'error';
    const res = await checkAdminMfa(aal1Request(), 'admin-1');
    expect(res?.status).toBe(503);
    expect(res?.error).toContain('أعد المحاولة');
  });

  test('one failed read that recovers on the retry still enforces the factor', async () => {
    factorMode = 'error-once';
    const res = await checkAdminMfa(aal1Request(), 'admin-1');
    expect(res?.status).toBe(401);
    expect(calls).toBeGreaterThanOrEqual(2);
  });
});

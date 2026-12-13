import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';
import { NextRequest } from 'next/server';

/**
 * The drain has two callers: Vercel's cron, which carries the CRON_SECRET bearer,
 * and a person, who has an admin session and wants to watch the fees land. The
 * route accepted only the bearer whenever the secret was set, so the manual path
 * answered 401 to the admin who was supposed to be able to use it.
 *
 * The mock spreads the real auth module: a partial mock is process-wide in bun,
 * and dropping exports here breaks other files that load routes importing them.
 */
let adminResult: { success: boolean; user?: { id: string }; status?: number; error?: string } = { success: true, user: { id: 'admin-1' } };
const drainCalls: Array<number> = [];

const actualAuth = await import('@/lib/auth-helpers');
mock.module('@/lib/auth-helpers', () => ({
  ...actualAuth,
  requireAdmin: async () => adminResult,
  requireCapability: async () => ({ success: true, user: { id: 'admin-1' }, role: 'superadmin', capabilities: [] }),
  authErrorResponse: (a: { status: number; error?: string }) => Response.json({ error: a.error ?? 'no' }, { status: a.status }),
  authenticateRequest: async () => ({ success: true, user: { id: 'test-user' } }),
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
mock.module('@/lib/finance/gateway-fee-drain', () => ({
  drainGatewayFeeJobs: async (limit: number) => {
    drainCalls.push(limit);
    return { considered: 2, posted: 2, failed: 0, skipped: 0, details: [] };
  },
}));

const { GET } = await import('@/app/api/cron/gateway-fee-drain/route');

const call = (authHeader?: string) =>
  GET(new NextRequest('http://localhost/api/cron/gateway-fee-drain', {
    headers: authHeader ? { authorization: authHeader } : {},
  }));

const saved = process.env.CRON_SECRET;
beforeEach(() => {
  drainCalls.length = 0;
  adminResult = { success: true, user: { id: 'admin-1' } };
});
afterEach(() => {
  if (saved === undefined) delete process.env.CRON_SECRET;
  else process.env.CRON_SECRET = saved;
});

describe('who may run the drain', () => {
  test('Vercel cron with the right bearer runs it', async () => {
    process.env.CRON_SECRET = 'cron-secret-value';
    adminResult = { success: false, status: 401, error: 'no session' };
    const res = await call('Bearer cron-secret-value');
    expect(res.status).toBe(200);
    expect(drainCalls).toHaveLength(1);
  });

  test('an admin session runs it by hand even when the secret is set', async () => {
    process.env.CRON_SECRET = 'cron-secret-value';
    const res = await call();
    expect(res.status).toBe(200);
    expect(drainCalls).toHaveLength(1);
  });

  test('a wrong bearer with no session is refused', async () => {
    process.env.CRON_SECRET = 'cron-secret-value';
    adminResult = { success: false, status: 401, error: 'no session' };
    const res = await call('Bearer not-the-secret');
    expect(res.status).toBe(401);
    expect(drainCalls).toHaveLength(0);
  });

  test('with no secret configured, the admin session is still the way in', async () => {
    delete process.env.CRON_SECRET;
    const res = await call();
    expect(res.status).toBe(200);
    expect(drainCalls).toHaveLength(1);
  });

  test('with no secret and no session, nothing runs', async () => {
    delete process.env.CRON_SECRET;
    adminResult = { success: false, status: 401, error: 'no session' };
    const res = await call();
    expect(res.status).toBe(401);
    expect(drainCalls).toHaveLength(0);
  });
});

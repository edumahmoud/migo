// =====================================================
// The plan that prices the course cannot be switched off behind the teacher's back.
//
// Synthetic fixtures only: a fake supabase client answering from canned rows. The rule under test
// is the one the user asked for — the plan carrying the default mark is refused when the request
// tries to switch it off on its own, and allowed when the same request drops the mark too.
// =====================================================

import { describe, it, expect, mock, beforeEach } from 'bun:test';

type Call = { table: string; op: string; payload?: unknown };

let calls: Call[] = [];
let planRow: Record<string, unknown> | null = null;

function makeChain(table: string) {
  const chain: Record<string, unknown> = {};
  const self = () => chain;
  chain.select = self;
  chain.eq = self;
  chain.in = self;
  chain.order = self;
  chain.limit = self;
  chain.delete = () => chain;
  chain.insert = (payload: unknown) => { calls.push({ table, op: 'insert', payload }); return chain; };
  chain.update = (payload: unknown) => { calls.push({ table, op: 'update', payload }); return chain; };
  const row = () => (table === 'subject_subscription_plans' ? planRow : { teacher_id: 'teacher-1' });
  chain.maybeSingle = async () => ({ data: row(), error: null });
  chain.single = async () => ({ data: row(), error: null });
  chain.then = (res: (v: unknown) => unknown) =>
    Promise.resolve(res({ data: table === 'subjects' ? [{ teacher_id: 'teacher-1' }] : [], error: null })).then(res);
  return chain;
}

mock.module('@/lib/supabase-server', () => ({
  supabaseServer: { from: (table: string) => makeChain(table) },
}));

const okAuth = async () => ({ success: true, user: { id: 'teacher-1' } });
mock.module('@/lib/auth-helpers', () => ({
  ...__realAuthHelpers,
  requireTeacher: okAuth,
  authenticateRequest: okAuth,
  requireAdmin: okAuth,
  requireSuperAdmin: okAuth,
  requireCapability: okAuth,
  requireStudent: okAuth,
  requireActiveStudent: okAuth,
  requirePendingStudent: okAuth,
  requireEligibleStudent: okAuth,
  requireAgent: okAuth,
  getUserRole: async () => 'teacher',
  getUserCapabilities: async () => [],
  isSessionRevoked: async () => false,
  authErrorResponse: () => new Response('{}', { status: 401 }),
}));

import { PATCH } from '@/app/api/teacher/subjects/[subjectId]/subscription-plans/[planId]/route';
import * as __realAuthHelpers from '@/lib/auth-helpers';

const ctx = { params: Promise.resolve({ subjectId: 'subject-1', planId: 'plan-1' }) };

async function patch(body: unknown) {
  const res = await PATCH({ json: async () => body } as never, ctx as never);
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

describe('switching off the plan that carries the default mark', () => {
  beforeEach(() => {
    calls = [];
    planRow = { id: 'plan-1', subject_id: 'subject-1', is_default: true, is_active: true, price: 100 };
  });

  it('is refused, with the reason, and nothing is written', async () => {
    const { status, body } = await patch({ is_active: false });

    expect(status).toBe(400);
    expect(String(body.error)).toContain('الخطة الأساسية');
    expect(calls.some((c) => c.op === 'update')).toBe(false);
  });

  it('is allowed when the same request also drops the mark', async () => {
    const { status } = await patch({ is_active: false, is_default: false });

    expect(status).toBe(200);
    const update = calls.find((c) => c.op === 'update');
    const payload = update?.payload as Record<string, unknown>;
    expect(payload.is_active).toBe(false);
    expect(payload.is_default).toBe(false);
  });

  it('is allowed for a plan that does not hold the mark', async () => {
    planRow = { id: 'plan-2', subject_id: 'subject-1', is_default: false, is_active: true, price: 100 };
    const { status } = await patch({ is_active: false });

    expect(status).toBe(200);
    expect(calls.some((c) => c.op === 'update')).toBe(true);
  });

  it('still allows marking a plan as the default', async () => {
    const { status } = await patch({ is_default: true });

    expect(status).toBe(200);
    const payload = calls.find((c) => c.op === 'update')?.payload as Record<string, unknown>;
    expect(payload.is_default).toBe(true);
  });
});

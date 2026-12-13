// =====================================================
// A role change from the users screen, and the record it leaves.
//
// Synthetic fixtures only. Every role change now writes one audit entry with both roles side by
// side. 'supervisor' is not a role any more — a «مشرف» is an admin with a narrower capability set —
// so it is refused like any other name that is not one of the five.
// =====================================================

import { describe, it, expect, mock, beforeEach } from 'bun:test';

type Call = { table: string; op: string; payload?: unknown };
type Audit = Record<string, unknown>;

let calls: Call[] = [];
let audits: Audit[] = [];
let targetUser: Record<string, unknown> | null = null;
let requesterRole = 'superadmin';

function makeChain(table: string) {
  const chain: Record<string, unknown> = {};
  const self = () => chain;
  let mode = 'select';
  chain.select = self;
  chain.eq = self;
  chain.in = self;
  chain.order = self;
  chain.limit = self;
  chain.update = (payload: unknown) => { mode = 'update'; calls.push({ table, op: 'update', payload }); return chain; };
  chain.insert = (payload: unknown) => { mode = 'insert'; calls.push({ table, op: 'insert', payload }); return chain; };
  chain.delete = () => chain;
  chain.maybeSingle = async () => ({ data: targetUser, error: null });
  chain.single = async () => ({ data: targetUser, error: null });
  chain.then = (res: (v: unknown) => unknown) =>
    Promise.resolve(res({ data: mode === 'update' ? [{ id: 'target-1' }] : [], error: null })).then(res);
  return chain;
}

mock.module('@/lib/supabase-server', () => ({ supabaseServer: { from: (t: string) => makeChain(t) } }));

mock.module('@/lib/auth-helpers', async () => {
  const actual = await import('@/lib/auth-helpers');
  return {
    ...actual,
    requireCapability: async () => ({ success: true, user: { id: 'admin-1', email: 'boss@example.com' }, role: requesterRole }),
    authErrorResponse: (a: { status?: number; error?: string }) =>
      new Response(JSON.stringify({ success: false, error: a.error }), { status: a.status ?? 403 }),
  };
});

mock.module('@/lib/audit/record', () => ({
  recordAuditEvent: async (input: Audit) => { audits.push(input); return true; },
  resolveAuditActor: async () => ({ id: 'admin-1', email: 'boss@example.com', role: 'superadmin' }),
}));

import { POST } from '@/app/api/admin/change-role/route';

async function changeRole(newRole: string) {
  const res = await POST({ json: async () => ({ userId: 'target-1', newRole }), headers: new Headers() } as never);
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

describe('a role change from the users screen', () => {
  beforeEach(() => {
    calls = [];
    audits = [];
    requesterRole = 'superadmin';
    targetUser = {
      id: 'target-1', role: 'student', account_status: 'active',
      teacher_code: null, student_code: 'S-900', registration_code: null,
      previous_teacher_code: null, previous_student_code: null, previous_registration_code: null,
    };
  });

  it('applies a normal role change and writes one audit entry with both roles', async () => {
    const { status } = await changeRole('teacher');

    expect(status).toBe(200);
    const update = calls.find((c) => c.table === 'users' && c.op === 'update');
    expect((update?.payload as Record<string, unknown>).role).toBe('teacher');

    expect(audits).toHaveLength(1);
    expect(audits[0]?.action).toBe('user.role_changed');
    expect(audits[0]?.category).toBe('permissions');
    expect(audits[0]?.before).toEqual({ role: 'student' });
    expect(audits[0]?.after).toEqual({ role: 'teacher' });
  });

  it('refuses the retired supervisor role like any unknown name', async () => {
    const { status } = await changeRole('supervisor');

    expect(status).toBe(400);
    expect(calls.some((c) => c.op === 'update')).toBe(false);
    expect(audits).toHaveLength(0);
  });

  it('refuses a plain admin moving another admin', async () => {
    requesterRole = 'admin';
    targetUser = { ...(targetUser as Record<string, unknown>), role: 'admin' };
    const { status } = await changeRole('teacher');

    expect(status).toBe(403);
    expect(calls.some((c) => c.op === 'update')).toBe(false);
  });

  it('still refuses a role that does not exist', async () => {
    const { status } = await changeRole('wizard');
    expect(status).toBe(400);
  });

  it('clears the pending state a self-registered student carried', async () => {
    targetUser = { ...(targetUser as Record<string, unknown>), account_status: 'pending' };
    await changeRole('teacher');

    const update = calls.find((c) => c.table === 'users' && c.op === 'update');
    expect((update?.payload as Record<string, unknown>).account_status).toBe('active');
  });
});

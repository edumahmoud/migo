// =====================================================
// Free-plan activation through the route, in isolation.
//
// Synthetic fixtures only: a fake supabase client that answers the route's
// queries from canned tables and records inserts and RPC calls. No database, no
// network, no student data.
// =====================================================

import { describe, it, expect, mock, beforeEach } from 'bun:test';

type Call = { table: string; op: string; payload?: unknown };

let calls: Call[] = [];
let rpcError: { message: string } | null = null;

const TABLES: Record<string, unknown[]> = {
  fee_catalog: [],
  subjects: [
    { id: 'subj-1', name: 'أساسيات', teacher_id: 'teacher-1', price: 0, currency: 'EGP', is_paused: false, subscription_open: true },
  ],
  orders: [],
  subject_students: [],
  teacher_student_links: [{ teacher_id: 'teacher-1' }],
  // The free activation writes its claim first (one per student per course); this row is what the
  // insert returns so the route can go on to activate.
  free_plan_claims: [{ id: 'claim-1' }],
  subject_subscription_plans: [
    { id: 'plan-1', subject_id: 'subj-1', period_type: 'monthly', period_label: 'شهر', duration_days: 45, price: 0, is_active: true, sort_order: 1 },
  ],
};

function makeChain(table: string) {
  let mode: 'select' | 'insert' = 'select';
  const chain: Record<string, unknown> = {};
  const self = () => chain;
  chain.select = self;
  chain.eq = self;
  chain.in = self;
  chain.order = self;
  chain.limit = self;
  chain.delete = () => { mode = 'select'; return chain; };
  chain.insert = (payload: unknown) => {
    mode = 'insert';
    calls.push({ table, op: 'insert', payload });
    return chain;
  };
  chain.update = (payload: unknown) => {
    calls.push({ table, op: 'update', payload });
    return chain;
  };
  const resolve = () => {
    if (mode === 'insert') return { data: [{ id: 'free-order-1' }], error: null };
    return { data: TABLES[table] ?? [], error: null };
  };
  chain.maybeSingle = async () => {
    const rows = TABLES[table] ?? [];
    return { data: rows[0] ?? null, error: null };
  };
  chain.single = async () => {
    if (mode === 'insert') return { data: { id: 'free-order-1' }, error: null };
    const rows = TABLES[table] ?? [];
    return { data: rows[0] ?? null, error: null };
  };
  chain.then = (res: (v: unknown) => unknown) => Promise.resolve(resolve()).then(res);
  return chain;
}

mock.module('@/lib/supabase-server', () => ({
  supabaseServer: {
    from: (table: string) => makeChain(table),
    rpc: async (name: string, payload: unknown) => {
      calls.push({ table: 'rpc', op: name, payload });
      return { data: null, error: rpcError };
    },
  },
}));

// A partial mock is process-wide in bun: every export another route imports has to be
// here too, or that route fails to load with "Export named … not found".
const okAuth = async () => ({ success: true, user: { id: 'student-1' } });
mock.module('@/lib/auth-helpers', () => ({
  ...__realAuthHelpers,
  authenticateRequest: okAuth,
  requireAdmin: okAuth,
  requireSuperAdmin: okAuth,
  requireCapability: okAuth,
  requireTeacher: okAuth,
  requireStudent: okAuth,
  requireActiveStudent: okAuth,
  requirePendingStudent: okAuth,
  requireEligibleStudent: okAuth,
  requireAgent: okAuth,
  getUserRole: async () => 'student',
  getUserCapabilities: async () => [],
  isSessionRevoked: async () => false,
  verifyOwnership: () => null,
  authErrorResponse: () => new Response('{}', { status: 401 }),
}));

mock.module('@/lib/rate-limit-server', () => ({
  checkRateLimitDistributed: async () => ({ allowed: true, retryAfterMs: 0 }),
}));

mock.module('@/lib/banned-teachers', () => ({ getBannedTeacherIds: async () => new Set<string>() }));

import { POST } from '@/app/api/student/orders/route';
import * as __realAuthHelpers from '@/lib/auth-helpers';

function makeRequest(body: unknown) {
  return { json: async () => body } as never;
}

const freeOrderBody = { subjectIds: ['11111111-1111-4111-8111-111111111111'], planId: '22222222-2222-4222-8222-222222222222' };

async function postFreeOrder() {
  const res = await POST(makeRequest(freeOrderBody));
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

describe('free plan activation through the route', () => {
  beforeEach(() => {
    calls = [];
    rpcError = null;
    TABLES.subjects = [
      { id: '11111111-1111-4111-8111-111111111111', name: 'أساسيات', teacher_id: 'teacher-1', price: 0, currency: 'EGP', is_paused: false, subscription_open: true },
    ];
    TABLES.subject_subscription_plans = [
      { id: '22222222-2222-4222-8222-222222222222', subject_id: '11111111-1111-4111-8111-111111111111', period_type: 'monthly', period_label: 'شهر', duration_days: 45, price: 0, is_active: true, sort_order: 1 },
    ];
  });

  it('activates immediately with the plan duration and says so', async () => {
    const { status, body } = await postFreeOrder();

    expect(status).toBe(200);
    const rpc = calls.find((c) => c.table === 'rpc');
    expect(rpc).toBeDefined();
    const payload = rpc!.payload as Record<string, unknown>;
    expect(payload.p_amount).toBe(0);
    expect(payload.p_status).toBe('paid');
    expect(payload.p_period_days).toBe(45); // the plan's own days, unchanged
    expect(payload.p_order_id).toBe('free-order-1');
    expect(payload.p_provider_payment_id).toBe('free_free-order-1');

    const created = body.created_orders as Array<Record<string, unknown>>;
    expect(created).toHaveLength(1);
    expect(created[0].activated).toBe(true);
    expect(created[0].status).toBe('paid');
    expect(String(body.message)).toContain('تم تفعيل المقررات المجانية فورًا');
    expect(String(body.message)).not.toContain('في انتظار تفعيل');
  });

  it('does not claim success when the activation RPC fails', async () => {
    rpcError = { message: 'rpc failed' };
    const { status, body } = await postFreeOrder();

    expect(status).toBe(200);
    const created = (body.created_orders ?? []) as Array<Record<string, unknown>>;
    expect(created).toHaveLength(0);
    const notAvailable = (body.not_available ?? []) as Array<Record<string, unknown>>;
    expect(notAvailable).toHaveLength(1);
    expect(String(body.message)).not.toContain('تم تفعيل');
    expect(String(body.message)).not.toContain('بناجح');
    expect(String(body.message)).toContain('تعذّر تفعيل');
  });
});

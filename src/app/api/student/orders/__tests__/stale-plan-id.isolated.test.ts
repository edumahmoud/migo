// =====================================================
// A stale plan id never prices a course.
//
// Synthetic fixtures only: a fake supabase client that answers the route's queries from canned
// tables. The case this pins down is the one the route used to let through: the client names a
// plan that is switched off (or belongs to another course), the plan is filtered out, and the
// course's own price field — 0 on every course priced by plans — used to price the order.
// =====================================================

import { describe, it, expect, mock, beforeEach } from 'bun:test';

type Call = { table: string; op: string; payload?: unknown };

let calls: Call[] = [];

const COURSE = '11111111-1111-4111-8111-111111111111';
const OTHER_COURSE = '33333333-3333-4333-8333-333333333333';
const ACTIVE_PLAN = '22222222-2222-4222-8222-222222222222';
const CLOSED_PLAN = '44444444-4444-4444-8444-444444444444';
const FOREIGN_PLAN = '55555555-5555-4555-8555-555555555555';

const TABLES: Record<string, unknown[]> = {};

function makeChain(table: string) {
  let mode: 'select' | 'insert' = 'select';
  const chain: Record<string, unknown> = {};
  const self = () => chain;
  chain.select = self;
  chain.eq = self;
  chain.in = self;
  chain.order = self;
  chain.limit = self;
  chain.delete = () => chain;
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
    if (mode === 'insert') return { data: [{ id: 'order-1' }], error: null };
    return { data: TABLES[table] ?? [], error: null };
  };
  chain.maybeSingle = async () => {
    const rows = TABLES[table] ?? [];
    return { data: rows[0] ?? null, error: null };
  };
  chain.single = async () => {
    if (mode === 'insert') return { data: { id: 'order-1' }, error: null };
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
      return { data: null, error: null };
    },
  },
}));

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

async function post(body: unknown) {
  const res = await POST(makeRequest(body));
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

describe('a plan id the client named but the course cannot sell', () => {
  beforeEach(() => {
    calls = [];
    // The course is priced by plans, so its own price field is 0 — the value that used to leak.
    TABLES.subjects = [
      { id: COURSE, name: 'أساسيات', teacher_id: 'teacher-1', price: 0, currency: 'EGP', is_paused: false, subscription_open: true },
      { id: OTHER_COURSE, name: 'تاني', teacher_id: 'teacher-1', price: 0, currency: 'EGP', is_paused: false, subscription_open: true },
    ];
    TABLES.teacher_student_links = [{ teacher_id: 'teacher-1' }];
    TABLES.orders = [];
    TABLES.subject_students = [];
    TABLES.fee_catalog = [];
    TABLES.subject_subscription_plans = [
      { id: ACTIVE_PLAN, subject_id: COURSE, period_type: 'monthly', period_label: 'شهر', duration_days: 30, price: 1000, is_active: true, sort_order: 1 },
      { id: CLOSED_PLAN, subject_id: COURSE, period_type: 'term', period_label: 'ترم', duration_days: 120, price: 100, is_active: false, sort_order: 2 },
      { id: FOREIGN_PLAN, subject_id: OTHER_COURSE, period_type: 'monthly', period_label: 'شهر', duration_days: 30, price: 500, is_active: true, sort_order: 1 },
    ];
  });

  it('refuses a switched-off plan instead of pricing the course at zero', async () => {
    const { status, body } = await post({ subjectIds: [COURSE], planIds: { [COURSE]: CLOSED_PLAN } });

    expect(status).toBe(400);
    expect(String(body.error)).toContain('غير مفعّلة');
    expect(body.unavailable_plan_ids).toEqual([CLOSED_PLAN]);
    // Nothing was created, and no activation was called: the course was not given away.
    expect(calls.some((c) => c.table === 'orders' && c.op === 'insert')).toBe(false);
    expect(calls.some((c) => c.table === 'rpc')).toBe(false);
  });

  it('refuses a plan that belongs to another course', async () => {
    const { status, body } = await post({ subjectIds: [COURSE], planIds: { [COURSE]: FOREIGN_PLAN } });

    expect(status).toBe(400);
    expect(body.unavailable_plan_ids).toEqual([FOREIGN_PLAN]);
    expect(calls.some((c) => c.table === 'rpc')).toBe(false);
  });

  it('refuses a switched-off plan sent as the single planId', async () => {
    const { status } = await post({ subjectIds: [COURSE], planId: CLOSED_PLAN });
    expect(status).toBe(400);
    expect(calls.some((c) => c.table === 'rpc')).toBe(false);
  });

  it('still prices the course from its active plan when no plan id is sent', async () => {
    const { status } = await post({ subjectIds: [COURSE] });

    expect(status).toBe(200);
    // The order that was written carries the active plan's price, not the course's zero field.
    const inserted = calls.find((c) => c.table === 'orders' && c.op === 'insert');
    const payload = inserted?.payload as Record<string, unknown> | undefined;
    expect(Number(payload?.amount)).toBe(1000);
  });
});

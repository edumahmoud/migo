import { beforeEach, describe, expect, test, mock } from 'bun:test';
import { withGetSupabaseServerClient } from '@/lib/__tests__/supabase-server-mock';
import * as __realAuthHelpers from '@/lib/auth-helpers';

/**
 * A grant is access, not money. These tests run the three write paths that
 * create, review and expire a granted seat and record every table they touch,
 * so "the grants system never touches the finances" is proven at the write
 * level instead of argued from the UI.
 */

const MONEY_TABLES = [
  'orders',
  'payments',
  'refunds',
  'financial_ledger',
  'financial_events',
  'teacher_payouts',
  'teacher_debits',
  'teacher_balances',
  'wallet_transactions',
  'transactions',
  'gateway_events',
];

const touched: Array<{ table: string; op: string }> = [];
const notifications: Array<{ userId: string; title: string }> = [];
const fetchCalls: unknown[] = [];
const subjectStudentRows: Array<Record<string, unknown>> = [];
const singleRow: Record<string, unknown> = { users: null, subjects: null, subject_students: null };

const student = { id: 'student-1', name: 'طالب', email: 's@x', student_code: 'S-1', account_status: 'active' };
const subject = { id: 'subject-1', name: 'كيمياء', price: 100, currency: 'EGP', teacher_id: 'teacher-1' };

function makeClient() {
  const single: Record<string, unknown> = {
    users: student,
    subjects: subject,
    subject_students: singleRow.subject_students,
  };
  const list: Record<string, unknown> = {
    users: [student],
    subjects: [subject],
    subject_students: subjectStudentRows,
    audit_events: [],
    notifications: [],
    push_subscriptions: [],
  };
  return {
    from(table: string) {
      const target: Record<string, unknown> = {};
      let proxy: Record<string, unknown> = target;
      const handler: ProxyHandler<Record<string, unknown>> = {
        get(_target, prop) {
          if (prop === 'then') {
            return (resolve: (value: unknown) => unknown) =>
              Promise.resolve({ data: list[table] ?? [], error: null, count: 0 }).then(resolve);
          }
          if (['insert', 'update', 'upsert', 'delete', 'rpc'].includes(String(prop))) {
            return () => {
              touched.push({ table, op: String(prop) });
              return proxy;
            };
          }
          if (prop === 'maybeSingle' || prop === 'single') {
            touched.push({ table, op: 'read' });
            return async () => ({ data: (table === 'subject_students' ? singleRow.subject_students : single[table]) ?? null, error: null });
          }
          return () => {
            touched.push({ table, op: 'read' });
            return proxy;
          };
        },
      };
      proxy = new Proxy(target, handler);
      return proxy;
    },
    auth: { getUser: async () => ({ data: { user: { id: 'admin-1' } }, error: null }) },
  };
}

mock.module('@/lib/supabase-server', () => withGetSupabaseServerClient({ supabaseServer: makeClient() }));
mock.module('@/lib/auth-helpers', () => ({
  ...__realAuthHelpers,
  // A partial mock is process-wide in bun: anything the module exports that another
  // route under test imports has to be here too, or that route fails to load.
  authenticateRequest: async () => ({ success: true, user: { id: 'admin-1' } }),
  requireAdmin: async () => ({ success: true, user: { id: 'admin-1' } }),
  requireCapability: async () => ({ success: true, user: { id: 'admin-1' }, role: 'superadmin', capabilities: [] }),
  authErrorResponse: () => new Response('unauthorized', { status: 401 }),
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
mock.module('@/lib/notifications-service', () => ({
  notifyUser: async (userId: string, _type: string, title: string) => {
    notifications.push({ userId, title });
    return true;
  },
}));

const grantRoute = await import('@/app/api/admin/enrollments/grant/route');
const reviewRoute = await import('@/app/api/admin/enrollments/[id]/review/route');
const expireRoute = await import('@/app/api/cron/expire-grants/route');

const grantRequest = (body: unknown) =>
  ({ json: async () => body, nextUrl: { searchParams: new URLSearchParams() } }) as never;

beforeEach(() => {
  touched.length = 0;
  notifications.length = 0;
  fetchCalls.length = 0;
  subjectStudentRows.length = 0;
  singleRow.subject_students = null;
  globalThis.fetch = (async (...args: unknown[]) => {
    fetchCalls.push(args);
    return new Response('{}', { status: 200 });
  }) as typeof fetch;
});

function expectNoMoney() {
  const money = touched.filter((t) => MONEY_TABLES.includes(t.table));
  expect(money).toEqual([]);
  expect(fetchCalls).toEqual([]);
}

describe('a grant never touches the finances', () => {
  test('creating a grant writes the seat, the audit row and the notification only', async () => {
    const res = await grantRoute.POST(
      grantRequest({ studentCodes: ['S-1'], courseCode: 'CHEM-1', duration: { unit: 'month' } }),
    );
    expect(res.status).toBe(200);
    expectNoMoney();

    const written = touched.filter((t) => t.op !== 'read').map((t) => `${t.table}:${t.op}`);
    expect(written).toContain('subject_students:upsert');
    expect(written).toContain('audit_events:insert');
    for (const write of written) {
      expect(['subject_students:upsert', 'audit_events:insert']).toContain(write);
    }
  });

  test('reviewing an enrolment writes the seat only', async () => {
    singleRow.subject_students = { id: 'ss-1', subject_id: 'subject-1', student_id: 'student-1', status: 'pending', enrollment_method: 'teacher_add' };
    const res = await reviewRoute.POST(
      { json: async () => ({ action: 'approve' }) } as never,
      { params: Promise.resolve({ id: 'ss-1' }) } as never,
    );
    expect(res.status).toBe(200);
    expectNoMoney();
    for (const write of touched.filter((t) => t.op !== 'read')) {
      expect(['subject_students:update', 'notifications:insert']).toContain(`${write.table}:${write.op}`);
    }
  });

  test('the expiry cron closes the seat and notifies, and nothing else', async () => {
    subjectStudentRows.push({ id: 'ss-1', student_id: 'student-1', subject_id: 'subject-1' });
    process.env.CRON_SECRET = 'test-secret';
    const res = await expireRoute.GET(
      { headers: new Headers({ authorization: 'Bearer test-secret' }) } as never,
    );
    expect(res.status).toBe(200);
    expectNoMoney();
    const written = touched.filter((t) => t.op !== 'read').map((t) => `${t.table}:${t.op}`);
    expect(written).toEqual(['subject_students:update']);
    expect(notifications.length).toBe(1);
  });

  test('no grant path even reads a money table', async () => {
    await grantRoute.POST(grantRequest({ studentCodes: ['S-1'], courseCode: 'CHEM-1' }));
    const readTables = new Set(touched.map((t) => t.table));
    for (const table of MONEY_TABLES) expect(readTables.has(table)).toBe(false);
  });
});

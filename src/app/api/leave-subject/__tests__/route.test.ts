import { withGetSupabaseServerClient } from '@/lib/__tests__/supabase-server-mock';
import { describe, it, expect, mock, beforeEach } from 'bun:test';

const state: {
  tables: string[];
  audits: Array<Record<string, unknown>>;
  enrollment: Record<string, unknown> | null;
  deleted: boolean;
} = { tables: [], audits: [], enrollment: null, deleted: false };

mock.module('@/lib/supabase-server', () => {
  const make = (table: string) => {
    const q: Record<string, unknown> = {};
    let mode: 'select' | 'delete' | 'insert' = 'select';
    q.select = () => { mode = 'select'; return q; };
    q.delete = () => { mode = 'delete'; return q; };
    q.insert = async (row: Record<string, unknown>) => { state.audits.push(row); return { error: null }; };
    q.eq = () => q;
    // Only the two tables this route reads have rows. Everything else must answer
    // empty: the old fake answered every table with the enrolment, so the ban
    // lookup (`banned_users`) read a row and the route refused with 403.
    const answer = () =>
      table === 'users'
        ? { id: 's1', role: 'student' }
        : table === 'subject_students'
          ? state.enrollment
          : null;
    q.single = async () => ({ data: answer(), error: null });
    q.maybeSingle = async () => ({ data: answer(), error: null });
    q.then = (resolve: (v: unknown) => unknown) => {
      if (mode === 'delete') {
        state.deleted = true;
        return Promise.resolve({ error: null }).then(resolve);
      }
      return Promise.resolve({ data: answer(), error: null }).then(resolve);
    };
    return q;
  };
  return withGetSupabaseServerClient({
    supabaseServer: {
      auth: {
        getUser: async () => ({ data: { user: { id: 's1', email: 's@x' } }, error: null }),
        // The shared auth helper asks for the caller's authenticator factors before it
        // lets a request through. Without this the read throws, the helper cannot tell
        // whether MFA applies, and it refuses with a retryable error.
        admin: { mfa: { listFactors: async () => ({ data: { factors: [] }, error: null }) } },
      },
      from(table: string) {
        state.tables.push(table);
        return make(table);
      },
    },
    getSupabaseServerClient: async () => ({ auth: { getUser: async () => ({ data: { user: null }, error: null }) } }),
  });
});

const { POST } = await import('../route');
const call = (body: unknown) =>
  POST(new Request('http://localhost/api/leave-subject', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer tok' },
    body: JSON.stringify(body),
  }) as never);

const MONEY_TABLES = ['refunds', 'financial_ledger', 'financial_events', 'payment_gateways', 'payment_gateway_audit_log', 'orders'];

beforeEach(() => {
  state.tables = [];
  state.audits = [];
  state.deleted = false;
  state.enrollment = { status: 'approved', subject_id: 'sub-1', enrollment_method: 'admin_grant' };
});

describe('leaving a course moves no money', () => {
  it('leaving a granted course deletes the enrolment and touches no money table', async () => {
    const res = await call({ action: 'leave', subjectId: 'sub-1' });
    expect(res.status).toBe(200);
    expect(state.deleted).toBe(true);
    expect(state.tables).toContain('subject_students');
    for (const t of MONEY_TABLES) expect(state.tables).not.toContain(t);
  });

  it('records the departure in the audit trail, marked as no money moved', async () => {
    await call({ action: 'leave', subjectId: 'sub-1' });
    const audit = state.audits.find((a) => a.action === 'student_left_subject');
    expect(audit).toBeDefined();
    expect((audit?.after_data as { money_moved?: boolean }).money_moved).toBe(false);
    expect((audit?.after_data as { enrollment_method?: string }).enrollment_method).toBe('admin_grant');
  });

  it('leaving a paid course is the same: no refund, no ledger row', async () => {
    state.enrollment = { status: 'approved', subject_id: 'sub-1', enrollment_method: 'self_paid' };
    const res = await call({ action: 'leave', subjectId: 'sub-1' });
    expect(res.status).toBe(200);
    expect(state.deleted).toBe(true);
    for (const t of MONEY_TABLES) expect(state.tables).not.toContain(t);
    const audit = state.audits.find((a) => a.action === 'student_left_subject');
    expect((audit?.after_data as { enrollment_method?: string }).enrollment_method).toBe('self_paid');
  });
});

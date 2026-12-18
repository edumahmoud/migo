import { describe, it, expect, mock } from 'bun:test';
import { NextRequest } from 'next/server';

// ---- mocks ---------------------------------------------------------------
mock.module('@/lib/auth-helpers', () => ({
  ...__realAuthHelpers,
  requireAdmin: async () => ({ success: true, user: { id: 'admin-1', role: 'admin' }, role: 'admin' }),
  requireCapability: async () => ({ success: true, user: { id: 'admin-1' }, role: 'superadmin', capabilities: [] }),
  authErrorResponse: (a: { status: number }) => new Response('x', { status: a.status }),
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

mock.module('@/lib/finance/refund-request-details', () => ({
  enrichRefundRequests: async (rows: unknown[]) => rows,
}));

/** The filter the route sent to PostgREST, captured so the test can assert it. */
const seen = { in: [] as Array<{ column: string; values: string[] }>, eq: [] as Array<{ column: string; value: string }> };

const ROWS = [
  {
    id: 'req-pending', order_id: 'order-1', student_id: 'st-1', subject_id: 'sub-1', teacher_id: 'te-1',
    ledger_id: 'led-1', reason: 'طلب الطالب', status: 'pending', created_at: '2026-12-10T09:00:00Z',
    reviewed_at: null, review_note: null, execution_status: null, execution_error: null, last_execution_at: null,
  },
  {
    id: 'req-approved-failed', order_id: 'order-2', student_id: 'st-2', subject_id: 'sub-2', teacher_id: 'te-2',
    ledger_id: 'led-2', reason: 'طلب الطالب', status: 'approved', created_at: '2026-12-09T09:00:00Z',
    reviewed_at: '2026-12-09T10:00:00Z', review_note: null, execution_status: 'failed',
    execution_error: 'Not authorized to perform this action', last_execution_at: '2026-12-09T10:05:00Z',
  },
];

// A generic thenable chain so this mock never breaks another file that shares the
// module cache: every call resolves to an empty result unless the test reads it.
mock.module('@/lib/supabase-server', () => {
  const makeChain = (): unknown => {
    const chain: Record<string, unknown> = {};
    const self = () => chain;
    for (const m of ['select', 'eq', 'in', 'order', 'limit', 'update', 'delete', 'upsert', 'insert']) chain[m] = self;
    chain.in = (column: string, values: string[]) => {
      seen.in.push({ column, values });
      return chain;
    };
    chain.eq = (column: string, value: string) => {
      seen.eq.push({ column, value });
      return chain;
    };
    chain.limit = async () => ({ data: ROWS, error: null });
    chain.maybeSingle = async () => ({ data: null, error: null });
    chain.single = async () => ({ data: null, error: null });
    chain.then = (resolve: (v: unknown) => unknown) => Promise.resolve({ data: ROWS, error: null }).then(resolve);
    return chain;
  };
  return { supabaseServer: { from: () => makeChain() } };
});

import { GET } from '../route';
import * as __realAuthHelpers from '@/lib/auth-helpers';

describe('GET /api/admin/refund-requests', () => {
  it('lists pending requests and approved ones whose refund has not gone through', async () => {
    const res = await GET(new NextRequest('http://localhost/api/admin/refund-requests'));
    const json = (await res.json()) as { success: boolean; requests: Array<{ id: string; status: string; execution_error: string | null }> };

    expect(json.success).toBe(true);
    // The approved-but-failed request must be here: this list is where its refusal
    // reason and its retry live, so filtering it out hides the only copy of both.
    expect(json.requests.map((r) => r.id)).toEqual(['req-pending', 'req-approved-failed']);
    expect(json.requests[1].execution_error).toBe('Not authorized to perform this action');

    const statusFilter = seen.in.find((f) => f.column === 'status');
    expect(statusFilter?.values).toEqual(['pending', 'approved']);
  });
});

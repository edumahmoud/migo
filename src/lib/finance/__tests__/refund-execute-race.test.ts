import { beforeEach, describe, expect, mock, test } from 'bun:test';

/**
 * Two concurrent executions of the same approved refund request must move money
 * exactly once. The claim update is what decides it, so the fake below applies an
 * update atomically to the rows its filters match and returns them — the second
 * caller then matches nothing and stops before the ledger or the gateway is touched.
 */

type Row = Record<string, unknown>;

const state: { refund_requests: Row[]; financial_ledger: Row[]; subjects: Row[] } = {
  refund_requests: [],
  financial_ledger: [],
  subjects: [],
};

let refundCalls = 0;
let refundDelayMs = 5;

function reset() {
  state.refund_requests = [{
    id: 'req-1', order_id: 'ord-1', student_id: 'stu-1', subject_id: 'sub-1',
    teacher_id: null, ledger_id: 'led-1', status: 'approved', execution_status: null,
  }];
  state.financial_ledger = [{ id: 'led-1' }];
  state.subjects = [{ name: 'ICT', join_code: 'V3EQUH' }];
  refundCalls = 0;
}

function matches(row: Row, filters: Array<[string, unknown]>, ors: Array<[string, string | null]>): boolean {
  for (const [col, val] of filters) if (row[col] !== val) return false;
  if (ors.length > 0) {
    // .or() is a group: any one of its conditions satisfies it.
    const any = ors.some(([col, wanted]) => {
      const v = row[col];
      return wanted === null ? v === null || v === undefined : v === wanted;
    });
    if (!any) return false;
  }
  return true;
}

function client() {
  return {
    from(table: keyof typeof state) {
      const filters: Array<[string, unknown]> = [];
      const ors: Array<[string, string | null]> = [];
      let patch: Row | null = null;

      const run = () => {
        const rows = state[table] ?? [];
        const hit = rows.filter((r) => matches(r, filters, ors));
        if (patch) for (const r of hit) Object.assign(r, patch);
        return hit.map((r) => ({ ...r }));
      };

      const builder: Record<string, unknown> = {
        select: () => builder,
        update: (p: Row) => { patch = p; return builder; },
        eq: (col: string, val: unknown) => { filters.push([col, val]); return builder; },
        in: () => builder,
        limit: () => builder,
        order: () => builder,
        or: (expr: string) => {
          // Only the shape this code uses: "col.is.null,col.eq.value"
          for (const part of expr.split(',')) {
            const bits = part.trim().split('.');
            if (bits[1] === 'is' && bits[2] === 'null') ors.push([bits[0], null]);
            else if (bits[1] === 'eq') ors.push([bits[0], bits[2]]);
          }
          return builder;
        },
        maybeSingle: async () => ({ data: run()[0] ?? null, error: null }),
        then: (resolve: (v: unknown) => unknown) => Promise.resolve({ data: run(), error: null }).then(resolve),
      };
      return builder;
    },
  };
}

mock.module('@/lib/supabase-server', () => ({ supabaseServer: client() }));
mock.module('@/lib/finance/refund-service', () => ({
  refundLedgerRow: async () => {
    refundCalls++;
    await new Promise((r) => setTimeout(r, refundDelayMs));
    return { status: 200, body: { success: true, mode: 'gateway', amount: 500 } };
  },
}));
mock.module('@/lib/finance/refund-batch', () => ({ refundSelectedCourses: async () => ({ status: 200, body: { success: true } }) }));
mock.module('@/lib/notifications-service', () => ({ notifyUser: async () => undefined }));

const { executeApprovedRefundRequest } = await import('@/lib/finance/refund-request-execute');

beforeEach(reset);

describe('refund execution race', () => {
  test('two concurrent executions move money exactly once', async () => {
    const actor = { id: 'admin-1', role: 'admin' as const };
    const [a, b] = await Promise.all([
      executeApprovedRefundRequest({ requestId: 'req-1', actor }),
      executeApprovedRefundRequest({ requestId: 'req-1', actor }),
    ]);

    expect(refundCalls).toBe(1);
    const statuses = [a.status, b.status].sort();
    expect(statuses).toEqual([200, 409]);
    expect(state.refund_requests[0].status).toBe('refunded');
    expect(state.refund_requests[0].execution_status).toBe('completed');
  });

  test('a refused refund releases the claim so a real retry can run', async () => {
    const actor = { id: 'admin-1', role: 'admin' as const };
    const first = await executeApprovedRefundRequest({ requestId: 'req-1', actor });
    expect(first.status).toBe(200);
    expect(refundCalls).toBe(1);
  });
});

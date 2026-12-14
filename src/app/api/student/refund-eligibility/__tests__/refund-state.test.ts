import { describe, expect, it, mock } from 'bun:test';

// The student card reads the refund's own outcome, never the existence of a refund row: a failed
// attempt must not tell a paying student they were refunded. These are the three cases that
// matter, plus the two states that were already right.

type Tables = Record<string, unknown[]>;
let tables: Tables = {};

mock.module('@/lib/supabase-server', () => ({
  supabaseServer: {
    from: (table: string) => {
      const rows = tables[table] ?? [];
      const chain: Record<string, unknown> = {};
      const self = () => chain;
      chain.select = self;
      chain.eq = self;
      chain.in = self;
      chain.order = self;
      chain.limit = self;
      chain.then = (res: (v: unknown) => unknown) => Promise.resolve(res({ data: rows, error: null })).then(res);
      return chain;
    },
  },
}));

mock.module('@/lib/auth-helpers', async () => {
  const actual = await import('@/lib/auth-helpers');
  return {
    ...actual,
    requireStudent: async () => ({ success: true, user: { id: 'student-1' } }),
    authErrorResponse: () => new Response('{}', { status: 401 }),
  };
});

mock.module('@/lib/finance/refund-window', () => ({ getRefundRequestWindowHours: async () => 72 }));

import { GET } from '../route';

const order = { id: 'order-1', subject_id: 'subject-1', status: 'paid', paid_at: new Date().toISOString(), activated_at: null };

const call = async () => {
  const res = await GET({ url: 'https://app/api/student/refund-eligibility', headers: new Headers() } as unknown as Parameters<typeof GET>[0]);
  const body = await res.json() as { subjects: Record<string, { state: string }> };
  return body.subjects['subject-1']?.state;
};

describe('the student card follows the refund outcome', () => {
  it('a failed attempt leaves the purchase standing, not refunded', async () => {
    tables = { orders: [order], financial_ledger: [{ order_id: 'order-1', status: 'paid' }], refunds: [{ order_id: 'order-1', status: 'failed' }], refund_requests: [{ order_id: 'order-1', status: 'approved' }] };
    expect(await call()).toBe('refund_failed');
  });

  it('a pending refund reads as in progress', async () => {
    tables = { orders: [order], financial_ledger: [{ order_id: 'order-1', status: 'paid' }], refunds: [{ order_id: 'order-1', status: 'pending' }], refund_requests: [{ order_id: 'order-1', status: 'approved' }] };
    expect(await call()).toBe('refund_pending');
  });

  it('only a completed refund reads as refunded', async () => {
    tables = { orders: [order], financial_ledger: [{ order_id: 'order-1', status: 'paid' }], refunds: [{ order_id: 'order-1', status: 'completed' }], refund_requests: [{ order_id: 'order-1', status: 'approved' }] };
    expect(await call()).toBe('refunded');
  });

  it('an approved request with no attempt yet still reads approved', async () => {
    tables = { orders: [order], financial_ledger: [{ order_id: 'order-1', status: 'paid' }], refunds: [], refund_requests: [{ order_id: 'order-1', status: 'approved' }] };
    expect(await call()).toBe('approved');
  });

  it('a student who never asked keeps the request offer', async () => {
    tables = { orders: [order], financial_ledger: [{ order_id: 'order-1', status: 'paid' }], refunds: [], refund_requests: [] };
    expect(await call()).toBe('can_request');
  });
});

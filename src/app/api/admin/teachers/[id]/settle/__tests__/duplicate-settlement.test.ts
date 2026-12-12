/**
 * Two settlements for the same payable rows must never both be recorded.
 *
 * These are synthetic: the database is a fake that behaves like the real
 * constraints (UNIQUE(idempotency_key), UNIQUE(ledger_id)), and the route is
 * called twice with the same body the way a double click or a second admin
 * would. The point is what the route does when the second call loses the race:
 * it must answer 409, must not leave a second payout looking completed, and
 * must not mark ledger rows settled for a payout that was not written.
 */
import { describe, it, expect, mock, beforeEach } from 'bun:test';
import { NextRequest } from 'next/server';
import { withGetSupabaseServerClient } from '@/lib/__tests__/supabase-server-mock';

const LEDGER_ROWS = [
  { id: 'led-1', teacher_share: 300 },
  { id: 'led-2', teacher_share: 300 },
];

const state: {
  payouts: Array<{ id: string; idempotency_key: string; status: string; failure_reason?: string }>;
  links: Array<{ id?: string; payout_id: string; ledger_id: string }>;
  ledgerSettled: string[];
  deletedPayouts: string[];
  failLinkOnce: boolean;
} = { payouts: [], links: [], ledgerSettled: [], deletedPayouts: [], failLinkOnce: false };

function chain(table: string) {
  const api: Record<string, unknown> = {};
  const self = () => api;
  api.select = self;
  api.eq = self;
  api.lte = self;
  api.in = self;
  api.order = self;
  api.limit = self;
  api.maybeSingle = async () => {
    if (table === 'users') return { data: { auto_payout_enabled: false }, error: null };
    if (table === 'teacher_payout_methods') return { data: null, error: null };
    return { data: null, error: null };
  };
  api.single = async () => ({ data: null, error: null });
  api.insert = (row: Record<string, unknown>) => {
    if (table === 'teacher_payouts') {
      const key = String(row.idempotency_key);
      if (state.payouts.some((p) => p.idempotency_key === key)) {
        return { select: () => ({ single: async () => ({ data: null, error: { code: '23505', message: 'duplicate key' } }) }) };
      }
      const created = { id: `payout-${state.payouts.length + 1}`, idempotency_key: key, status: String(row.status) };
      state.payouts.push(created);
      return { select: () => ({ single: async () => ({ data: { id: created.id }, error: null }) }) };
    }
    if (table === 'teacher_payout_ledger_entries') {
      const ledgerId = String(row.ledger_id);
      if (state.links.some((l) => l.ledger_id === ledgerId) || state.failLinkOnce) {
        state.failLinkOnce = false;
        const err = { code: '23505', message: 'duplicate key value violates unique constraint' };
        return { select: () => ({ single: async () => ({ data: null, error: err }) }), then: (r: (v: unknown) => void) => r({ data: null, error: err }) };
      }
      const linkId = `link-${state.links.length + 1}`;
      state.links.push({ id: linkId, payout_id: String(row.payout_id), ledger_id: ledgerId });
      return { select: () => ({ single: async () => ({ data: { id: linkId }, error: null }) }), then: (r: (v: unknown) => void) => r({ data: null, error: null }) };
    }
    return Promise.resolve({ data: null, error: null });
  };
  // Make the query builder awaitable: the route does `const { data } = await
  // supabase.from(...).select(...).eq(...)...`, so the chain must resolve.
  (api as { then?: unknown }).then = (resolve: (v: unknown) => void) => {
    if (table === 'financial_ledger') return resolve({ data: LEDGER_ROWS, error: null });
    if (table === 'teacher_payout_ledger_entries') return resolve({ data: [], error: null });
    return resolve({ data: [], error: null });
  };
  api.delete = () => ({
    in: async (_field: string, ids: string[]) => {
      if (table === 'teacher_payout_ledger_entries') state.links = state.links.filter((l) => !ids.includes(l.id ?? ''));
      return { data: null, error: null };
    },
    eq: async (field: string, value: string) => {
      if (table === 'teacher_payouts' && field === 'id') {
        const idx = state.payouts.findIndex((p) => p.id === value);
        if (idx >= 0) state.payouts.splice(idx, 1);
        state.deletedPayouts.push(value);
      }
      return { data: null, error: null };
    },
  });
  api.update = (row: Record<string, unknown>) => {
    let target: string | null = null;
    const builder: Record<string, unknown> = {};
    builder.eq = (field: string, value: string) => {
      if (field === 'id') target = value;
      return builder;
    };
    builder.then = (resolve: (v: unknown) => void) => {
      if (table === 'teacher_payouts' && target) {
        const payout = state.payouts.find((p) => p.id === target);
        if (payout) {
          if (typeof row.status === 'string') payout.status = row.status;
          if (typeof row.failure_reason === 'string') payout.failure_reason = row.failure_reason;
        }
      }
      if (table === 'financial_ledger' && target) state.ledgerSettled.push(target);
      return resolve({ data: null, error: null });
    };
    return builder;
  };
  return api;
}

mock.module('@/lib/supabase-server', () => withGetSupabaseServerClient({
  supabaseServer: {
    from: (t: string) => chain(t),
    rpc: async () => ({ data: 0, error: null }),
  },
}));

mock.module('@/lib/auth-helpers', () => ({
  requireAdmin: async () => ({ success: true, user: { id: 'admin-1' } }),
  authErrorResponse: () => new Response('no', { status: 401 }),
}));
mock.module('@/lib/finance/refund-window', () => ({ refundWindowCutoffIso: async () => '2030-01-01T00:00:00.000Z' }));
mock.module('@/lib/finance/teacher-debits', () => ({
  getOpenDebitCents: async () => 0,
  applyDebitsFromPayout: async () => {},
  toCents: (n: number) => Math.round(n * 100),
  fromCents: (c: number) => c / 100,
}));
mock.module('@/lib/payment/payout-domain/adapters/kashier-transfer-config', () => ({ getKashierTransferConfig: () => null }));
mock.module('@/lib/payment/payout-domain/adapters/paymob-payout-config', () => ({ isAutoPayoutLive: () => false }));
mock.module('@/lib/payment/payout-domain/auto-payout-run', () => ({ runAutoPayout: async () => ({ status: 'skipped', issues: ['off'] }) }));
mock.module('@/lib/notifications-service', () => ({ notifyUser: async () => {} }));
mock.module('@/lib/payment/logger', () => ({ logPaymentEvent: () => {} }));

// The ledger reads need real rows, so the fake above is widened here.
mock.module('@/lib/finance/settlement-plan', () => ({
  pickWholeEntries: (rows: Array<{ id: string; teacher_share: number }>) => ({ picked: rows }),
  splitSettlement: ({ grossCents }: { grossCents: number }) => ({ transferCents: grossCents, withheldCents: 0 }),
}));

async function callSettle() {
  const { POST } = await import('../route');
  const req = new NextRequest('http://localhost/api/admin/teachers/t-1/settle', {
    method: 'POST',
    body: JSON.stringify({ amount: 600, fee_bearer: 'platform' }),
    headers: { 'Content-Type': 'application/json' },
  });
  return POST(req, { params: Promise.resolve({ id: 't-1' }) });
}

beforeEach(() => {
  state.payouts = [];
  state.links = [];
  state.ledgerSettled = [];
  state.deletedPayouts = [];
  state.failLinkOnce = false;
});

describe('manual settlement duplicate protection', () => {
  it('records one payout when the same settlement is submitted twice', async () => {
    const first = await callSettle();
    const second = await callSettle();
    expect(state.payouts.length).toBe(1);
    expect(second.status).toBe(409);
    expect(first.status).not.toBe(409);
  });

  it('rolls the whole settlement back when the rows were taken first', async () => {
    state.failLinkOnce = true;
    const res = await callSettle();
    expect(res.status).toBe(409);
    // All-or-nothing: no payout row left behind, no links, nothing settled.
    expect(state.payouts.length).toBe(0);
    expect(state.links.length).toBe(0);
    expect(state.ledgerSettled).toEqual([]);
    expect(state.deletedPayouts.length).toBe(1);
  });

  it('leaves no reservation behind on a partial overlap', async () => {
    // The first row reserves fine, the second was already taken by another payout.
    state.links.push({ payout_id: 'other-payout', ledger_id: 'led-2' });
    const res = await callSettle();
    expect(res.status).toBe(409);
    // Only the other payout's reservation survives; ours is gone entirely.
    expect(state.links.map((l) => ({ payout_id: l.payout_id, ledger_id: l.ledger_id }))).toEqual([{ payout_id: 'other-payout', ledger_id: 'led-2' }]);
    expect(state.ledgerSettled).toEqual([]);
    expect(state.payouts.length).toBe(0);
  });
});

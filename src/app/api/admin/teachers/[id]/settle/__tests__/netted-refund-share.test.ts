/**
 * A partial refund leaves the ledger row `paid`; the settlement must pay only
 * the netted share the statement shows, never the full share again.
 */
import { describe, it, expect, mock, beforeEach } from 'bun:test';
import { NextRequest } from 'next/server';
import { withGetSupabaseServerClient } from '@/lib/__tests__/supabase-server-mock';
import * as __realAuthHelpers from '@/lib/auth-helpers';

const state: { payoutAmount: number | null; linkAmount: number | null } = { payoutAmount: null, linkAmount: null };

function chain(table: string) {
  const api: Record<string, unknown> = {};
  const self = () => api;
  api.select = self; api.eq = self; api.lte = self; api.in = self; api.order = self; api.limit = self;
  api.maybeSingle = async () => (table === 'users' ? { data: { auto_payout_enabled: false }, error: null } : { data: null, error: null });
  api.single = async () => ({ data: null, error: null });
  api.insert = (row: Record<string, unknown>) => {
    if (table === 'teacher_payouts') {
      state.payoutAmount = Number(row.amount);
      return { select: () => ({ single: async () => ({ data: { id: 'payout-1' }, error: null }) }) };
    }
    if (table === 'teacher_payout_ledger_entries') {
      state.linkAmount = Number(row.amount_settled);
      return { select: () => ({ single: async () => ({ data: { id: 'link-1' }, error: null }) }) };
    }
    return Promise.resolve({ data: null, error: null });
  };
  api.update = () => { const b: Record<string, unknown> = {}; b.eq = () => b; b.then = (r: (v: unknown) => void) => r({ data: null, error: null }); return b; };
  (api as { then?: unknown }).then = (resolve: (v: unknown) => void) => {
    if (table === 'financial_ledger') {
      return resolve({ data: [{ id: 'L1', teacher_share: 300, gross_amount: 600, currency: 'EGP', status: 'paid', created_at: '2026-01-01T00:00:00Z' }], error: null });
    }
    if (table === 'refunds') return resolve({ data: [{ ledger_id: 'L1', amount: 300 }], error: null });
    if (table === 'teacher_payout_ledger_entries') return resolve({ data: [], error: null });
    return resolve({ data: [], error: null });
  };
  return api;
}

mock.module('@/lib/supabase-server', () => withGetSupabaseServerClient({ supabaseServer: { from: (t: string) => chain(t), rpc: async () => ({ data: 0, error: null }) } }));
mock.module('@/lib/auth-helpers', () => ({
  ...__realAuthHelpers,
  requireAdmin: async () => ({ success: true, user: { id: 'admin-1' } }),
  // the settle route now asks for the payouts.execute capability
  requireCapability: async () => ({ success: true, user: { id: 'admin-1' }, role: 'superadmin' }),
  authErrorResponse: () => new Response('no', { status: 401 }),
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
mock.module('@/lib/finance/refund-window', () => ({ refundWindowCutoffIso: async () => '2030-01-01T00:00:00.000Z' }));
mock.module('@/lib/finance/teacher-debits', () => ({ getOpenDebitCents: async () => 0, applyDebitsFromPayout: async () => {}, toCents: (n: number) => Math.round(n * 100), fromCents: (c: number) => c / 100 }));
mock.module('@/lib/payment/payout-domain/adapters/kashier-transfer-config', () => ({ getKashierTransferConfig: () => null }));
mock.module('@/lib/payment/payout-domain/adapters/paymob-payout-config', () => ({ isAutoPayoutLive: () => false }));
mock.module('@/lib/payment/payout-domain/auto-payout-run', () => ({ runAutoPayout: async () => ({ status: 'skipped', issues: ['off'] }) }));
mock.module('@/lib/notifications-service', () => ({ notifyUser: async () => {} }));
mock.module('@/lib/payment/logger', () => ({ logPaymentEvent: () => {} }));

// bun's mock.module is process-wide: another file loaded later in the same run can replace
// these modules. The route is imported inside the test, so re-register ours first.
const installMocks = () => {
  mock.module('@/lib/supabase-server', () => withGetSupabaseServerClient({ supabaseServer: { from: (t: string) => chain(t), rpc: async () => ({ data: 0, error: null }) } }));
  mock.module('@/lib/auth-helpers', () => ({
    requireAdmin: async () => ({ success: true, user: { id: 'admin-1' } }),
    requireCapability: async () => ({ success: true, user: { id: 'admin-1' }, role: 'superadmin' }),
    authErrorResponse: () => new Response('no', { status: 401 }),
  }));
};

beforeEach(() => { state.payoutAmount = null; state.linkAmount = null; installMocks(); });

describe('settlement of a partially refunded sale', () => {
  it('records only the netted share, not the full one', async () => {
    const { POST } = await import('../route');
    const req = new NextRequest('http://localhost/api/admin/teachers/t-1/settle', {
      method: 'POST',
      body: JSON.stringify({ amount: 300, fee_bearer: 'platform' }),
      headers: { 'Content-Type': 'application/json' },
    });
    await POST(req, { params: Promise.resolve({ id: 't-1' }) });
    // 300 share on a 600 sale, half refunded → 150 payable.
    expect(state.payoutAmount).toBe(150);
    expect(state.linkAmount).toBe(150);
  });
});

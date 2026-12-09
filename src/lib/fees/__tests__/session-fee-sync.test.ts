import { withGetSupabaseServerClient } from '@/lib/__tests__/supabase-server-mock';
// =====================================================
// v252 — session gateway fee sync
// =====================================================
// Verifies the server helper that keeps a checkout session's deducted
// (gateway) fees equal to the fee the gateway charges on the ONE
// transaction that pays the session.
//
// Scenario (the real Paymob card fee, 2.75% + 3 EGP):
//   400 + 300 in one session. Each order was snapshotted alone:
//   14.00 and 11.25 = 25.25. One transaction on 700 costs 22.25.
//   After the sync: 14.00 and 8.25 = 22.25 (the 3 EGP sits once, on the
//   larger order, so the cheaper course never shows a higher fee).
//
// mock.module replaces '@/lib/supabase-server' with a tiny in-memory
// order_fees table that supports the exact chain the helper uses
// (select/in/eq and update/eq/eq/eq).
// =====================================================

import { describe, it, expect, beforeEach, mock } from 'bun:test';

interface FeeRow {
  order_id: string;
  code: string;
  fee_kind: string;
  value: number;
  fixed_value: number;
  base_amount: number;
  calculated_amount: number;
  charge_mode: string;
}

let rows: FeeRow[] = [];
let writes: Array<{ order_id: string; code: string; calculated_amount: number }> = [];

function builder() {
  const filters: Array<(r: FeeRow) => boolean> = [];
  let patch: { calculated_amount?: number } | null = null;

  const run = () => {
    const matched = rows.filter((r) => filters.every((f) => f(r)));
    if (patch) {
      for (const r of matched) {
        Object.assign(r, patch);
        writes.push({ order_id: r.order_id, code: r.code, calculated_amount: r.calculated_amount });
      }
      return { data: null, error: null };
    }
    return { data: matched.map((r) => ({ ...r })), error: null };
  };

  const api: Record<string, unknown> = {
    select: () => api,
    update: (p: { calculated_amount?: number }) => { patch = p; return api; },
    in: (c: string, vals: unknown[]) => { filters.push((r) => vals.includes(r[c as keyof FeeRow])); return api; },
    eq: (c: string, v: unknown) => { filters.push((r) => r[c as keyof FeeRow] === v); return api; },
    then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(run()).then(res, rej),
  };
  return api;
}

mock.module('@/lib/supabase-server', () => withGetSupabaseServerClient(({
  supabaseServer: { from: () => builder() },
})));

const { syncSessionGatewayFees, restoreOrderGatewayFee } = await import('@/lib/fees/session-fee-sync');

const paymobRow = (orderId: string, base: number, amount: number): FeeRow => ({
  order_id: orderId,
  code: 'paymob',
  fee_kind: 'percentage',
  value: 2.75,
  fixed_value: 3,
  base_amount: base,
  calculated_amount: amount,
  charge_mode: 'deducted',
});

const total = () => Math.round(rows.reduce((s, r) => s + r.calculated_amount, 0) * 100) / 100;

describe('v252 syncSessionGatewayFees', () => {
  beforeEach(() => {
    rows = [paymobRow('order-a', 400, 14), paymobRow('order-b', 300, 11.25)];
    writes = [];
  });

  it('400 + 300 in one session records 22.25, not 25.25', async () => {
    const r = await syncSessionGatewayFees(['order-a', 'order-b']);
    expect(r.ok).toBe(true);
    expect(total()).toBe(22.25);
    // the larger order keeps its own 14.00, the smaller one carries its percentage only
    expect(rows.find((x) => x.order_id === 'order-a')!.calculated_amount).toBe(14);
    expect(rows.find((x) => x.order_id === 'order-b')!.calculated_amount).toBe(8.25);
    // only the row that had to change was written
    expect(writes).toEqual([{ order_id: 'order-b', code: 'paymob', calculated_amount: 8.25 }]);
  });

  it('a single order is left exactly as it was (400 -> 14.00, no write)', async () => {
    rows = [paymobRow('order-a', 400, 14)];
    const r = await syncSessionGatewayFees(['order-a']);
    expect(r.ok).toBe(true);
    expect(r.updated).toBe(0);
    expect(writes).toEqual([]);
    expect(rows[0].calculated_amount).toBe(14);
  });

  it('re-running the sync is idempotent', async () => {
    await syncSessionGatewayFees(['order-a', 'order-b']);
    writes = [];
    const again = await syncSessionGatewayFees(['order-a', 'order-b']);
    expect(again.ok).toBe(true);
    expect(again.updated).toBe(0);
    expect(total()).toBe(22.25);
  });

  it('an order leaving the session goes back to its own 14.00', async () => {
    await syncSessionGatewayFees(['order-a', 'order-b']);
    const restored = await restoreOrderGatewayFee('order-a');
    expect(restored.ok).toBe(true);
    expect(rows.find((x) => x.order_id === 'order-a')!.calculated_amount).toBe(14);
    // the remaining order is a single-order session again
    await syncSessionGatewayFees(['order-b']);
    expect(rows.find((x) => x.order_id === 'order-b')!.calculated_amount).toBe(11.25);
  });

  it('no deducted rows -> nothing to do', async () => {
    rows = [];
    const r = await syncSessionGatewayFees(['order-a']);
    expect(r.ok).toBe(true);
    expect(r.updated).toBe(0);
  });
});

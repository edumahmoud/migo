import { supabaseServer } from '@/lib/supabase-server';
import {
  allocateSessionDeductedFees,
  singleOrderDeductedFees,
  type AllocatedFee,
  type DeductedFeeSnapshot,
  type SessionOrderFees,
} from '@/lib/fees/session-fee-allocation';

/**
 * v252: keep the deducted (gateway) fee on the orders of a checkout session in
 * line with the fee the gateway charges on the ONE transaction that pays them.
 *
 * Called after a session is created (orders grouped) and after an order leaves
 * a session, so the recorded fees always add up to
 *   round(sum(orders) x value / 100 + fixed_value)
 * for the transaction actually charged.
 *
 * The largest order of the session carries the fixed part and the rounding
 * remainder, so callers pass the orders oldest first (ties on amount go to the
 * older order). Only rows that would change are written, and only on orders
 * that are still part of the session being formed — nothing historical is
 * touched.
 */

interface FeeRow {
  order_id: string;
  code: string;
  fee_kind: string;
  value: number | string;
  fixed_value: number | string | null;
  base_amount: number | string;
  calculated_amount: number | string;
}

async function fetchDeductedRows(orderIds: string[]): Promise<{ rows: FeeRow[]; error?: string }> {
  const { data, error } = await supabaseServer
    .from('order_fees')
    .select('order_id, code, fee_kind, value, fixed_value, base_amount, calculated_amount')
    .in('order_id', orderIds)
    .eq('charge_mode', 'deducted');
  if (error) return { rows: [], error: error.message };
  return { rows: (data ?? []) as FeeRow[] };
}

function toSessionOrders(orderIds: string[], rows: FeeRow[]): SessionOrderFees[] {
  const byOrder = new Map<string, SessionOrderFees>();
  for (const id of orderIds) byOrder.set(id, { orderId: id, deducted: [] });
  for (const r of rows) {
    const entry = byOrder.get(r.order_id);
    if (!entry) continue;
    const row: DeductedFeeSnapshot = {
      code: r.code,
      fee_kind: r.fee_kind,
      value: Number(r.value),
      fixed_value: Number(r.fixed_value ?? 0),
      base_amount: Number(r.base_amount),
      calculated_amount: Number(r.calculated_amount),
    };
    entry.deducted.push(row);
  }
  return orderIds.map((id) => byOrder.get(id)!).filter((o) => o.deducted.length > 0);
}

const same = (a: number, b: number) => Math.round(a * 100) === Math.round(b * 100);

async function writeAllocation(allocation: AllocatedFee[]): Promise<{ updated: number; error?: string }> {
  let updated = 0;
  for (const a of allocation) {
    if (same(a.calculatedAmount, a.previousAmount)) continue;
    const { error } = await supabaseServer
      .from('order_fees')
      .update({ calculated_amount: a.calculatedAmount })
      .eq('order_id', a.orderId)
      .eq('code', a.code)
      .eq('charge_mode', 'deducted');
    if (error) return { updated, error: error.message };
    updated += 1;
  }
  return { updated };
}

/** Reallocate the gateway fee across the orders of one checkout session. */
export async function syncSessionGatewayFees(orderIds: string[]): Promise<{ ok: boolean; updated: number; error?: string }> {
  try {
    if (orderIds.length === 0) return { ok: true, updated: 0 };
    const { rows, error } = await fetchDeductedRows(orderIds);
    if (error) return { ok: false, updated: 0, error };
    if (rows.length === 0) return { ok: true, updated: 0 };

    const allocation = allocateSessionDeductedFees(toSessionOrders(orderIds, rows));
    if (!allocation) return { ok: false, updated: 0, error: 'allocation_failed' };

    const written = await writeAllocation(allocation);
    return { ok: !written.error, updated: written.updated, error: written.error };
  } catch (err) {
    return { ok: false, updated: 0, error: err instanceof Error ? err.message : String(err) };
  }
}

/** Put one order back on the fee it would carry as its own transaction. */
export async function restoreOrderGatewayFee(orderId: string): Promise<{ ok: boolean; updated: number; error?: string }> {
  try {
    const { rows, error } = await fetchDeductedRows([orderId]);
    if (error) return { ok: false, updated: 0, error };
    if (rows.length === 0) return { ok: true, updated: 0 };

    const [order] = toSessionOrders([orderId], rows);
    if (!order) return { ok: true, updated: 0 };

    const written = await writeAllocation(singleOrderDeductedFees(order));
    return { ok: !written.error, updated: written.updated, error: written.error };
  } catch (err) {
    return { ok: false, updated: 0, error: err instanceof Error ? err.message : String(err) };
  }
}

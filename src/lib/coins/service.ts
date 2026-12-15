import { supabaseServer } from '@/lib/supabase-server';
import { chargeRefKey, coinsFor, type CoinAction } from './pricing';

/**
 * The Coins rail. Every function here touches coin_* tables only — never orders,
 * financial_ledger, refunds or the subscription activation RPC. That separation is the
 * whole point: a coin top-up must not move a course number, a teacher share or a payout.
 */

export interface CoinBalance {
  balance: number;
}

export async function getBalance(userId: string): Promise<number> {
  const { data } = await supabaseServer
    .from('coin_accounts')
    .select('balance')
    .eq('user_id', userId)
    .maybeSingle();
  return Number((data as { balance?: number } | null)?.balance ?? 0);
}

export interface SpendInput {
  userId: string;
  action: CoinAction;
  /** The produced item or request id: the same reference can only ever be charged once. */
  ref: string;
  chars?: number;
  questions?: number;
  pages?: number;
  note?: string;
}

export type SpendResult =
  | { ok: true; charged: boolean; coins: number; balance: number }
  | { ok: false; error: 'insufficient_balance'; coins: number; balance: number };

export async function spend(input: SpendInput): Promise<SpendResult> {
  const coins = coinsFor(input.action, input);
  const { data, error } = await supabaseServer.rpc('coin_spend', {
    p_user_id: input.userId,
    p_amount: coins,
    p_ref_key: chargeRefKey(input.action, input.ref),
    p_note: input.note ?? null,
  });
  if (error) throw new Error(`coin_spend failed: ${error.message}`);
  const res = (data ?? {}) as { ok?: boolean; charged?: boolean; balance?: number; error?: string };
  if (res.ok === false) {
    return { ok: false, error: 'insufficient_balance', coins, balance: Number(res.balance ?? 0) };
  }
  return { ok: true, charged: res.charged !== false, coins, balance: Number(res.balance ?? 0) };
}

export interface CreditInput {
  coinOrderId: string;
  providerTxnId?: string | null;
}

export async function creditFromPayment(input: CreditInput): Promise<{ credited: boolean; balance: number }> {
  const { data, error } = await supabaseServer.rpc('coin_credit_from_payment', {
    p_coin_order_id: input.coinOrderId,
    p_provider_txn_id: input.providerTxnId ?? null,
  });
  if (error) throw new Error(`coin_credit_from_payment failed: ${error.message}`);
  const res = (data ?? {}) as { ok?: boolean; credited?: boolean; balance?: number; error?: string };
  if (res.ok === false) throw new Error(`coin credit refused: ${res.error}`);
  return { credited: res.credited === true, balance: Number(res.balance ?? 0) };
}

export async function adminAdjust(input: {
  userId: string;
  delta: number;
  adminId: string;
  note: string;
  refKey: string;
}): Promise<{ ok: boolean; balance?: number; error?: string }> {
  const { data, error } = await supabaseServer.rpc('coin_admin_adjust', {
    p_user_id: input.userId,
    p_delta: input.delta,
    p_admin_id: input.adminId,
    p_note: input.note,
    p_ref_key: input.refKey,
  });
  if (error) return { ok: false, error: error.message };
  const res = (data ?? {}) as { ok?: boolean; balance?: number; error?: string };
  return { ok: res.ok === true, balance: Number(res.balance ?? 0), error: res.error };
}

export async function listPackages(audience: 'teacher' | 'student' | 'both') {
  const { data } = await supabaseServer
    .from('coin_packages')
    .select('id, name, coins, price_egp, currency, audience, sort_order')
    .eq('is_active', true)
    .in('audience', [audience, 'both'])
    .order('sort_order', { ascending: true });
  return (data ?? []) as Array<{
    id: string; name: string; coins: number; price_egp: number; currency: string; audience: string; sort_order: number;
  }>;
}

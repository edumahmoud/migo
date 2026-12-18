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
  /**
   * Only a provider-verified settlement passes this. It is the one way a cancelled order can still
   * be credited, so a top-up a human rejected by mistake does not keep the buyer's money forever.
   */
  allowCancelled?: boolean;
}

export async function creditFromPayment(input: CreditInput): Promise<{ credited: boolean; balance: number }> {
  const { data, error } = await supabaseServer.rpc('coin_credit_from_payment', {
    p_coin_order_id: input.coinOrderId,
    p_provider_txn_id: input.providerTxnId ?? null,
    p_allow_cancelled: input.allowCancelled === true,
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

export type HoldResult =
  | { ok: true; status: 'held' | 'settled' | 'released'; balance: number; replayed?: boolean }
  | { ok: false; error: 'insufficient_balance'; balance: number };

/** Hold the price of a job before it starts, so two requests cannot spend the same coins. */
export async function reserve(input: { userId: string; action: CoinAction; ref: string; chars?: number; questions?: number; pages?: number; note?: string }): Promise<HoldResult & { coins: number }> {
  const coins = coinsFor(input.action, input);
  const { data, error } = await supabaseServer.rpc('coin_reserve', {
    p_user_id: input.userId,
    p_amount: coins,
    p_ref_key: chargeRefKey(input.action, input.ref),
    p_note: input.note ?? null,
  });
  if (error) throw new Error(`coin_reserve failed: ${error.message}`);
  const res = (data ?? {}) as { ok?: boolean; status?: string; balance?: number; replayed?: boolean; error?: string };
  if (res.ok === false) return { ok: false, error: 'insufficient_balance', balance: Number(res.balance ?? 0), coins };
  return { ok: true, status: (res.status ?? 'held') as 'held' | 'settled' | 'released', balance: Number(res.balance ?? 0), replayed: res.replayed, coins };
}

/** Keep the hold once the job actually produced something. */
export async function settle(ref: string, action: CoinAction): Promise<{ settled: boolean; balance: number }> {
  const { data, error } = await supabaseServer.rpc('coin_settle', { p_ref_key: chargeRefKey(action, ref) });
  if (error) throw new Error(`coin_settle failed: ${error.message}`);
  const res = (data ?? {}) as { ok?: boolean; settled?: boolean; balance?: number; error?: string };
  if (res.ok === false) throw new Error(`coin_settle refused: ${res.error}`);
  return { settled: res.settled === true, balance: Number(res.balance ?? 0) };
}

/**
 * Give back coins that were charged for a job which then failed.
 *
 * `chargeCoins` debits immediately, so a failure after the debit needs an explicit reversal. It
 * writes its own ledger row (`reason: 'refund'`) so the balance is explainable later, and it is
 * keyed on the charge so a retried failure cannot refund twice.
 */
export async function refundSpend(input: {
  userId: string;
  coins: number;
  refKey: string;
  note: string;
}): Promise<{ refunded: boolean; balance: number }> {
  if (input.coins <= 0) return { refunded: false, balance: await getBalance(input.userId) };
  const { data, error } = await supabaseServer.rpc('coin_admin_adjust', {
    p_user_id: input.userId,
    p_delta: input.coins,
    p_admin_id: null,
    p_note: input.note,
    p_ref_key: `refund:${input.refKey}`,
  });
  if (error) throw new Error(`coin refund failed: ${error.message}`);
  const res = (data ?? {}) as { ok?: boolean; balance?: number };
  return { refunded: true, balance: Number(res.balance ?? 0) };
}

/** Give the hold back when the job failed — a failure costs nothing. */
export async function release(ref: string, action: CoinAction): Promise<{ released: boolean; balance: number }> {
  const { data, error } = await supabaseServer.rpc('coin_release', { p_ref_key: chargeRefKey(action, ref) });
  if (error) throw new Error(`coin_release failed: ${error.message}`);
  const res = (data ?? {}) as { ok?: boolean; released?: boolean; balance?: number };
  return { released: res.released === true, balance: Number(res.balance ?? 0) };
}

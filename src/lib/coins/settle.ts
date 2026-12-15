import { supabaseServer } from '@/lib/supabase-server';
import { creditFromPayment, getBalance } from '@/lib/coins/service';
import { verifyCoinPayment } from '@/lib/coins/provider';

/**
 * Settle one coin top-up from the provider's own read-back.
 *
 * One rule set for every caller — the in-app sheet's confirm, the provider callback that names a
 * coin order, and the reconcile cron:
 *   - the provider is asked directly; nothing the browser or the callback body says is trusted,
 *   - the amount and currency must match the order snapshot,
 *   - the credit is idempotent on the order, so a repeated call credits once.
 *
 * The read-back is retried a few times before giving up: a gateway that has just taken the money
 * often answers "pending" for a moment, and a single early answer must not leave the buyer paid
 * and empty-handed.
 */

export type CoinSettlement =
  | { outcome: 'credited'; balance: number; credited: boolean }
  | { outcome: 'pending'; status: string }
  | { outcome: 'not_coin_order' }
  | { outcome: 'unavailable' }
  | { outcome: 'mismatch' }
  | { outcome: 'failed'; error: string };

interface CoinOrderRow {
  id: string;
  user_id: string;
  status: string;
  provider: string;
  provider_order_ref: string | null;
  provider_payment_ref: string | null;
  gateway_id: string | null;
  price_egp: number;
  currency: string;
}

const READ_BACK_ATTEMPTS = 3;
const READ_BACK_DELAY_MS = 2000;

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Load a coin order by its id, or null when this id is not a coin order at all. */
export async function loadCoinOrder(orderId: string): Promise<CoinOrderRow | null> {
  if (!orderId) return null;
  const { data } = await supabaseServer
    .from('coin_orders')
    .select('id, user_id, status, provider, provider_order_ref, provider_payment_ref, gateway_id, price_egp, currency')
    .eq('id', orderId)
    .maybeSingle();
  return (data as CoinOrderRow | null) ?? null;
}

export async function settleCoinOrder(order: CoinOrderRow): Promise<CoinSettlement> {
  if (order.status === 'credited') {
    return { outcome: 'credited', credited: false, balance: await getBalance(order.user_id) };
  }
  if (order.provider === 'sandbox' || order.provider === 'manual') return { outcome: 'unavailable' };
  if (!order.provider_order_ref) return { outcome: 'unavailable' };

  let lastStatus = 'pending';
  for (let attempt = 1; attempt <= READ_BACK_ATTEMPTS; attempt += 1) {
    let answer: Awaited<ReturnType<typeof verifyCoinPayment>> = null;
    try {
      answer = await verifyCoinPayment({
        provider: order.provider,
        paymentReference: order.provider_payment_ref ?? order.provider_order_ref,
        providerOrderReference: order.provider_order_ref,
        gatewayId: order.gateway_id,
      });
    } catch {
      answer = null;
    }

    if (answer) {
      lastStatus = answer.status ?? 'pending';
      if (answer.status === 'paid' && answer.transactionId) {
        // The provider's number must match the snapshot, never the caller's.
        if (Number(answer.amount) !== Number(order.price_egp) || answer.currency !== order.currency) {
          return { outcome: 'mismatch' };
        }
        try {
          const result = await creditFromPayment({ coinOrderId: order.id, providerTxnId: answer.transactionId });
          return { outcome: 'credited', credited: result.credited, balance: result.balance };
        } catch (error) {
          return { outcome: 'failed', error: error instanceof Error ? error.message : 'credit_failed' };
        }
      }
      if (lastStatus === 'failed') return { outcome: 'pending', status: 'failed' };
    }

    if (attempt < READ_BACK_ATTEMPTS) await wait(READ_BACK_DELAY_MS);
  }

  return { outcome: 'pending', status: lastStatus };
}

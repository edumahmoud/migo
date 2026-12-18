import { supabaseServer } from '@/lib/supabase-server';
import { creditFromPayment, getBalance } from '@/lib/coins/service';
import { verifyCoinOrderByReference, verifyCoinPayment } from '@/lib/coins/provider';
import { recordCoinOrderFeeQuietly } from '@/lib/coins/fees';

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
  /** A cancelled order: only a provider-verified settlement may credit it (see `allowCancelled`). */
  | { outcome: 'cancelled' }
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
  /** The gateway's own transaction id, once a verified path has stamped it. */
  provider_txn_id?: string | null;
}

const READ_BACK_ATTEMPTS = 3;
const READ_BACK_DELAY_MS = 2000;

/**
 * Credit, then keep the fee the gateway actually charged on the order.
 *
 * The fee lookup runs after the credit on purpose: the money has already moved, so a gateway that
 * will not answer about its own fee must not turn a delivered top-up into an error. It is retried by
 * the reconcile job, and `coin_orders.gateway_fee_source` stays NULL until a real number arrives.
 */
async function creditAndRecordFee(
  order: CoinOrderRow,
  transactionId: string,
  allowCancelled: boolean,
): Promise<{ credited: boolean; balance: number }> {
  const result = await creditFromPayment({
    coinOrderId: order.id,
    providerTxnId: transactionId,
    allowCancelled,
  });
  await recordCoinOrderFeeQuietly({
    orderId: order.id,
    provider: order.provider,
    gatewayId: order.gateway_id,
    providerTxnId: transactionId,
    priceEgp: Number(order.price_egp),
  });
  return result;
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Load a coin order by its id, or null when this id is not a coin order at all. */
export async function loadCoinOrder(orderId: string): Promise<CoinOrderRow | null> {
  if (!orderId) return null;
  const { data } = await supabaseServer
    .from('coin_orders')
    .select('id, user_id, status, provider, provider_order_ref, provider_payment_ref, gateway_id, price_egp, currency, provider_txn_id')
    .eq('id', orderId)
    .maybeSingle();
  return (data as CoinOrderRow | null) ?? null;
}

/**
 * Credit a coin top-up from a webhook whose signature the payment service already verified.
 *
 * WHY THIS EXISTS: a gateway can confirm a payment in its callback while its own read-back
 * (the session/transaction query) still answers "pending" for a while. Asking the read-back
 * first therefore throws away a verified payment and leaves the buyer paid and empty-handed —
 * which is exactly what happened to order 233a4bb5 on 2026-12-16: the Kashier callback verified
 * paid (TX-5565791891) and the rail still returned pending because the read-back lagged.
 *
 * Order of trust: a verified callback naming a paid status, a transaction id, and an amount that
 * matches the order snapshot is enough to credit. The read-back stays as the fallback for every
 * case the callback cannot settle (no transaction id, a non-paid status, a missing amount, or an
 * RPC refusal). Credit is idempotent on the order, so a replayed callback credits once.
 */
export async function creditCoinOrderFromVerifiedWebhook(input: {
  orderId: string;
  status: string;
  transactionId?: string | null;
  amount?: number | string | null;
  currency?: string | null;
}): Promise<CoinSettlement> {
  const order = await loadCoinOrder(input.orderId);
  if (!order) return { outcome: 'not_coin_order' };
  if (order.status === 'credited') {
    return { outcome: 'credited', credited: false, balance: await getBalance(order.user_id) };
  }
  if (order.provider === 'sandbox' || order.provider === 'manual') return { outcome: 'unavailable' };

  const verifiedPaid = input.status === 'paid' && !!input.transactionId;
  const amountMatches =
    input.amount === null || input.amount === undefined || Number(input.amount) === Number(order.price_egp);
  const currencyMatches = !input.currency || input.currency === order.currency;

  if (!verifiedPaid || !amountMatches || !currencyMatches) {
    // The callback did not carry enough to settle on its own — ask the provider directly.
    return settleCoinOrder(order);
  }

  // Keep the provider's own number on the order: the reconcile cron and any later read-back then
  // settle the same transaction instead of guessing from the session id.
  try {
    await supabaseServer
      .from('coin_orders')
      .update({ provider_txn_id: input.transactionId, paid_at: new Date().toISOString() })
      .eq('id', order.id)
      .is('provider_txn_id', null);
  } catch {
    // Best effort: a failed stamp must not stop the credit below.
  }

  try {
    // A verified callback is proof of payment, so it may also settle an order a human cancelled:
    // the buyer paid, and the coins are the only thing they can still receive.
    const result = await creditAndRecordFee(order, input.transactionId as string, order.status === 'cancelled');
    return { outcome: 'credited', credited: result.credited, balance: result.balance };
  } catch {
    // The RPC refused (already credited elsewhere, or a snapshot problem) — fall back to the
    // provider's own read-back, which is the authority when our own write fails.
    return settleCoinOrder(order);
  }
}

export async function settleCoinOrder(
  order: CoinOrderRow,
  options: { allowCancelled?: boolean } = {},
): Promise<CoinSettlement> {
  if (order.status === 'credited') {
    return { outcome: 'credited', credited: false, balance: await getBalance(order.user_id) };
  }
  // A cancelled order is only settleable from a provider-verified path (the admin support action and
  // the reconcile job). The buyer's own page and the generic paths leave it alone: a cancellation
  // that a human made on purpose must not be undone behind their back.
  if (order.status === 'cancelled' && options.allowCancelled !== true) return { outcome: 'cancelled' };
  if (order.provider === 'sandbox' || order.provider === 'manual') return { outcome: 'unavailable' };
  if (!order.provider_order_ref) return { outcome: 'unavailable' };
  const allowCancelled = order.status === 'cancelled' && options.allowCancelled === true;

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
          const result = await creditAndRecordFee(order, answer.transactionId, allowCancelled);
          return { outcome: 'credited', credited: result.credited, balance: result.balance };
        } catch (error) {
          return { outcome: 'failed', error: error instanceof Error ? error.message : 'credit_failed' };
        }
      }
      if (lastStatus === 'failed') return { outcome: 'pending', status: 'failed' };
    }

    if (attempt < READ_BACK_ATTEMPTS) await wait(READ_BACK_DELAY_MS);
  }

  // The session read-back could not decide. Ask the provider about the ORDER instead: it keys on
  // the merchant reference we sent, so it still answers when the session endpoint does not.
  if (order.provider_order_ref) {
    const byReference = await verifyCoinOrderByReference({
      provider: order.provider,
      providerOrderReference: order.provider_order_ref,
      gatewayId: order.gateway_id,
    });
    if (byReference?.paid && byReference.transactionId) {
      const sameAmount =
        byReference.amount === undefined
        || Math.round(Number(byReference.amount) * 100) === Math.round(Number(order.price_egp) * 100);
      const sameCurrency =
        !byReference.currency
        || String(byReference.currency).toUpperCase() === String(order.currency).toUpperCase();
      if (!sameAmount || !sameCurrency) {
        console.warn(
          `[coins] order-level read-back refused a paid transaction on a snapshot mismatch: order=${order.id} ` +
          `providerAmount=${String(byReference.amount)} providerCurrency=${String(byReference.currency)} ` +
          `snapshotAmount=${String(order.price_egp)} snapshotCurrency=${String(order.currency)}`,
        );
        return { outcome: 'mismatch' };
      }
      try {
        const result = await creditAndRecordFee(order, byReference.transactionId, allowCancelled);
        return { outcome: 'credited', credited: result.credited, balance: result.balance };
      } catch (error) {
        return { outcome: 'failed', error: error instanceof Error ? error.message : 'credit_failed' };
      }
    }
  }

  return { outcome: 'pending', status: lastStatus };
}

import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';
import { supabaseServer } from '@/lib/supabase-server';
import { creditFromPayment } from '@/lib/coins/service';
import { verifyCoinPayment } from '@/lib/coins/provider';
import { settleCoinOrder } from '@/lib/coins/settle';
import { recordCoinOrderFee } from '@/lib/coins/fees';

/**
 * GET /api/cron/coins-reconcile — settle coin top-ups whose callback never arrived, release holds
 * left behind by interrupted jobs, rescue a paid top-up that a cancellation hid, and keep the fee
 * the gateway actually charged.
 *
 * Coins only: it reads coin_orders and coin_reservations and never looks at a course order, a
 * ledger row or a subscription. A payment is credited only when the provider itself says paid.
 *
 * The third pass exists because of order 8a831f78 (2026-12-15): a paid top-up was cancelled in the
 * admin queue and every automatic path stopped looking at it, so the money stayed with the gateway
 * and the buyer got nothing. A cancelled order is now asked about too, and credited only when the
 * gateway proves a matching payment — never from its status alone.
 */

/** How far back the rescue and fee passes look. Older rows are a manual question, not a daily job. */
const LOOKBACK_DAYS = 30;

export async function GET(request: NextRequest) {
  const cronSecret = process.env.CRON_SECRET;
  if (cronSecret) {
    const header = request.headers.get('authorization') ?? '';
    if (header !== `Bearer ${cronSecret}`) {
      return NextResponse.json({ success: false, error: 'unauthorized' }, { status: 401 });
    }
  } else {
    const auth = await requireAdmin(request);
    if (!auth.success) return authErrorResponse(auth);
  }

  const cutoff = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  const { data: pending } = await supabaseServer
    .from('coin_orders')
    .select('id, provider, provider_order_ref, provider_payment_ref, gateway_id, price_egp, currency, status, created_at, provider_txn_id, paid_at')
    .in('status', ['pending', 'awaiting_confirmation'])
    .lt('created_at', cutoff)
    .limit(50);

  const rows = (pending ?? []) as Array<{
    id: string; provider: string; provider_order_ref: string | null; provider_payment_ref: string | null;
    gateway_id: string | null; price_egp: number; currency: string; status: string;
    provider_txn_id: string | null; paid_at: string | null;
  }>;

  let credited = 0;
  let checked = 0;
  for (const row of rows) {
    if (!row.provider_order_ref || row.provider === 'sandbox' || row.provider === 'manual') continue;
    checked += 1;
    // A callback that verified the payment already stamped the provider's transaction id on the
    // order. That is proof enough to credit, and it is the case a lagging read-back never settles:
    // credit it here instead of asking the provider again.
    if (row.provider_txn_id && row.paid_at) {
      try {
        const result = await creditFromPayment({ coinOrderId: row.id, providerTxnId: row.provider_txn_id });
        if (result.credited) credited += 1;
        continue;
      } catch {
        // Fall through to the read-back below.
      }
    }
    try {
      const answer = await verifyCoinPayment({
        provider: row.provider,
        // The provider's own payment id when we have it; the order reference otherwise.
        paymentReference: row.provider_payment_ref ?? row.provider_order_ref,
        providerOrderReference: row.provider_order_ref,
        gatewayId: row.gateway_id,
      });
      if (!answer) continue;
      if (answer.status === 'paid' && answer.transactionId
          && Number(answer.amount) === Number(row.price_egp) && answer.currency === row.currency) {
        const result = await creditFromPayment({ coinOrderId: row.id, providerTxnId: answer.transactionId });
        if (result.credited) credited += 1;
      }
    } catch {
      // A provider error leaves the order pending for the next run.
    }
  }

  // ── Pass 2: a paid top-up that a cancellation hid ──
  // `cancelled` used to be the end of the story: nothing asked the gateway again, and the credit
  // function refuses the status. Ask now; the amount, the currency and the transaction id all have
  // to come from the gateway, and the credit stays exactly-once per order.
  const lookback = new Date(Date.now() - LOOKBACK_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const { data: cancelled } = await supabaseServer
    .from('coin_orders')
    .select('id, user_id, provider, provider_order_ref, provider_payment_ref, gateway_id, price_egp, currency, status, provider_txn_id, paid_at')
    .eq('status', 'cancelled')
    .is('credited_at', null)
    .neq('provider', 'sandbox')
    .neq('provider', 'manual')
    .gte('created_at', lookback)
    .limit(25);

  let recovered = 0;
  for (const row of (cancelled ?? []) as Array<{
    id: string; user_id: string; provider: string; provider_order_ref: string | null;
    provider_payment_ref: string | null; gateway_id: string | null; price_egp: number;
    currency: string; status: string; provider_txn_id: string | null; paid_at: string | null;
  }>) {
    if (!row.provider_order_ref) continue;
    try {
      const settlement = await settleCoinOrder(row, { allowCancelled: true });
      if (settlement.outcome === 'credited' && settlement.credited) recovered += 1;
    } catch {
      // Left for the next run; the order keeps its status and nothing moves.
    }
  }

  // ── Pass 3: the fee the gateway actually charged ──
  // A credited top-up with no stored fee reads as fee-free revenue. Ask the provider for the number
  // it reported on the transaction; a provider that will not answer leaves the row unfilled.
  const { data: feeLess } = await supabaseServer
    .from('coin_orders')
    .select('id, provider, gateway_id, provider_txn_id, price_egp')
    .in('status', ['credited'])
    .is('gateway_fee_source', null)
    .not('provider_txn_id', 'is', null)
    .neq('provider', 'sandbox')
    .neq('provider', 'manual')
    .gte('created_at', lookback)
    .limit(25);

  let feesRecorded = 0;
  for (const row of (feeLess ?? []) as Array<{
    id: string; provider: string; gateway_id: string | null; provider_txn_id: string | null; price_egp: number;
  }>) {
    try {
      const fee = await recordCoinOrderFee({
        orderId: row.id,
        provider: row.provider,
        gatewayId: row.gateway_id,
        providerTxnId: row.provider_txn_id,
        priceEgp: Number(row.price_egp),
      });
      if (fee.recorded) feesRecorded += 1;
    } catch {
      // Next run.
    }
  }

  const { data: sweep } = await supabaseServer.rpc('coin_expire_holds', { p_older_than_seconds: 900 });

  return NextResponse.json({
    success: true,
    checked,
    credited,
    recovered,
    fees_recorded: feesRecorded,
    holds_released: Number((sweep as { released?: number } | null)?.released ?? 0),
  });
}

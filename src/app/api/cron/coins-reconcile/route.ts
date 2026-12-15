import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';
import { supabaseServer } from '@/lib/supabase-server';
import { creditFromPayment } from '@/lib/coins/service';
import { verifyCoinPayment } from '@/lib/coins/provider';

/**
 * GET /api/cron/coins-reconcile — settle coin top-ups whose callback never arrived, and release
 * holds left behind by interrupted jobs.
 *
 * Coins only: it reads coin_orders and coin_reservations and never looks at a course order, a
 * ledger row or a subscription. A payment is credited only when the provider itself says paid.
 */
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

  const { data: sweep } = await supabaseServer.rpc('coin_expire_holds', { p_older_than_seconds: 900 });

  return NextResponse.json({
    success: true,
    checked,
    credited,
    holds_released: Number((sweep as { released?: number } | null)?.released ?? 0),
  });
}

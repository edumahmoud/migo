import { NextRequest, NextResponse } from 'next/server';
import { verifyPayoutCallbackToken } from '@/lib/payment/payout-domain/webhook-security';
import { getPayoutByProviderReference } from '@/lib/payment/payout-domain/repository';
import { syncPayoutStatus, syncAllProcessingPayouts } from '@/lib/payment/payout-domain/service';

/**
 * POST /api/payout/paymob-callback?token=<PAYOUT_WEBHOOK_SECRET>
 *
 * Paymob's Payouts callback is NOT signed, so the callback URL carries a
 * secret token (compared in constant time) and the body is treated as a
 * hint only: it never changes a payout by itself. We use it to trigger an
 * authenticated status lookup at Paymob, and only that answer is applied.
 * A forged or replayed callback can therefore only cause a harmless lookup.
 */
export async function POST(request: NextRequest) {
  if (!verifyPayoutCallbackToken(request.nextUrl.searchParams.get('token'))) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }

  let transactionId = '';
  try {
    const body = (await request.json()) as Record<string, unknown>;
    transactionId = String(body.transaction_id ?? '').trim();
  } catch {
    /* body is only a hint */
  }

  try {
    const found = transactionId ? await getPayoutByProviderReference(transactionId) : null;
    if (found) {
      await syncPayoutStatus(found.id, 'paymob_callback');
    } else {
      await syncAllProcessingPayouts('paymob_callback');
    }
  } catch {
    /* never fail the callback; the admin can sync manually */
  }
  return NextResponse.json({ success: true });
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as GET, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as HEAD, apiNotFound as OPTIONS };

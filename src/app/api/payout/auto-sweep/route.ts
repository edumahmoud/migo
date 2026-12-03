import { NextRequest, NextResponse } from 'next/server';
import { verifyPayoutCallbackToken } from '@/lib/payment/payout-domain/webhook-security';
import { sweepAutoPayouts } from '@/lib/payment/payout-domain/auto-payout-run';

/**
 * POST /api/payout/auto-sweep?token=<PAYOUT_WEBHOOK_SECRET>
 * Sends the net balance of every teacher with auto-payout ON (idempotent,
 * no-op while the feature is off). Meant to be pinged by a scheduler as a
 * backup to the post-payment trigger.
 */
export async function POST(request: NextRequest) {
  if (!verifyPayoutCallbackToken(request.nextUrl.searchParams.get('token'))) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }
  const res = await sweepAutoPayouts('auto_payout_system');
  return NextResponse.json({ success: true, ...res });
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as GET, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as HEAD, apiNotFound as OPTIONS };

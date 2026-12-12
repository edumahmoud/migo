import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';
import { drainGatewayFeeJobs } from '@/lib/finance/gateway-fee-drain';

/**
 * GET /api/cron/gateway-fee-drain
 *
 * Prices the gateway fees the activations could not establish. Runs where the
 * egress reaches Kashier, which is why it lives in the app and not in a script.
 *
 * Authentication, the same shape as the other cron routes:
 *   - CRON_SECRET set: the request must carry `Authorization: Bearer <secret>`.
 *   - CRON_SECRET unset: an authenticated admin may run it by hand.
 *
 * Safety: read-only for anything already priced. The ledger write goes through
 * apply_actual_gateway_fee, which refuses a row that already carries a non-zero
 * gateway fee, and a job is only marked posted after its orders were updated.
 * Re-running is harmless.
 */
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(request: NextRequest) {
  const cronSecret = process.env.CRON_SECRET;
  if (cronSecret) {
    const provided = request.headers.get('authorization')?.replace(/^Bearer\s+/i, '');
    if (provided !== cronSecret) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
  } else {
    const auth = await requireAdmin(request);
    if (!auth.success) return authErrorResponse(auth);
  }

  const limitParam = Number(request.nextUrl.searchParams.get('limit') ?? '20');
  const limit = Number.isFinite(limitParam) ? Math.min(Math.max(1, limitParam), 100) : 20;

  const summary = await drainGatewayFeeJobs(limit);
  return NextResponse.json({ success: true, ...summary });
}

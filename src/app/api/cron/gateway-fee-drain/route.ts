import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';
import { drainGatewayFeeJobs } from '@/lib/finance/gateway-fee-drain';

/**
 * GET /api/cron/gateway-fee-drain
 *
 * Prices the gateway fees the activations could not establish. Runs where the
 * egress reaches Kashier, which is why it lives in the app and not in a script.
 *
 * Authentication, either path:
 *   - `Authorization: Bearer <CRON_SECRET>`, which is what Vercel sends when the
 *     env var is set, or
 *   - an authenticated admin session, so a person can run it by hand and watch
 *     the fees land instead of waiting for the daily cron.
 * The bearer alone used to be the rule whenever the secret existed, which locked
 * the manual path out of the route it was written for.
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
  const provided = request.headers.get('authorization')?.replace(/^Bearer\s+/i, '');
  const cronAuthorised = Boolean(cronSecret) && provided === cronSecret;

  if (!cronAuthorised) {
    // Vercel's cron carries the bearer; a person running it by hand has a session.
    const auth = await requireAdmin(request);
    if (!auth.success) return authErrorResponse(auth);
  }

  const limitParam = Number(request.nextUrl.searchParams.get('limit') ?? '20');
  const limit = Number.isFinite(limitParam) ? Math.min(Math.max(1, limitParam), 100) : 20;

  const summary = await drainGatewayFeeJobs(limit);
  return NextResponse.json({ success: true, ...summary });
}

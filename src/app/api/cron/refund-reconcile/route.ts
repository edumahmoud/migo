// ============================================================
// GET /api/cron/refund-reconcile
// ============================================================
// Closes refund requests that were left mid-execution (v335). It never calls a
// gateway and never re-executes a refund: it reads what actually happened from
// `refunds` and either closes the request, leaves it for a human, marks it
// unknown, or — only when no refund row exists at all — resets it for retry.
// ============================================================

import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';
import { reconcileStuckRefundRequests } from '@/lib/finance/refund-reconcile';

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

  try {
    const report = await reconcileStuckRefundRequests(supabaseServer as never);
    console.info('[cron:refund-reconcile] done', {
      scanned: report.scanned,
      closed: report.closed,
      awaitingProvider: report.awaitingProvider,
      unknown: report.unknown,
      reset: report.reset,
    });
    return NextResponse.json({ success: true, ...report });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'unknown error';
    console.error('[cron:refund-reconcile] failed', message);
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}

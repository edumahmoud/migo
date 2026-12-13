import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';
import { supabaseServer } from '@/lib/supabase-server';
import { MAX_FEE_JOB_ATTEMPTS, decideDrain, drainGatewayFeeJobs, type DrainJobRow } from '@/lib/finance/gateway-fee-drain';

/**
 * GET  /api/admin/gateway-fees/queue — every job in the gateway-fee queue, with
 *      the orders it paid and whether it can still be retried.
 * POST /api/admin/gateway-fees/queue — retry now. Body `{ job_ids?: string[] }`;
 *      no ids means every waiting job. Safe to run twice: the ledger function
 *      refuses a row that already carries a fee, and a job is only marked posted
 *      while it is still `awaiting_evidence`, so a second run posts nothing.
 *
 * Admin/superadmin only. Read-only for anything already priced.
 */
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

interface QueueRow extends DrainJobRow {
  reason: string;
  fee_source: string | null;
  next_attempt_at: string | null;
  created_at: string;
  posted_at: string | null;
}

export async function GET(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (!auth.success) return authErrorResponse(auth);

  const { data, error } = await supabaseServer
    .from('gateway_fee_posting_jobs')
    .select('id, gateway_id, provider_txn_id, currency, gross_minor, fee_minor, state, attempts, reason, fee_source, next_attempt_at, created_at, posted_at')
    .order('created_at', { ascending: false })
    .limit(200);
  if (error) {
    return NextResponse.json({ success: false, error: 'gateway_fee_queue_read_failed' }, { status: 500 });
  }

  const jobs = (data ?? []) as QueueRow[];
  const ids = jobs.map((j) => j.id);
  const orders = new Map<string, Array<{ order_id: string; paid_minor: number }>>();
  if (ids.length > 0) {
    const { data: links } = await supabaseServer
      .from('gateway_fee_posting_job_orders')
      .select('job_id, order_id, paid_minor')
      .in('job_id', ids);
    for (const l of (links ?? []) as Array<{ job_id: string; order_id: string; paid_minor: number }>) {
      const list = orders.get(l.job_id) ?? [];
      list.push({ order_id: l.order_id, paid_minor: Number(l.paid_minor) });
      orders.set(l.job_id, list);
    }
  }

  const rows = jobs.map((j) => {
    const decision = decideDrain(j);
    return {
      id: j.id,
      provider_txn_id: j.provider_txn_id,
      currency: j.currency,
      gross: Number(j.gross_minor) / 100,
      fee: j.fee_minor === null ? null : Number(j.fee_minor) / 100,
      state: j.state,
      reason: j.reason,
      fee_source: j.fee_source,
      attempts: j.attempts,
      max_attempts: MAX_FEE_JOB_ATTEMPTS,
      next_attempt_at: j.next_attempt_at,
      created_at: j.created_at,
      posted_at: j.posted_at,
      orders: orders.get(j.id) ?? [],
      retryable: decision.action === 'fetch',
    };
  });

  return NextResponse.json({
    success: true,
    counts: {
      total: rows.length,
      awaiting: rows.filter((r) => r.state === 'awaiting_evidence').length,
      posted: rows.filter((r) => r.state === 'posted').length,
      manual_review: rows.filter((r) => r.state === 'manual_review').length,
      retryable: rows.filter((r) => r.retryable).length,
    },
    jobs: rows,
  });
}

export async function POST(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (!auth.success) return authErrorResponse(auth);

  const body = (await request.json().catch(() => ({}))) as { job_ids?: unknown };
  const requested = Array.isArray(body.job_ids)
    ? body.job_ids.filter((x): x is string => typeof x === 'string' && x.length > 0)
    : [];

  // Retrying is the drain over the jobs the caller named, or over the whole
  // queue. Nothing here posts twice: the ledger function refuses an already
  // priced row and the job's own state guard stops a second marking.
  const summary = await drainGatewayFeeJobs(requested.length > 0 ? requested.length : 50, requested.length > 0 ? { jobIds: requested } : {});
  return NextResponse.json({ success: true, ...summary });
}

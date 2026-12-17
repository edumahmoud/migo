// ============================================================
// Reconciliation for refund requests stuck mid-execution
// ============================================================
// A request is claimed as 'executing' before any money moves. If the process
// dies after the gateway refunded but before the request was closed, the row
// stays 'executing' forever and nobody can tell from it whether the student
// was paid back. This pass reads the truth from `refunds` (which carries the
// provider's own refund id) and closes or flags each stuck row.
//
// It never calls the gateway and never re-executes a refund: a retry is only
// safe when there is no refund row at all, because the live-refund unique
// index on `refunds` is what actually prevents a double refund.
// ============================================================

export const STUCK_AFTER_MINUTES = 15;

type Client = { from: (table: string) => any };

export type ReconcileOutcome =
  | 'closed_from_completed_refund'
  | 'awaiting_provider'
  | 'unknown_outcome'
  | 'no_refund_row_reset';

export interface ReconcileReport {
  scanned: number;
  closed: number;
  awaitingProvider: number;
  unknown: number;
  reset: number;
  details: Array<{ requestId: string; outcome: ReconcileOutcome; providerRefundId?: string | null }>;
}

interface StuckRequest {
  id: string;
  ledger_id: string | null;
  order_id: string;
  subject_id: string | null;
  execution_status: string | null;
  last_execution_at: string | null;
  idempotency_key: string | null;
}

interface RefundRow {
  id: string;
  ledger_id: string;
  status: string;
  provider_refund_id: string | null;
}

export async function reconcileStuckRefundRequests(
  client: Client,
  opts: { now?: number; olderThanMinutes?: number; limit?: number } = {}
): Promise<ReconcileReport> {
  const now = opts.now ?? Date.now();
  const cutoff = new Date(now - (opts.olderThanMinutes ?? STUCK_AFTER_MINUTES) * 60 * 1000).toISOString();

  const { data: stuckData, error: stuckErr } = await client
    .from('refund_requests')
    .select('id, ledger_id, order_id, subject_id, execution_status, last_execution_at, idempotency_key')
    .eq('execution_status', 'executing')
    .lt('last_execution_at', cutoff)
    .limit(opts.limit ?? 50);

  if (stuckErr) throw new Error(`refund reconcile: could not read stuck requests: ${stuckErr.message}`);
  const stuck = (stuckData ?? []) as StuckRequest[];

  const report: ReconcileReport = { scanned: stuck.length, closed: 0, awaitingProvider: 0, unknown: 0, reset: 0, details: [] };

  for (const request of stuck) {
    // Resolve the ledger row the same way execution did.
    let ledgerId = request.ledger_id;
    if (!ledgerId) {
      let q = client.from('financial_ledger').select('id').eq('order_id', request.order_id);
      if (request.subject_id) q = q.eq('subject_id', request.subject_id);
      const { data: led } = await q.limit(1).maybeSingle();
      ledgerId = (led as { id?: string } | null)?.id ?? null;
    }

    const { data: refundsData } = ledgerId
      ? await client.from('refunds').select('id, ledger_id, status, provider_refund_id').eq('ledger_id', ledgerId)
      : { data: [] };
    const refunds = (refundsData ?? []) as RefundRow[];

    const completed = refunds.find((r) => r.status === 'completed');
    if (completed) {
      await client
        .from('refund_requests')
        .update({
          status: 'refunded',
          execution_status: 'completed',
          execution_error: null,
          provider_refund_id: completed.provider_refund_id,
          refunded_at: new Date(now).toISOString(),
          updated_at: new Date(now).toISOString(),
        })
        .eq('id', request.id)
        .eq('execution_status', 'executing');
      report.closed += 1;
      report.details.push({ requestId: request.id, outcome: 'closed_from_completed_refund', providerRefundId: completed.provider_refund_id });
      continue;
    }

    const live = refunds.find((r) => r.status === 'pending');
    if (live) {
      if (live.provider_refund_id) {
        // The gateway accepted it; the booking step is what failed. Leave it for a
        // human (or the next pass after finalize) instead of refunding again.
        report.awaitingProvider += 1;
        report.details.push({ requestId: request.id, outcome: 'awaiting_provider', providerRefundId: live.provider_refund_id });
      } else {
        await client
          .from('refund_requests')
          .update({
            execution_status: 'unknown',
            execution_error: 'refund row is pending with no provider refund id — the gateway outcome is unknown',
            updated_at: new Date(now).toISOString(),
          })
          .eq('id', request.id)
          .eq('execution_status', 'executing');
        report.unknown += 1;
        report.details.push({ requestId: request.id, outcome: 'unknown_outcome' });
      }
      continue;
    }

    // No refund row at all: no money moved through this path, so the request can
    // be retried safely.
    await client
      .from('refund_requests')
      .update({
        execution_status: 'failed',
        execution_error: 'execution was interrupted before any refund was created',
        updated_at: new Date(now).toISOString(),
      })
      .eq('id', request.id)
      .eq('execution_status', 'executing');
    report.reset += 1;
    report.details.push({ requestId: request.id, outcome: 'no_refund_row_reset' });
  }

  return report;
}

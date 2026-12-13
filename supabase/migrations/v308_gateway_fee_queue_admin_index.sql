-- v308 - the index the gateway-fee queue screen reads by.
--
-- APPLIED WITH the deploy that adds /api/admin/gateway-fees/queue.
--
-- The queue had no reader besides the daily drain, which asks for
-- state = 'awaiting_evidence' ordered by next_attempt_at (already indexed by
-- gateway_fee_jobs_waiting_idx). The finance screen lists every job newest
-- first, so it gets its own index instead of sorting the table each time.

BEGIN;

CREATE INDEX IF NOT EXISTS gateway_fee_jobs_recent_idx
  ON public.gateway_fee_posting_jobs (created_at DESC);

COMMIT;

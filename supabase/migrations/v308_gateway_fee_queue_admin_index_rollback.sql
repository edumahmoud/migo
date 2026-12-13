-- Rollback for v308: drop the index the queue screen reads by.

BEGIN;

DROP INDEX IF EXISTS public.gateway_fee_jobs_recent_idx;

COMMIT;

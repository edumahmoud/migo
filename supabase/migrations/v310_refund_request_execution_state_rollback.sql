-- Rollback for v310: drop the execution state columns.

BEGIN;

ALTER TABLE public.refund_requests DROP CONSTRAINT IF EXISTS refund_requests_execution_status_check;
ALTER TABLE public.refund_requests
  DROP COLUMN IF EXISTS execution_status,
  DROP COLUMN IF EXISTS execution_error,
  DROP COLUMN IF EXISTS last_execution_at;

COMMIT;

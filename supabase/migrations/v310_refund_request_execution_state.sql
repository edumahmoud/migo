-- v310 - an approved refund request records whether the money actually moved.
--
-- APPLIED WITH the deploy that makes the student's badge tell the truth.
--
-- Approving a request only records the decision; the refund runs in a second
-- step from the same screen. Until now nothing on the request said whether that
-- second step had run, failed, or never started, so the student's card read
-- «تمت الموافقة على طلب الاسترداد» while the course stayed, the teacher's share
-- stayed and the ledger stayed `paid`.
--
-- execution_status is that missing state:
--   not_started -> approved, waiting for the refund step
--   failed      -> the refund step ran and the gateway (or the ledger) refused it
--   completed   -> the money moved; the request is `refunded`
--
-- Nothing about money changes here: no ledger row is touched.

BEGIN;

ALTER TABLE public.refund_requests
  ADD COLUMN IF NOT EXISTS execution_status text NOT NULL DEFAULT 'not_started',
  ADD COLUMN IF NOT EXISTS execution_error text,
  ADD COLUMN IF NOT EXISTS last_execution_at timestamptz;

ALTER TABLE public.refund_requests
  DROP CONSTRAINT IF EXISTS refund_requests_execution_status_check;
ALTER TABLE public.refund_requests
  ADD CONSTRAINT refund_requests_execution_status_check
  CHECK (execution_status IN ('not_started', 'failed', 'completed'));

UPDATE public.refund_requests
SET execution_status = 'completed',
    last_execution_at = COALESCE(refunded_at, updated_at)
WHERE status = 'refunded'
  AND execution_status = 'not_started';

COMMENT ON COLUMN public.refund_requests.execution_status IS
  'not_started: approved, waiting for the refund step. failed: the refund step was refused. completed: the money moved and the request is refunded.';

COMMIT;

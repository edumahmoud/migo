-- Rollback for v241: drop the 'refunded' state.
-- Rows already in 'refunded' fall back to 'approved' (the decision that was made)
-- so the older CHECK accepts them.
UPDATE public.refund_requests SET status = 'approved' WHERE status = 'refunded';

ALTER TABLE public.refund_requests DROP CONSTRAINT IF EXISTS refund_requests_status_check;
ALTER TABLE public.refund_requests ADD CONSTRAINT refund_requests_status_check
  CHECK (status IN ('pending', 'approved', 'rejected'));

ALTER TABLE public.refund_requests DROP COLUMN IF EXISTS refund_mode;
ALTER TABLE public.refund_requests DROP COLUMN IF EXISTS refunded_by;
ALTER TABLE public.refund_requests DROP COLUMN IF EXISTS refunded_at;

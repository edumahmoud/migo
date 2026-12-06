-- v241: a refund request can now end in "refunded".
--
-- v239 allowed pending / approved / rejected. Approving a request does not move
-- money: the reviewer then confirms the actual refund (Paymob or manual) from
-- the same screen, which runs the existing ledger refund. When that refund
-- succeeds the request moves to 'refunded' so the student sees the final state
-- (approved -> refunded) and the request stops showing up as an open item.
--
-- Rollback: v241_refund_request_refunded_status_rollback.sql

ALTER TABLE public.refund_requests DROP CONSTRAINT IF EXISTS refund_requests_status_check;
ALTER TABLE public.refund_requests ADD CONSTRAINT refund_requests_status_check
  CHECK (status IN ('pending', 'approved', 'rejected', 'refunded'));

ALTER TABLE public.refund_requests ADD COLUMN IF NOT EXISTS refunded_at timestamptz;
ALTER TABLE public.refund_requests ADD COLUMN IF NOT EXISTS refunded_by uuid REFERENCES public.users(id) ON DELETE SET NULL;
ALTER TABLE public.refund_requests ADD COLUMN IF NOT EXISTS refund_mode text;

-- v239: student refund requests + a separate "request window" setting.
--
-- A student may ASK for a refund (never execute one): the request is stored
-- here, the teacher and the admins are notified, and the money still moves
-- only through the existing admin/teacher refund flow.
--
-- institution_settings.refund_request_window_hours is the platform-wide
-- number of hours after activation during which a request is accepted. It is
-- separate from refund_window_hours (the settlement hold) so the two can move
-- independently. Default 48, range 1..720.
--
-- Rollback: v239_refund_requests_rollback.sql

ALTER TABLE public.institution_settings
  ADD COLUMN IF NOT EXISTS refund_request_window_hours integer NOT NULL DEFAULT 48
  CHECK (refund_request_window_hours BETWEEN 1 AND 720);

CREATE TABLE IF NOT EXISTS public.refund_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  student_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  subject_id uuid REFERENCES public.subjects(id) ON DELETE SET NULL,
  teacher_id uuid REFERENCES public.users(id) ON DELETE SET NULL,
  ledger_id uuid REFERENCES public.financial_ledger(id) ON DELETE SET NULL,
  reason text,
  status text NOT NULL DEFAULT 'pending',
  reviewed_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  reviewed_at timestamptz,
  review_note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

DO $$
BEGIN
  ALTER TABLE public.refund_requests
    ADD CONSTRAINT refund_requests_status_check
    CHECK (status IN ('pending', 'approved', 'rejected'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- One open request per purchase: a second attempt is refused by the database,
-- not only by the API check.
CREATE UNIQUE INDEX IF NOT EXISTS refund_requests_one_open_per_order
  ON public.refund_requests(order_id) WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS refund_requests_student_idx
  ON public.refund_requests(student_id, created_at DESC);

-- Service-role only: no client policies on purpose (the API does the checks).
ALTER TABLE public.refund_requests ENABLE ROW LEVEL SECURITY;

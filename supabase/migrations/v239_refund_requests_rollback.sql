-- Rollback for v239: remove the student refund requests and the request window.
DROP TABLE IF EXISTS public.refund_requests;
ALTER TABLE public.institution_settings DROP COLUMN IF EXISTS refund_request_window_hours;

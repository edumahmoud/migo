-- v230: platform-set refund window (hours). Teacher shares of a sale stay pending
-- (not settleable / not payable) until this many hours after activation, so a refund
-- inside the window just cancels the pending entry. Default 48 hours.
ALTER TABLE public.institution_settings
  ADD COLUMN IF NOT EXISTS refund_window_hours integer NOT NULL DEFAULT 48
  CHECK (refund_window_hours BETWEEN 1 AND 720);

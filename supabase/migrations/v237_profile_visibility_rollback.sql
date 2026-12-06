-- Rollback for v237: remove the per-field profile visibility flags.
-- The columns hold no data anyone else depends on, so dropping them is safe.

ALTER TABLE public.users
  DROP COLUMN IF EXISTS show_email,
  DROP COLUMN IF EXISTS show_phone,
  DROP COLUMN IF EXISTS show_stats;

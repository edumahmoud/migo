-- Rollback for v238: drop the profile visibility object.
-- The v237 booleans are untouched, so the earlier behaviour returns.

ALTER TABLE public.users
  DROP COLUMN IF EXISTS profile_visibility;

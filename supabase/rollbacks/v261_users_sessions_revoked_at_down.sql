-- Rollback for v261: drop the revocation stamp.
-- Safe to run once the feature is no longer in use; every open session simply
-- stops being revoked.

ALTER TABLE public.users
  DROP COLUMN IF EXISTS sessions_revoked_at;

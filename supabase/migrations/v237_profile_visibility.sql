-- v237: per-field profile visibility (the owner decides what others see)
--
-- Three flags on public.users, all defaulting to false so this migration
-- exposes nothing new:
--   show_email — owner's email may appear on their profile to other users
--   show_phone — owner's phone may appear on their profile to other users
--   show_stats — owner's profile counters may appear to other users
--
-- The owner always sees their own values, and admins/superadmins always see
-- everything. Enforcement lives in the profile API routes (service role), so
-- these columns are read-only metadata for the profile screen.
--
-- Rollback: v237_profile_visibility_rollback.sql

ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS show_email boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS show_phone boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS show_stats boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.users.show_email IS 'v237: owner allows other users to see their email on the profile';
COMMENT ON COLUMN public.users.show_phone IS 'v237: owner allows other users to see their phone on the profile';
COMMENT ON COLUMN public.users.show_stats IS 'v237: owner allows other users to see their profile counters';

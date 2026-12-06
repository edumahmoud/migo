-- v238: one jsonb column for everything a profile owner can hide from visitors
--
-- v237 added three booleans (show_email/show_phone/show_stats). This replaces
-- the "one column per item" shape with a single object so the owner can also
-- hide the join date, the account status, the presence dot, the public files
-- tab and the courses tab. Missing keys fall back to the defaults below, so the
-- column can start empty:
--
--   email: false, phone: false      (contact details stay private by default)
--   stats: false                    (counters stay private, as v237 set them)
--   joined: true, status: true, presence: true, files: true, courses: true
--
-- The v237 booleans are kept and still read as a fallback, so nothing that was
-- already switched on stops working.
--
-- Rollback: v238_profile_visibility_jsonb_rollback.sql

ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS profile_visibility jsonb NOT NULL DEFAULT '{}'::jsonb;

COMMENT ON COLUMN public.users.profile_visibility IS
  'v238: per-item profile visibility for other users, e.g. {"email":false,"phone":false,"stats":false,"joined":true,"status":true,"presence":true,"files":true,"courses":true}. Missing keys use the defaults.';

-- v261: let an administrator sign an account out of every device
--
-- users.sessions_revoked_at is the moment an admin (or the platform owner) revoked
-- every session of the account. authenticateRequest refuses any access token whose
-- `iat` is older than this value, so every open session dies on its next request —
-- not only the browser tab the admin happened to use.
--
-- NULL (the default) means "never revoked": no behaviour change for every account.
--
-- Rollback: supabase/rollbacks/v261_users_sessions_revoked_at_down.sql

ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS sessions_revoked_at timestamptz;

COMMENT ON COLUMN public.users.sessions_revoked_at IS
  'Set by the admin «تسجيل الخروج من جميع الأجهزة» action; access tokens issued before this moment are refused.';

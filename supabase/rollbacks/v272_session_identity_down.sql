-- Rollback for v272: drop the session identity columns, the policy row and the
-- functions. Sessions fall back to "nothing is enforced", which is where they were.

DROP FUNCTION IF EXISTS public.session_revoke_others(uuid,text,text);
DROP FUNCTION IF EXISTS public.session_end(uuid,text,text);
DROP FUNCTION IF EXISTS public.session_touch(text);
DROP FUNCTION IF EXISTS public.session_register(uuid,text,text,text,text,text);
DROP TABLE IF EXISTS public.session_policy;

DROP INDEX IF EXISTS public.uq_user_sessions_supabase_session;
DROP INDEX IF EXISTS public.idx_user_sessions_active_user;

ALTER TABLE public.user_sessions
  DROP COLUMN IF EXISTS supabase_session_id,
  DROP COLUMN IF EXISTS device_id,
  DROP COLUMN IF EXISTS label,
  DROP COLUMN IF EXISTS user_agent,
  DROP COLUMN IF EXISTS revoked_at,
  DROP COLUMN IF EXISTS revoked_reason;

-- v312: a real supervisor role, with permissions the platform admin grants one by one.
--
-- Until now "supervisor" was only an Arabic label on top of role = 'admin': the same
-- account, the same screens, the same API access as a platform admin. This adds the role
-- itself and a per-user capability table, so a supervisor can only do what a platform
-- admin has explicitly granted for that person.
--
-- Why a row per capability instead of a jsonb column: granting and revoking are single
-- rows with their own granted_by and granted_at, the server check is one indexed lookup,
-- and the audit trail of who granted what is the table itself. A jsonb blob would have to
-- be read, rewritten and diffed to answer any of those questions.

-- 1. The role itself.
ALTER TABLE public.users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE public.users
  ADD CONSTRAINT users_role_check
  CHECK (role IN ('student', 'teacher', 'admin', 'superadmin', 'supervisor'));

-- 2. What one supervisor may do. No row means no permission.
CREATE TABLE IF NOT EXISTS public.supervisor_capabilities (
  user_id     uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  capability  text NOT NULL,
  granted_by  uuid,
  granted_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, capability)
);

CREATE INDEX IF NOT EXISTS idx_supervisor_capabilities_user
  ON public.supervisor_capabilities(user_id);

ALTER TABLE public.supervisor_capabilities ENABLE ROW LEVEL SECURITY;
-- No policies: the server routes are the only reader and writer.

COMMENT ON TABLE public.supervisor_capabilities IS
  'One row per capability granted to one supervisor. No row = not allowed. The capability names live in src/lib/permissions/capabilities.ts.';

-- 3. The check the server makes.
CREATE OR REPLACE FUNCTION public.supervisor_has_capability(p_user uuid, p_capability text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.supervisor_capabilities
     WHERE user_id = p_user AND capability = p_capability
  );
$$;

REVOKE ALL ON FUNCTION public.supervisor_has_capability(uuid, text) FROM PUBLIC, anon, authenticated;
-- The app calls it through the service role; revoking from PUBLIC takes it from that role too.
GRANT EXECUTE ON FUNCTION public.supervisor_has_capability(uuid, text) TO service_role;

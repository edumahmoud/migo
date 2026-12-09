-- =====================================================
-- v263: guardian accounts (wave 1)
--
-- A guardian is NOT a user role. A guardian has no row in auth.users and no
-- row in public.users: they get their own table, their own login (code +
-- password) and their own HMAC-signed session, so nothing in the existing
-- role model, RLS surface or signup gate changes.
--
-- One row per student, created by trigger for every path that inserts a
-- student into public.users (self signup, agent registration, admin create).
-- =====================================================

-- 1. Sequential code source: P-000001, P-000002, ...
CREATE SEQUENCE IF NOT EXISTS public.guardian_code_seq
  AS BIGINT START 1 INCREMENT 1 NO CYCLE;

-- 2. The table
CREATE TABLE IF NOT EXISTS public.guardian_accounts (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id            uuid NOT NULL UNIQUE REFERENCES public.users(id) ON DELETE CASCADE,
  login_code            text NOT NULL UNIQUE,
  -- bcrypt(cost 12) hash. NULL = credentials were never issued yet.
  password_hash         text,
  status                text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  -- bumped on every rotation: every older guardian session dies with it
  session_epoch         int  NOT NULL DEFAULT 0,
  failed_attempts       int  NOT NULL DEFAULT 0,
  locked_until          timestamptz,
  credentials_issued_at timestamptz,
  delivered_at          timestamptz,
  delivered_channel     text CHECK (delivered_channel IN ('telegram', 'email', 'manual')),
  rotated_by            uuid REFERENCES public.users(id) ON DELETE SET NULL,
  last_login_at         timestamptz,
  login_count           int  NOT NULL DEFAULT 0,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_guardian_accounts_code
  ON public.guardian_accounts(login_code);
CREATE INDEX IF NOT EXISTS idx_guardian_accounts_student
  ON public.guardian_accounts(student_id);

-- 3. RLS on, zero policies: nobody reads or writes this table with anon or
--    authenticated keys. Every access goes through the server after it has
--    verified either the guardian's own session or a platform user.
ALTER TABLE public.guardian_accounts ENABLE ROW LEVEL SECURITY;

-- 4. Auto-create for every student
CREATE OR REPLACE FUNCTION public.handle_new_guardian_account()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.role = 'student' THEN
    INSERT INTO public.guardian_accounts (student_id, login_code)
    VALUES (NEW.id, 'P-' || lpad(nextval('public.guardian_code_seq')::text, 6, '0'))
    ON CONFLICT (student_id) DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

DROP TRIGGER IF EXISTS trg_guardian_account_insert ON public.users;
CREATE TRIGGER trg_guardian_account_insert
  AFTER INSERT ON public.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_guardian_account();

-- A user whose role becomes 'student' later (admin promotion) gets one too.
DROP TRIGGER IF EXISTS trg_guardian_account_role ON public.users;
CREATE TRIGGER trg_guardian_account_role
  AFTER UPDATE OF role ON public.users
  FOR EACH ROW
  WHEN (NEW.role = 'student' AND OLD.role IS DISTINCT FROM NEW.role)
  EXECUTE FUNCTION public.handle_new_guardian_account();

-- 4b. Code generator for rotations (the trigger uses the same sequence inline)
CREATE OR REPLACE FUNCTION public.next_guardian_code()
RETURNS text AS $$
  SELECT 'P-' || lpad(nextval('public.guardian_code_seq')::text, 6, '0');
$$ LANGUAGE sql SECURITY DEFINER SET search_path = public;

REVOKE ALL ON FUNCTION public.next_guardian_code() FROM PUBLIC;

-- 5. Backfill every current student
INSERT INTO public.guardian_accounts (student_id, login_code)
SELECT u.id, 'P-' || lpad(nextval('public.guardian_code_seq')::text, 6, '0')
FROM public.users u
WHERE u.role = 'student'
ON CONFLICT (student_id) DO NOTHING;

COMMENT ON TABLE public.guardian_accounts IS
  'Read-only guardian login for a student. Not a users row, not a role. Server-only access.';

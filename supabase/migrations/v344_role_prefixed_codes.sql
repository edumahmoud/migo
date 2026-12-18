-- =====================================================
-- v344: an admin/supervisor gets an A- code of their own
--
-- WHY
-- A teacher promoted to supervisor kept showing S-699, their student-era login
-- code, because student_code is the universal login identity (v110) and nothing
-- ever issued a code for the admin role. To the person reading the screen it
-- looked like a student code on a supervisor account.
--
-- WHAT
-- 1. users.admin_code — the admin-role code, prefix A-, unique.
-- 2. admin_code_seq + the existing generate_sequential_code() helper.
-- 3. A BEFORE INSERT OR UPDATE OF role trigger that issues the A- code when the
--    row is (or becomes) admin/superadmin and has none yet.
--
-- WHAT IT DOES NOT DO
-- - student_code, teacher_code and registration_code are untouched, so the old
--   code keeps working as a login alias. Nobody is locked out of their account.
-- - No existing row is rewritten by this migration; codes are issued on the next
--   role change (or by the one-off backfill at the bottom, which only fills rows
--   whose admin_code is still NULL).
--
-- ORDER: apply this before deploying code that selects users.admin_code.
-- =====================================================

ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS admin_code TEXT UNIQUE;

CREATE SEQUENCE IF NOT EXISTS public.admin_code_seq
  AS BIGINT START 1 INCREMENT 1 NO CYCLE;

CREATE INDEX IF NOT EXISTS idx_users_admin_code
  ON public.users(admin_code) WHERE admin_code IS NOT NULL;

CREATE OR REPLACE FUNCTION public.generate_admin_code()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.role IN ('admin', 'superadmin') AND NEW.admin_code IS NULL THEN
    NEW.admin_code := public.generate_sequential_code(
      'A', 'public.admin_code_seq', 'admin_code', NULL
    );
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

DROP TRIGGER IF EXISTS trg_generate_admin_code ON public.users;
CREATE TRIGGER trg_generate_admin_code
  BEFORE INSERT OR UPDATE OF role ON public.users
  FOR EACH ROW EXECUTE FUNCTION public.generate_admin_code();

-- One-off backfill: the admins who already hold the role get their A- code now,
-- so the screen has something to show without waiting for a role change.
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN SELECT id FROM public.users WHERE role IN ('admin', 'superadmin') AND admin_code IS NULL LOOP
    UPDATE public.users
       SET admin_code = public.generate_sequential_code('A', 'public.admin_code_seq', 'admin_code', NULL)
     WHERE id = r.id;
  END LOOP;
END $$;

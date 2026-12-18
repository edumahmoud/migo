-- Rollback of v344: the admin code column and its trigger.
-- student_code / teacher_code / registration_code were never changed, so every
-- account still signs in with the code it had before v344.
DROP TRIGGER IF EXISTS trg_generate_admin_code ON public.users;
DROP FUNCTION IF EXISTS public.generate_admin_code();
DROP INDEX IF EXISTS public.idx_users_admin_code;
ALTER TABLE public.users DROP COLUMN IF EXISTS admin_code;
DROP SEQUENCE IF EXISTS public.admin_code_seq;

-- Rollback for v263: guardian accounts.
-- Safe to run any time: nothing else references this table yet.
DROP TRIGGER IF EXISTS trg_guardian_account_role ON public.users;
DROP TRIGGER IF EXISTS trg_guardian_account_insert ON public.users;
DROP FUNCTION IF EXISTS public.next_guardian_code();
DROP FUNCTION IF EXISTS public.handle_new_guardian_account();
DROP TABLE IF EXISTS public.guardian_accounts;
DROP SEQUENCE IF EXISTS public.guardian_code_seq;

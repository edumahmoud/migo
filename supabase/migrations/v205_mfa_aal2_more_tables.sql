-- v205: extend the restrictive "authenticator code required" policy to the money and enrollment tables.
-- admin_mfa_pending() is TRUE only for admin/superadmin accounts that have a verified authenticator AND a session that
-- has not passed the code yet (aal1). Everyone else (students, teachers, admins without an authenticator) is unaffected.
-- Deliberately NOT applied to: users (login reads the role/factors before the code), notifications, auth tables.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['orders','payments','financial_ledger','teacher_payouts','teacher_payout_methods','scores','subject_students','subjects']
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS mfa_required_aal2 ON public.%I', t);
    EXECUTE format('CREATE POLICY mfa_required_aal2 ON public.%I AS RESTRICTIVE FOR ALL TO authenticated USING (NOT (select public.admin_mfa_pending())) WITH CHECK (NOT (select public.admin_mfa_pending()))', t);
  END LOOP;
END $$;

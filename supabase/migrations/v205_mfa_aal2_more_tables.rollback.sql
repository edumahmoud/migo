DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['orders','payments','financial_ledger','teacher_payouts','teacher_payout_methods','scores','subject_students','subjects']
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS mfa_required_aal2 ON public.%I', t);
  END LOOP;
END $$;

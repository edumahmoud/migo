-- An admin/superadmin with a verified authenticator must have entered the code (aal2) before the
-- remaining role-checking policies let them touch data. Restrictive policies AND with the existing ones.
CREATE OR REPLACE FUNCTION public.admin_mfa_pending()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(auth.jwt() ->> 'aal', 'aal1') <> 'aal2'
    AND EXISTS (SELECT 1 FROM public.users WHERE id = auth.uid() AND role IN ('admin', 'superadmin'))
    AND EXISTS (SELECT 1 FROM auth.mfa_factors f WHERE f.user_id = auth.uid() AND f.factor_type = 'totp' AND f.status = 'verified');
$$;
GRANT EXECUTE ON FUNCTION public.admin_mfa_pending() TO authenticated, anon;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['reports','lessons','video_comments','teacher_supervisor_links','user_report_stats','report_responses','report_messages','platform_announcements']
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS mfa_required_aal2 ON public.%I', t);
    EXECUTE format('CREATE POLICY mfa_required_aal2 ON public.%I AS RESTRICTIVE FOR ALL TO authenticated USING (NOT public.admin_mfa_pending()) WITH CHECK (NOT public.admin_mfa_pending())', t);
  END LOOP;
END $$;

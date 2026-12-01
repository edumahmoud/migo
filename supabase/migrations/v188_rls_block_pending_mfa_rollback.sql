DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['reports','lessons','video_comments','teacher_supervisor_links','user_report_stats','report_responses','report_messages','platform_announcements']
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS mfa_required_aal2 ON public.%I', t);
  END LOOP;
END $$;
DROP FUNCTION IF EXISTS public.admin_mfa_pending();

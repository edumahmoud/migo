-- v204: CSP violation store, ops alert throttle, bulk teacher counts, support requests in the reports inbox.

-- 1) CSP violations (report-only monitoring): one row per (directive, blocked host, page path), with a counter.
CREATE TABLE IF NOT EXISTS public.csp_violations (
  id BIGSERIAL PRIMARY KEY,
  directive TEXT NOT NULL,
  blocked TEXT NOT NULL,
  doc_path TEXT NOT NULL DEFAULT '',
  hits INTEGER NOT NULL DEFAULT 1,
  first_seen TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (directive, blocked, doc_path)
);
ALTER TABLE public.csp_violations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.csp_violations FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.record_csp_violation(p_directive TEXT, p_blocked TEXT, p_path TEXT)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  -- hard cap on distinct rows so a flood of fake reports cannot grow the table
  IF (SELECT count(*) FROM public.csp_violations) >= 500
     AND NOT EXISTS (SELECT 1 FROM public.csp_violations WHERE directive = left(p_directive,100) AND blocked = left(p_blocked,200) AND doc_path = left(p_path,200)) THEN
    RETURN;
  END IF;
  INSERT INTO public.csp_violations (directive, blocked, doc_path)
  VALUES (left(p_directive,100), left(p_blocked,200), left(p_path,200))
  ON CONFLICT (directive, blocked, doc_path)
  DO UPDATE SET hits = public.csp_violations.hits + 1, last_seen = now();
END $$;
REVOKE ALL ON FUNCTION public.record_csp_violation(TEXT,TEXT,TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_csp_violation(TEXT,TEXT,TEXT) TO service_role;

-- 2) Ops alerts: one row per issue key, used to send at most one alert per hour per issue.
CREATE TABLE IF NOT EXISTS public.ops_alerts (
  issue_key TEXT PRIMARY KEY,
  category TEXT NOT NULL,
  last_message TEXT,
  occurrences INTEGER NOT NULL DEFAULT 1,
  first_seen TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_sent_at TIMESTAMPTZ
);
ALTER TABLE public.ops_alerts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ops_alerts FROM anon, authenticated;

-- Returns TRUE when an alert should be sent now (first time, or last one was > p_interval ago).
CREATE OR REPLACE FUNCTION public.ops_alert_should_send(p_key TEXT, p_category TEXT, p_message TEXT, p_interval INTERVAL DEFAULT interval '1 hour')
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_send BOOLEAN;
BEGIN
  INSERT INTO public.ops_alerts (issue_key, category, last_message, last_sent_at)
  VALUES (left(p_key,200), left(p_category,50), left(p_message,500), now())
  ON CONFLICT (issue_key) DO UPDATE
    SET occurrences = public.ops_alerts.occurrences + 1,
        last_seen = now(),
        last_message = left(p_message,500),
        last_sent_at = CASE WHEN public.ops_alerts.last_sent_at IS NULL OR public.ops_alerts.last_sent_at < now() - p_interval THEN now() ELSE public.ops_alerts.last_sent_at END
  RETURNING (last_sent_at = now()) INTO v_send;
  -- now() is the transaction time: equal only when this call inserted the row or refreshed a stale last_sent_at
  RETURN COALESCE(v_send, FALSE);
END $$;
REVOKE ALL ON FUNCTION public.ops_alert_should_send(TEXT,TEXT,TEXT,INTERVAL) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ops_alert_should_send(TEXT,TEXT,TEXT,INTERVAL) TO service_role;

-- 3) Distinct approved students per teacher (replaces fetching every enrollment row into the app; PostgREST caps rows at 1000).
CREATE OR REPLACE FUNCTION public.admin_teacher_student_counts(p_teacher_ids UUID[] DEFAULT NULL)
RETURNS TABLE (teacher_id UUID, student_count BIGINT) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT s.teacher_id, count(DISTINCT ss.student_id)
  FROM public.subjects s
  JOIN public.subject_students ss ON ss.subject_id = s.id AND ss.status = 'approved'
  WHERE p_teacher_ids IS NULL OR s.teacher_id = ANY(p_teacher_ids)
  GROUP BY s.teacher_id
$$;
REVOKE ALL ON FUNCTION public.admin_teacher_student_counts(UUID[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_teacher_student_counts(UUID[]) TO service_role;

-- 4) Support requests share the reports inbox: new target type 'support', always routed to the first superadmin.
ALTER TABLE public.reports DROP CONSTRAINT IF EXISTS reports_target_type_check;
ALTER TABLE public.reports ADD CONSTRAINT reports_target_type_check CHECK (target_type IN ('comment','message','user','other','support'));

CREATE OR REPLACE FUNCTION public.route_support_report()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.target_type = 'support' THEN
    SELECT u.id INTO NEW.assigned_to FROM public.users u WHERE u.role = 'superadmin' ORDER BY u.created_at LIMIT 1;
    NEW.status := 'pending';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_support_route ON public.reports;
-- name sorts after trg_auto_assign_report, so it overrides that assignment for support requests only
CREATE TRIGGER trg_support_route BEFORE INSERT ON public.reports FOR EACH ROW EXECUTE FUNCTION public.route_support_report();

-- v202: score aggregates computed in the database (admin dashboard no longer downloads every score row).
-- Rollback: DROP FUNCTION IF EXISTS public.admin_score_stats();
CREATE OR REPLACE FUNCTION public.admin_score_stats() RETURNS json
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH p AS (SELECT CASE WHEN total = 0 THEN 0 ELSE round(score::numeric / total * 100) END AS pct FROM public.scores)
  SELECT json_build_object(
    'total', count(*),
    'avg', COALESCE(round(avg(pct)), 0),
    'excellent', count(*) FILTER (WHERE pct >= 90),
    'veryGood', count(*) FILTER (WHERE pct >= 75 AND pct < 90),
    'good', count(*) FILTER (WHERE pct >= 60 AND pct < 75),
    'weak', count(*) FILTER (WHERE pct < 60)
  ) FROM p;
$$;
REVOKE ALL ON FUNCTION public.admin_score_stats() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_score_stats() TO service_role;

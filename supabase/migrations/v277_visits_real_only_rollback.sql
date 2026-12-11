-- Rollback for v277: count every row again and drop the verdict columns.
DROP INDEX IF EXISTS public.idx_page_visits_real;
ALTER TABLE public.page_visits DROP COLUMN IF EXISTS filter_reason;
ALTER TABLE public.page_visits DROP COLUMN IF EXISTS filtered;

CREATE OR REPLACE FUNCTION public.visits_summary(p_since TIMESTAMPTZ)
RETURNS JSONB
LANGUAGE sql
STABLE
AS $$
  SELECT jsonb_build_object(
    'total', (SELECT count(*) FROM public.page_visits WHERE ts >= p_since),
    'by_platform', (
      SELECT coalesce(jsonb_object_agg(platform, n), '{}'::jsonb)
      FROM (SELECT platform, count(*) AS n FROM public.page_visits WHERE ts >= p_since GROUP BY platform) s
    ),
    'by_site', (
      SELECT coalesce(jsonb_object_agg(site, n), '{}'::jsonb)
      FROM (SELECT site, count(*) AS n FROM public.page_visits WHERE ts >= p_since GROUP BY site) s
    ),
    'countries', (
      SELECT coalesce(jsonb_agg(jsonb_build_object('name', name, 'count', n) ORDER BY n DESC), '[]'::jsonb)
      FROM (
        SELECT coalesce(country, 'غير معروف') AS name, count(*) AS n FROM public.page_visits
        WHERE ts >= p_since GROUP BY 1 ORDER BY n DESC LIMIT 10
      ) c
    ),
    'cities', (
      SELECT coalesce(jsonb_agg(jsonb_build_object('name', name, 'count', n) ORDER BY n DESC), '[]'::jsonb)
      FROM (
        SELECT coalesce(city, 'غير معروف') AS name, count(*) AS n FROM public.page_visits
        WHERE ts >= p_since GROUP BY 1 ORDER BY n DESC LIMIT 10
      ) c
    )
  );
$$;
REVOKE ALL ON FUNCTION public.visits_summary(TIMESTAMPTZ) FROM anon, authenticated;

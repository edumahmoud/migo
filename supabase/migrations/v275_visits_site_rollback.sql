-- Rollback for v275: drop the per-site split and put visits_summary back to v264.
DROP INDEX IF EXISTS public.idx_page_visits_site_ts;
ALTER TABLE public.page_visits DROP CONSTRAINT IF EXISTS page_visits_site_check;
ALTER TABLE public.page_visits DROP COLUMN IF EXISTS site;

CREATE OR REPLACE FUNCTION public.visits_summary(p_since TIMESTAMPTZ)
RETURNS JSONB
LANGUAGE sql
STABLE
AS $$
  SELECT jsonb_build_object(
    'total', (SELECT count(*) FROM public.page_visits WHERE ts >= p_since),
    'by_platform', (
      SELECT coalesce(jsonb_object_agg(platform, n), '{}'::jsonb)
      FROM (
        SELECT platform, count(*) AS n
        FROM public.page_visits
        WHERE ts >= p_since
        GROUP BY platform
      ) s
    ),
    'countries', (
      SELECT coalesce(jsonb_agg(jsonb_build_object('name', name, 'count', n) ORDER BY n DESC), '[]'::jsonb)
      FROM (
        SELECT coalesce(country, 'غير معروف') AS name, count(*) AS n
        FROM public.page_visits
        WHERE ts >= p_since
        GROUP BY 1
        ORDER BY n DESC
        LIMIT 10
      ) c
    ),
    'cities', (
      SELECT coalesce(jsonb_agg(jsonb_build_object('name', name, 'count', n) ORDER BY n DESC), '[]'::jsonb)
      FROM (
        SELECT coalesce(city, 'غير معروف') AS name, count(*) AS n
        FROM public.page_visits
        WHERE ts >= p_since
        GROUP BY 1
        ORDER BY n DESC
        LIMIT 10
      ) c
    )
  );
$$;
REVOKE ALL ON FUNCTION public.visits_summary(TIMESTAMPTZ) FROM anon, authenticated;

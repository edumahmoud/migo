-- Rollback of v286: the city list goes back to names only.
CREATE OR REPLACE FUNCTION public.visits_summary(p_since TIMESTAMPTZ, p_until TIMESTAMPTZ DEFAULT now())
RETURNS JSONB
LANGUAGE sql
STABLE
AS $$
  SELECT jsonb_build_object(
    'total', (SELECT count(*) FROM public.page_visits WHERE ts >= p_since AND ts < p_until AND NOT filtered),
    'raw_total', (SELECT count(*) FROM public.page_visits WHERE ts >= p_since AND ts < p_until),
    'filtered_total', (SELECT count(*) FROM public.page_visits WHERE ts >= p_since AND ts < p_until AND filtered),
    'by_platform', (
      SELECT coalesce(jsonb_object_agg(platform, n), '{}'::jsonb)
      FROM (
        SELECT platform, count(*) AS n FROM public.page_visits
        WHERE ts >= p_since AND ts < p_until AND NOT filtered GROUP BY platform
      ) s
    ),
    'by_site', (
      SELECT coalesce(jsonb_object_agg(site, n), '{}'::jsonb)
      FROM (
        SELECT site, count(*) AS n FROM public.page_visits
        WHERE ts >= p_since AND ts < p_until AND NOT filtered GROUP BY site
      ) s
    ),
    'countries', (
      SELECT coalesce(jsonb_agg(jsonb_build_object('name', name, 'count', n) ORDER BY n DESC), '[]'::jsonb)
      FROM (
        SELECT coalesce(country, 'غير معروف') AS name, count(*) AS n FROM public.page_visits
        WHERE ts >= p_since AND ts < p_until AND NOT filtered GROUP BY 1 ORDER BY n DESC LIMIT 10
      ) c
    ),
    'cities', (
      SELECT coalesce(jsonb_agg(jsonb_build_object('name', name, 'count', n) ORDER BY n DESC), '[]'::jsonb)
      FROM (
        SELECT coalesce(city, 'غير معروف') AS name, count(*) AS n FROM public.page_visits
        WHERE ts >= p_since AND ts < p_until AND NOT filtered GROUP BY 1 ORDER BY n DESC LIMIT 10
      ) c
    )
  );
$$;
REVOKE ALL ON FUNCTION public.visits_summary(TIMESTAMPTZ, TIMESTAMPTZ) FROM anon, authenticated;

-- v277: count people, not bots.
--
-- Every visit row now carries a verdict: `filtered` says the visitor looked
-- automated (a crawler, a link preview, a headless browser) or came from a
-- datacenter network, and `filter_reason` says which. The row is kept — nothing
-- is deleted — but the dashboard counts only the real ones and shows the raw
-- total separately.
--
-- Rows written before this migration cannot be re-classified: the visit row never
-- stored the user-agent or the IP, on purpose. They stay as they are.
--
-- Rollback: v277_visits_real_only_rollback.sql
ALTER TABLE public.page_visits
  ADD COLUMN IF NOT EXISTS filtered BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE public.page_visits
  ADD COLUMN IF NOT EXISTS filter_reason TEXT;

CREATE INDEX IF NOT EXISTS idx_page_visits_real ON public.page_visits (filtered, ts DESC);

CREATE OR REPLACE FUNCTION public.visits_summary(p_since TIMESTAMPTZ)
RETURNS JSONB
LANGUAGE sql
STABLE
AS $$
  SELECT jsonb_build_object(
    -- Real visits only; the raw count is reported separately.
    'total', (SELECT count(*) FROM public.page_visits WHERE ts >= p_since AND NOT filtered),
    'raw_total', (SELECT count(*) FROM public.page_visits WHERE ts >= p_since),
    'filtered_total', (SELECT count(*) FROM public.page_visits WHERE ts >= p_since AND filtered),
    'by_platform', (
      SELECT coalesce(jsonb_object_agg(platform, n), '{}'::jsonb)
      FROM (
        SELECT platform, count(*) AS n FROM public.page_visits
        WHERE ts >= p_since AND NOT filtered GROUP BY platform
      ) s
    ),
    'by_site', (
      SELECT coalesce(jsonb_object_agg(site, n), '{}'::jsonb)
      FROM (
        SELECT site, count(*) AS n FROM public.page_visits
        WHERE ts >= p_since AND NOT filtered GROUP BY site
      ) s
    ),
    'countries', (
      SELECT coalesce(jsonb_agg(jsonb_build_object('name', name, 'count', n) ORDER BY n DESC), '[]'::jsonb)
      FROM (
        SELECT coalesce(country, 'غير معروف') AS name, count(*) AS n FROM public.page_visits
        WHERE ts >= p_since AND NOT filtered GROUP BY 1 ORDER BY n DESC LIMIT 10
      ) c
    ),
    'cities', (
      SELECT coalesce(jsonb_agg(jsonb_build_object('name', name, 'count', n) ORDER BY n DESC), '[]'::jsonb)
      FROM (
        SELECT coalesce(city, 'غير معروف') AS name, count(*) AS n FROM public.page_visits
        WHERE ts >= p_since AND NOT filtered GROUP BY 1 ORDER BY n DESC LIMIT 10
      ) c
    )
  );
$$;
REVOKE ALL ON FUNCTION public.visits_summary(TIMESTAMPTZ) FROM anon, authenticated;

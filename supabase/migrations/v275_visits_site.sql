-- v275: tell the platform's visits from the download site's.
--
-- The download site (attendo-app-download.vercel.app) is a separate project on a
-- separate origin, with its own beacon. Without this column its visits land in the
-- same bucket as the platform's and the admin cannot see them apart.
--
-- Rollback: v275_visits_site_rollback.sql
ALTER TABLE public.page_visits
  ADD COLUMN IF NOT EXISTS site TEXT NOT NULL DEFAULT 'main';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'page_visits_site_check'
  ) THEN
    ALTER TABLE public.page_visits
      ADD CONSTRAINT page_visits_site_check CHECK (site IN ('main', 'download'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_page_visits_site_ts ON public.page_visits (site, ts DESC);

-- The same summary plus a per-site split, so one call still returns everything the
-- card shows.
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
    'by_site', (
      SELECT coalesce(jsonb_object_agg(site, n), '{}'::jsonb)
      FROM (
        SELECT site, count(*) AS n
        FROM public.page_visits
        WHERE ts >= p_since
        GROUP BY site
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

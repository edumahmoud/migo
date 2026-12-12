-- v297: keep a list of countries out of the visits page, at the query level.
--
-- The visitor asked to hide the United States from every number on the page until he
-- says otherwise. Hiding rows in the browser would leave the cards, the lines and the
-- place lists disagreeing with each other, so the exclusion lives in one place: a view
-- that drops the countries named in institution_settings.visits_hidden_countries, and
-- the three summary functions reading that view instead of the table.
--
-- Reverting is a value change, not a code change:
--   UPDATE institution_settings SET visits_hidden_countries = '{}';
--
-- Rollback: v297_visits_hidden_countries_rollback.sql
ALTER TABLE public.institution_settings
  ADD COLUMN IF NOT EXISTS visits_hidden_countries TEXT[] NOT NULL DEFAULT '{US}';

CREATE OR REPLACE VIEW public.page_visits_visible AS
  SELECT pv.*
  FROM public.page_visits pv
  WHERE coalesce(pv.country, '') <> ALL (
    coalesce((SELECT visits_hidden_countries FROM public.institution_settings LIMIT 1), '{}'::text[])
  );

GRANT SELECT ON public.page_visits_visible TO service_role;

CREATE OR REPLACE FUNCTION public.visits_summary(p_since TIMESTAMPTZ, p_until TIMESTAMPTZ DEFAULT now())
RETURNS JSONB
LANGUAGE sql
STABLE
AS $$
  SELECT jsonb_build_object(
    'total', (SELECT count(*) FROM public.page_visits_visible WHERE ts >= p_since AND ts < p_until AND NOT filtered),
    'raw_total', (SELECT count(*) FROM public.page_visits_visible WHERE ts >= p_since AND ts < p_until),
    'filtered_total', (SELECT count(*) FROM public.page_visits_visible WHERE ts >= p_since AND ts < p_until AND filtered),
    'by_platform', (
      SELECT coalesce(jsonb_object_agg(platform, n), '{}'::jsonb)
      FROM (
        SELECT platform, count(*) AS n FROM public.page_visits_visible
        WHERE ts >= p_since AND ts < p_until AND NOT filtered GROUP BY platform
      ) s
    ),
    'by_site', (
      SELECT coalesce(jsonb_object_agg(site, n), '{}'::jsonb)
      FROM (
        SELECT site, count(*) AS n FROM public.page_visits_visible
        WHERE ts >= p_since AND ts < p_until AND NOT filtered GROUP BY site
      ) s
    ),
    'countries', (
      SELECT coalesce(jsonb_agg(jsonb_build_object('name', name, 'count', n) ORDER BY n DESC), '[]'::jsonb)
      FROM (
        SELECT coalesce(country, 'غير معروف') AS name, count(*) AS n FROM public.page_visits_visible
        WHERE ts >= p_since AND ts < p_until AND NOT filtered GROUP BY 1 ORDER BY n DESC LIMIT 10
      ) c
    ),
    'cities', (
      SELECT coalesce(jsonb_agg(jsonb_build_object('name', name, 'count', n) ORDER BY n DESC), '[]'::jsonb)
      FROM (
        SELECT (coalesce(city, 'غير معروف') || ' · ' || coalesce(country, '—')) AS name, count(*) AS n
        FROM public.page_visits_visible
        WHERE ts >= p_since AND ts < p_until AND NOT filtered
        GROUP BY city, country ORDER BY n DESC LIMIT 10
      ) c
    )
  );
$$;

CREATE OR REPLACE FUNCTION public.visits_series(p_since TIMESTAMPTZ, p_until TIMESTAMPTZ)
RETURNS JSONB
LANGUAGE sql
STABLE
AS $$
  WITH days AS (
    SELECT generate_series(
      date_trunc('day', p_since AT TIME ZONE 'Africa/Cairo'),
      date_trunc('day', p_until AT TIME ZONE 'Africa/Cairo'),
      interval '1 day'
    )::date AS day
  ), counted AS (
    SELECT (ts AT TIME ZONE 'Africa/Cairo')::date AS day, count(*) AS visits
    FROM public.page_visits_visible
    WHERE ts >= p_since AND ts < p_until AND NOT filtered
    GROUP BY 1
  )
  SELECT coalesce(
    jsonb_agg(jsonb_build_object('day', d.day, 'visits', coalesce(c.visits, 0)) ORDER BY d.day),
    '[]'::jsonb
  )
  FROM days d
  LEFT JOIN counted c ON c.day = d.day;
$$;

CREATE OR REPLACE FUNCTION public.visits_series_split(p_since TIMESTAMPTZ, p_until TIMESTAMPTZ)
RETURNS JSONB
LANGUAGE sql
STABLE
AS $$
  WITH days AS (
    SELECT generate_series(
      date_trunc('day', p_since AT TIME ZONE 'Africa/Cairo'),
      date_trunc('day', p_until AT TIME ZONE 'Africa/Cairo'),
      interval '1 day'
    )::date AS day
  ), counted AS (
    SELECT
      (ts AT TIME ZONE 'Africa/Cairo')::date AS day,
      count(*) AS visits,
      count(*) FILTER (WHERE platform = 'web') AS web,
      count(*) FILTER (WHERE platform = 'app') AS app,
      count(*) FILTER (WHERE site = 'download') AS download_site
    FROM public.page_visits_visible
    WHERE ts >= p_since AND ts < p_until AND NOT filtered
    GROUP BY 1
  )
  SELECT coalesce(
    jsonb_agg(
      jsonb_build_object(
        'day', d.day,
        'visits', coalesce(c.visits, 0),
        'web', coalesce(c.web, 0),
        'app', coalesce(c.app, 0),
        'download_site', coalesce(c.download_site, 0)
      ) ORDER BY d.day
    ),
    '[]'::jsonb
  )
  FROM days d
  LEFT JOIN counted c ON c.day = d.day;
$$;

REVOKE ALL ON FUNCTION public.visits_summary(TIMESTAMPTZ, TIMESTAMPTZ) FROM anon, authenticated;
REVOKE ALL ON FUNCTION public.visits_series(TIMESTAMPTZ, TIMESTAMPTZ) FROM anon, authenticated;
REVOKE ALL ON FUNCTION public.visits_series_split(TIMESTAMPTZ, TIMESTAMPTZ) FROM anon, authenticated;

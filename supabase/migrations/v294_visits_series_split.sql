-- v294: a per-day series for each card, not only the total
--
-- The visits cards each show one number, and the little change chip beside it
-- told the reader almost nothing. Each card now carries its own sparkline, so
-- the series has to be split the same way the cards are: all visits, web, app
-- and the download site.
--
-- Days are Cairo days, exactly like `visits_series`, and filtered rows stay out.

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
    FROM public.page_visits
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

REVOKE ALL ON FUNCTION public.visits_series_split(TIMESTAMPTZ, TIMESTAMPTZ) FROM anon, authenticated;

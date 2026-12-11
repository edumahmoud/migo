-- v278: the visits section can be read over a day, a month or a year.
--
-- `visits_summary` already answers "how many since T", so a period is just two
-- calls to it (this window and the one before). What it cannot do is the shape:
-- the chart needs a count per day, which is what `visits_series` returns.
--
-- Days are Cairo days, so a bar never splits at UTC midnight.
--
-- Rollback: v278_visits_periods_rollback.sql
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
    FROM public.page_visits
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
REVOKE ALL ON FUNCTION public.visits_series(TIMESTAMPTZ, TIMESTAMPTZ) FROM anon, authenticated;

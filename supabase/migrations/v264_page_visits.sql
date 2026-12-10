-- v264: one row per page visit, from the site and from the app, for the admin
-- daily-visits card and its place lists.
--
-- Privacy: no raw IP is stored. `visitor_hash` is a server-side sha256 of the
-- daily salt + IP + user agent, used only to recognise the same visitor twice in
-- the same hour. `device_id` is sent by the browser, so it is stored for
-- reference and is deliberately NOT part of `dedupe_key`.
--
-- Rollback: v264_page_visits_rollback.sql
CREATE TABLE IF NOT EXISTS public.page_visits (
  id           BIGSERIAL PRIMARY KEY,
  ts           TIMESTAMPTZ NOT NULL DEFAULT now(),
  path         TEXT NOT NULL CHECK (char_length(path) BETWEEN 1 AND 200),
  platform     TEXT NOT NULL CHECK (platform IN ('web', 'app')),
  country      TEXT,
  region       TEXT,
  city         TEXT,
  device_id    TEXT,
  visitor_hash TEXT NOT NULL,
  user_id      UUID REFERENCES public.users(id) ON DELETE SET NULL,
  dedupe_key   TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_page_visits_dedupe ON public.page_visits (dedupe_key);
CREATE INDEX IF NOT EXISTS idx_page_visits_ts ON public.page_visits (ts DESC);
CREATE INDEX IF NOT EXISTS idx_page_visits_place ON public.page_visits (country, city, ts DESC);

ALTER TABLE public.page_visits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.page_visits FROM anon, authenticated;
REVOKE ALL ON SEQUENCE public.page_visits_id_seq FROM anon, authenticated;

-- One call returns everything the card shows, so the admin page never pulls
-- thousands of rows to count them in the browser.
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
      ) ci
    )
  );
$$;

REVOKE ALL ON FUNCTION public.visits_summary(TIMESTAMPTZ) FROM anon, authenticated;

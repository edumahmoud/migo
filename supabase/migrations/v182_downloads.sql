-- v182: "التنزيلات" section. download_events = one row per visitor per day that clicked the tracked APK link
-- (/download/apk). Visitor is a one-way hash (no raw IP). web_installs = one row per installed web app (PWA, any OS).
-- Server (service role) only. Rollback: v182_downloads_rollback.sql
CREATE TABLE IF NOT EXISTS public.download_events (
  id          BIGSERIAL PRIMARY KEY,
  kind        TEXT NOT NULL CHECK (kind IN ('apk')),
  day         DATE NOT NULL DEFAULT ((now() AT TIME ZONE 'utc')::date),
  visitor     TEXT NOT NULL CHECK (char_length(visitor) BETWEEN 16 AND 64),
  country     TEXT,
  os          TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (kind, day, visitor)
);
CREATE INDEX IF NOT EXISTS idx_download_events_created ON public.download_events(kind, created_at DESC);
ALTER TABLE public.download_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.download_events FROM anon, authenticated;

CREATE TABLE IF NOT EXISTS public.web_installs (
  install_id  TEXT PRIMARY KEY CHECK (char_length(install_id) BETWEEN 8 AND 64),
  first_seen  TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen   TIMESTAMPTZ NOT NULL DEFAULT now(),
  launches    INTEGER NOT NULL DEFAULT 0,
  os          TEXT,
  browser     TEXT,
  ip          TEXT,
  country     TEXT,
  region      TEXT,
  city        TEXT,
  user_id     UUID REFERENCES public.users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_web_installs_last_seen ON public.web_installs(last_seen DESC);
ALTER TABLE public.web_installs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.web_installs FROM anon, authenticated;

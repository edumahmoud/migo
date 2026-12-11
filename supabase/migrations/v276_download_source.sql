-- v276: one real download counter, split by where the download came from.
--
-- `download_events` already records one row per visitor per day for the tracked
-- APK link. This adds the source of that download (the download site or the app
-- itself) and makes the daily dedupe per source, so a person who downloads on the
-- site and again inside the app counts once in each column — and repeat clicks in
-- the same place still count once.
--
-- Rollback: v276_download_source_rollback.sql
ALTER TABLE public.download_events
  ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'site';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'download_events_source_check') THEN
    ALTER TABLE public.download_events
      ADD CONSTRAINT download_events_source_check CHECK (source IN ('site', 'app'));
  END IF;
END $$;

-- The old key was (kind, day, visitor); the source is part of the identity now.
ALTER TABLE public.download_events DROP CONSTRAINT IF EXISTS download_events_kind_day_visitor_key;
CREATE UNIQUE INDEX IF NOT EXISTS uq_download_events_kind_day_visitor_source
  ON public.download_events (kind, day, visitor, source);

CREATE INDEX IF NOT EXISTS idx_download_events_source ON public.download_events (kind, source, created_at DESC);

-- One call for the numbers the Downloads page and the visits card both show.
CREATE OR REPLACE FUNCTION public.downloads_summary()
RETURNS JSONB
LANGUAGE sql
STABLE
AS $$
  SELECT jsonb_build_object(
    'total', (SELECT count(*) FROM public.download_events WHERE kind = 'apk'),
    'by_source', (
      SELECT coalesce(jsonb_object_agg(source, n), '{}'::jsonb)
      FROM (
        SELECT source, count(*) AS n FROM public.download_events WHERE kind = 'apk' GROUP BY source
      ) s
    ),
    'total_24h', (SELECT count(*) FROM public.download_events WHERE kind = 'apk' AND created_at >= now() - interval '24 hours'),
    'by_source_24h', (
      SELECT coalesce(jsonb_object_agg(source, n), '{}'::jsonb)
      FROM (
        SELECT source, count(*) AS n FROM public.download_events
        WHERE kind = 'apk' AND created_at >= now() - interval '24 hours'
        GROUP BY source
      ) s
    )
  );
$$;
REVOKE ALL ON FUNCTION public.downloads_summary() FROM anon, authenticated;

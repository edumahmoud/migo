-- Rollback for v276: back to one row per visitor per day, no source.
DROP FUNCTION IF EXISTS public.downloads_summary();
DROP INDEX IF EXISTS public.idx_download_events_source;
DROP INDEX IF EXISTS public.uq_download_events_kind_day_visitor_source;
DELETE FROM public.download_events a
  USING public.download_events b
  WHERE a.id > b.id AND a.kind = b.kind AND a.day = b.day AND a.visitor = b.visitor;
ALTER TABLE public.download_events ADD CONSTRAINT download_events_kind_day_visitor_key UNIQUE (kind, day, visitor);
ALTER TABLE public.download_events DROP CONSTRAINT IF EXISTS download_events_source_check;
ALTER TABLE public.download_events DROP COLUMN IF EXISTS source;

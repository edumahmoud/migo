-- v265: page_visits keeps counts, not people.
--
-- The admin asked for daily numbers and rough places, not per-visitor tracking.
-- So this drops everything that could point at one visitor and leaves only what
-- the card needs: when, which path, which platform, and where from. The dedupe
-- key is a hash computed on the server, so no identifier is stored next to it.
--
-- Rollback: v265_page_visits_privacy_rollback.sql
ALTER TABLE public.page_visits DROP COLUMN IF EXISTS user_id;
ALTER TABLE public.page_visits DROP COLUMN IF EXISTS device_id;
ALTER TABLE public.page_visits DROP COLUMN IF EXISTS visitor_hash;
ALTER TABLE public.page_visits DROP COLUMN IF EXISTS region;

ALTER TABLE public.page_visits DROP CONSTRAINT IF EXISTS page_visits_dedupe_is_hash;
ALTER TABLE public.page_visits
  ADD CONSTRAINT page_visits_dedupe_is_hash CHECK (dedupe_key ~ '^[0-9a-f]{64}$');

COMMENT ON COLUMN public.page_visits.dedupe_key IS
  'sha256(platform|path|visitor-hash|hour), computed on the server. Carries no readable identifier.';

-- Retention: thirty days is enough for a daily card, so nothing older stays.
CREATE OR REPLACE FUNCTION public.visits_purge(p_days INTEGER DEFAULT 30)
RETURNS INTEGER
LANGUAGE plpgsql
AS $$
DECLARE
  removed INTEGER;
BEGIN
  DELETE FROM public.page_visits
  WHERE ts < now() - make_interval(days => greatest(p_days, 1));
  GET DIAGNOSTICS removed = ROW_COUNT;
  RETURN removed;
END;
$$;

REVOKE ALL ON FUNCTION public.visits_purge(INTEGER) FROM anon, authenticated;

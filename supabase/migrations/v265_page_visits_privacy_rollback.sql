-- Rollback for v265_page_visits_privacy.sql
DROP FUNCTION IF EXISTS public.visits_purge(INTEGER);
ALTER TABLE public.page_visits DROP CONSTRAINT IF EXISTS page_visits_dedupe_is_hash;
ALTER TABLE public.page_visits ADD COLUMN IF NOT EXISTS region TEXT;
ALTER TABLE public.page_visits ADD COLUMN IF NOT EXISTS visitor_hash TEXT;
ALTER TABLE public.page_visits ADD COLUMN IF NOT EXISTS device_id TEXT;
ALTER TABLE public.page_visits ADD COLUMN IF NOT EXISTS user_id UUID REFERENCES public.users(id) ON DELETE SET NULL;

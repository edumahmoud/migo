DROP INDEX IF EXISTS public.idx_platform_announcements_audience;
ALTER TABLE public.platform_announcements DROP CONSTRAINT IF EXISTS platform_announcements_audience_check;
ALTER TABLE public.platform_announcements DROP COLUMN IF EXISTS audience;

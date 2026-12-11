-- v281: an announcement can be aimed at one audience.
--
-- `all` keeps every existing row behaving exactly as it does today: everyone sees it.
-- The other three narrow who receives it on the platform overlay.
--
-- Rollback: v281_announcement_audience_rollback.sql
ALTER TABLE public.platform_announcements
  ADD COLUMN IF NOT EXISTS audience TEXT NOT NULL DEFAULT 'all';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'platform_announcements_audience_check') THEN
    ALTER TABLE public.platform_announcements
      ADD CONSTRAINT platform_announcements_audience_check
      CHECK (audience IN ('all', 'students', 'teachers', 'supervisors'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_platform_announcements_audience
  ON public.platform_announcements (audience, is_active, start_at DESC);

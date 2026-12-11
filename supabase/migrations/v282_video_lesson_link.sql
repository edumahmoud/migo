-- v282: a video belongs to a lesson, and a lesson holds several videos.
--
-- v103 already added subject_videos.lesson_id (nullable, ON DELETE SET NULL) but
-- nothing ever wrote it: the upload route never took a lesson and the form never
-- asked for one, so every video sat at course level. The link becomes required at
-- the API and the form; the column stays nullable in the database so the videos
-- that were uploaded before this change keep working and can be linked by hand.
--
-- A lesson already accepts any number of video rows. What it could not express is
-- the order of the parts, which is what sort_order is for.
--
-- Rollback: v282_video_lesson_link_rollback.sql
ALTER TABLE public.subject_videos
  ADD COLUMN IF NOT EXISTS sort_order INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_subject_videos_lesson_order
  ON public.subject_videos (lesson_id, sort_order)
  WHERE lesson_id IS NOT NULL;

COMMENT ON COLUMN public.subject_videos.sort_order IS
  'v282: the video''s place among the parts of its lesson. 0 for rows from before the link existed.';

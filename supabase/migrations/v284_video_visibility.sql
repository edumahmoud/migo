-- v284: a teacher can hide an assigned video from the course without unassigning it.
--
-- Hiding is a switch on the video card inside the course. A hidden video stays
-- assigned to its lesson (it keeps subject_id and lesson_id) and simply stops being
-- shown to students.
--
-- Rollback: v284_video_visibility_rollback.sql
ALTER TABLE public.subject_videos
  ADD COLUMN IF NOT EXISTS is_visible BOOLEAN NOT NULL DEFAULT true;

COMMENT ON COLUMN public.subject_videos.is_visible IS
  'v284: shown to students. A hidden video stays assigned to its lesson.';

-- Defence in depth: the app already filters, and this keeps a hidden video out of a
-- student's reach even if a query forgets. Teachers keep seeing everything.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'Students see only visible videos' AND tablename = 'subject_videos') THEN
    CREATE POLICY "Students see only visible videos" ON public.subject_videos
      FOR SELECT USING (
        is_visible
        AND subject_id IN (SELECT public.get_student_subject_ids(auth.uid()))
      );
  END IF;
END $$;

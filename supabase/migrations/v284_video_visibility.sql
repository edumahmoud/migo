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
-- student's reach even if a query forgets.
--
-- It has to be RESTRICTIVE: a permissive policy only adds rows to what the others
-- allow, so a second permissive rule would change nothing. Restrictive policies AND
-- with the rest, which is what "hidden means hidden" needs. The teacher of the
-- subject still passes, because hiding must stay reversible from the course.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'Hidden videos stay with their teacher' AND tablename = 'subject_videos') THEN
    CREATE POLICY "Hidden videos stay with their teacher" ON public.subject_videos
      AS RESTRICTIVE FOR SELECT USING (
        is_visible
        OR subject_id IN (SELECT public.get_teacher_subject_ids(auth.uid()))
      );
  END IF;
END $$;

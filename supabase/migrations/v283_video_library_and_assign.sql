-- v283: a video can live in the teacher's library before it belongs to a course.
--
-- Uploading to storage is free: no course, no lesson, nobody sees it. A video
-- enters a course only by being assigned, and assignment is where the unit and the
-- lesson become mandatory. Until then the row is a library row: subject_id NULL.
--
-- Rows written before this change keep subject_id and may have lesson_id NULL
-- (three such videos existed when this was written). The new check constraint is
-- NOT VALID on purpose: it governs every new or updated row, and leaves the old
-- rows alone so they can be assigned by hand instead of disappearing.
--
-- Rollback: v283_video_library_and_assign_rollback.sql
ALTER TABLE public.subject_videos ALTER COLUMN subject_id DROP NOT NULL;

ALTER TABLE public.subject_videos
  ADD COLUMN IF NOT EXISTS assigned_at TIMESTAMPTZ;

-- The parts of one lesson need an order: a video split into parts must play in the
-- order the teacher uploaded them, not in whatever order the rows come back.
ALTER TABLE public.subject_videos
  ADD COLUMN IF NOT EXISTS sort_order INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_subject_videos_lesson_order
  ON public.subject_videos (lesson_id, sort_order)
  WHERE lesson_id IS NOT NULL;

COMMENT ON COLUMN public.subject_videos.assigned_at IS
  'v283: when the video was assigned to a lesson in a course. NULL = library video.';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'subject_videos_assignment_check'
  ) THEN
    ALTER TABLE public.subject_videos
      ADD CONSTRAINT subject_videos_assignment_check
      CHECK (
        (subject_id IS NULL AND lesson_id IS NULL)
        OR (subject_id IS NOT NULL AND lesson_id IS NOT NULL)
      ) NOT VALID;
  END IF;
END $$;

-- The existing policies all ask "is this subject mine?", which is never true for a
-- library row (subject_id NULL). The owner needs to see and manage their own
-- library, and nobody else may.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'Owner reads own library videos' AND tablename = 'subject_videos') THEN
    CREATE POLICY "Owner reads own library videos" ON public.subject_videos
      FOR SELECT USING (subject_id IS NULL AND uploaded_by = auth.uid());
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'Owner adds own library videos' AND tablename = 'subject_videos') THEN
    CREATE POLICY "Owner adds own library videos" ON public.subject_videos
      FOR INSERT WITH CHECK (subject_id IS NULL AND uploaded_by = auth.uid());
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'Owner updates own library videos' AND tablename = 'subject_videos') THEN
    CREATE POLICY "Owner updates own library videos" ON public.subject_videos
      FOR UPDATE USING (subject_id IS NULL AND uploaded_by = auth.uid());
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'Owner deletes own library videos' AND tablename = 'subject_videos') THEN
    CREATE POLICY "Owner deletes own library videos" ON public.subject_videos
      FOR DELETE USING (subject_id IS NULL AND uploaded_by = auth.uid());
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_subject_videos_library
  ON public.subject_videos (uploaded_by, created_at DESC)
  WHERE subject_id IS NULL;

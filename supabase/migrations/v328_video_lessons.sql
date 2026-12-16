-- v328: a video can be attached to more than one lesson without being copied.
--
-- Until now the course/lesson link lived on the video row itself (subject_videos.subject_id,
-- lesson_id, sort_order), so assigning a video elsewhere MOVED it. This table is that link, one
-- row per (video, lesson): subject_videos stays the teacher's library object with a single storage
-- object, and the same object can appear in several lessons, in several courses.
--
-- The old columns stay readable for one release; nothing is dropped here. Rollback is
-- v328_video_lessons_rollback.sql and is complete, because the legacy columns are untouched.

CREATE TABLE IF NOT EXISTS public.video_lessons (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  video_id    UUID NOT NULL REFERENCES public.subject_videos(id) ON DELETE CASCADE,
  lesson_id   UUID NOT NULL REFERENCES public.lessons(id) ON DELETE CASCADE,
  subject_id  UUID NOT NULL REFERENCES public.subjects(id) ON DELETE CASCADE,
  sort_order  INTEGER NOT NULL DEFAULT 0,
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  assigned_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- One attachment per lesson: assigning twice is a no-op, never a duplicate row.
  UNIQUE (video_id, lesson_id)
);

CREATE INDEX IF NOT EXISTS idx_video_lessons_lesson_order ON public.video_lessons(lesson_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_video_lessons_video ON public.video_lessons(video_id);
CREATE INDEX IF NOT EXISTS idx_video_lessons_subject ON public.video_lessons(subject_id);

-- API only, like lesson_progress: every read and write goes through a route that has already
-- authenticated the caller, so no client policy is granted here.
ALTER TABLE public.video_lessons ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE public.video_lessons IS
  'Attachment of a library video to a lesson. One subject_videos row may appear in many lessons; storage is never copied.';

-- Backfill every link that is live today, so no teacher or student loses a video when the read
-- paths switch over. A row is copied only when its lesson really belongs to its course.
INSERT INTO public.video_lessons (video_id, lesson_id, subject_id, sort_order, assigned_at)
SELECT v.id,
       v.lesson_id,
       v.subject_id,
       COALESCE(v.sort_order, 0),
       COALESCE(v.assigned_at, v.created_at, now())
FROM public.subject_videos v
JOIN public.lessons l
  ON l.id = v.lesson_id
 AND l.subject_id = v.subject_id
WHERE v.lesson_id IS NOT NULL
  AND v.subject_id IS NOT NULL
ON CONFLICT (video_id, lesson_id) DO NOTHING;

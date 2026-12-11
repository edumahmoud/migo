DROP INDEX IF EXISTS public.idx_subject_videos_library;
DROP POLICY IF EXISTS "Owner reads own library videos" ON public.subject_videos;
DROP POLICY IF EXISTS "Owner adds own library videos" ON public.subject_videos;
DROP POLICY IF EXISTS "Owner updates own library videos" ON public.subject_videos;
DROP POLICY IF EXISTS "Owner deletes own library videos" ON public.subject_videos;
ALTER TABLE public.subject_videos DROP CONSTRAINT IF EXISTS subject_videos_assignment_check;
DROP INDEX IF EXISTS public.idx_subject_videos_lesson_order;
ALTER TABLE public.subject_videos DROP COLUMN IF EXISTS sort_order;
ALTER TABLE public.subject_videos DROP COLUMN IF EXISTS assigned_at;
-- Only safe when no library rows exist; the app never creates them after a rollback.
ALTER TABLE public.subject_videos ALTER COLUMN subject_id SET NOT NULL;

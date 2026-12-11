DROP INDEX IF EXISTS public.idx_subject_videos_lesson_order;
ALTER TABLE public.subject_videos DROP COLUMN IF EXISTS sort_order;

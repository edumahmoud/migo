DROP POLICY IF EXISTS "Students see only visible videos" ON public.subject_videos;
ALTER TABLE public.subject_videos DROP COLUMN IF EXISTS is_visible;

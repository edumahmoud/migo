DROP POLICY IF EXISTS "Hidden videos stay with their teacher" ON public.subject_videos;
ALTER TABLE public.subject_videos DROP COLUMN IF EXISTS is_visible;

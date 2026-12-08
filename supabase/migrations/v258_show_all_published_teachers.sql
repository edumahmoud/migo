-- v258: platform switch for how the student side lists teachers.
--
-- OFF (default): a student sees only the teachers they are linked to.
-- ON: every published teacher is listed (the page's own filters still apply).
--
-- Teacher-code and course-code search keep working in both states; this only
-- changes the browse list. Admin-only, manual, never automatic.
ALTER TABLE public.institution_settings
  ADD COLUMN IF NOT EXISTS show_all_published_teachers boolean NOT NULL DEFAULT false;

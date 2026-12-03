-- v217: per-course content term. The teacher picks the word that describes what a
-- subject is (مقرر, مادة, كورس, تدريب, دورة — free text). Shown on the course page;
-- NULL/empty falls back to the platform default "مقرر".
ALTER TABLE public.subjects ADD COLUMN IF NOT EXISTS term_label text;
COMMENT ON COLUMN public.subjects.term_label IS 'Teacher-chosen word for the content type (v217). NULL = default مقرر.';

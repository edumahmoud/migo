-- Rollback for v328. The legacy subject_videos columns were never dropped or rewritten by the
-- forward migration, so dropping the join table restores the previous behaviour exactly.
DROP TABLE IF EXISTS public.video_lessons;

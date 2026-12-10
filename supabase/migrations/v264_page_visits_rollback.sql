-- Rollback for v264_page_visits.sql
DROP FUNCTION IF EXISTS public.visits_summary(TIMESTAMPTZ);
DROP TABLE IF EXISTS public.page_visits;

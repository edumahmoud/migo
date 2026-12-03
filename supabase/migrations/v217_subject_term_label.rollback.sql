-- Rollback for v217_subject_term_label.sql
ALTER TABLE public.subjects DROP COLUMN IF EXISTS term_label;

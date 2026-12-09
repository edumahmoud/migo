-- Rollback for v262: drop the index and the column. Safe: no other object reads
-- grant_expires_at once the code that uses it is reverted.
DROP INDEX IF EXISTS public.subject_students_grant_expiry_idx;
ALTER TABLE public.subject_students DROP COLUMN IF EXISTS grant_expires_at;

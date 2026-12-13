-- Rollback for v311: remove the governed purge.
-- Safe: it only drops the function and the two bookkeeping tables, which hold nothing
-- the app reads. If a purge was executed, its record and its backup go with this — export
-- them first if they matter.
DROP FUNCTION IF EXISTS public.purge_tables(text[], boolean, uuid, text, uuid);
DROP FUNCTION IF EXISTS public.purge_allowed_tables();
DROP TABLE IF EXISTS public.data_purge_backups;
DROP TABLE IF EXISTS public.data_purges;

-- Rollback for v181
ALTER TABLE public.app_devices DROP COLUMN IF EXISTS manufacturer;
ALTER TABLE public.app_devices DROP COLUMN IF EXISTS sdk_int;

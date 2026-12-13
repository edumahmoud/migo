-- Rollback for v312. A supervisor account left behind would fail the narrower constraint,
-- so its rows are moved back to 'admin' first; the capabilities table goes entirely.
UPDATE public.users SET role = 'admin' WHERE role = 'supervisor';
ALTER TABLE public.users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE public.users
  ADD CONSTRAINT users_role_check
  CHECK (role IN ('student', 'teacher', 'admin', 'superadmin'));
DROP FUNCTION IF EXISTS public.supervisor_has_capability(uuid, text);
DROP TABLE IF EXISTS public.supervisor_capabilities;

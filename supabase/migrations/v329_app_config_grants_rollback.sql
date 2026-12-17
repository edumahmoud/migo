-- Rollback for v329: put the original grants back.

begin;

grant select on table public.app_config to anon;
grant select, insert, update, delete on table public.app_config to authenticated;

commit;

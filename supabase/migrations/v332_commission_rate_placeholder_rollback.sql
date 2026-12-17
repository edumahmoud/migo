-- Rollback for v332: remove the placeholder row and the note column it needed.

begin;

delete from public.commission_rates
where note like 'Temporary placeholder: explicit 0% platform commission%';

alter table public.commission_rates drop column if exists note;

commit;

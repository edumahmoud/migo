-- The commission resolver no longer falls back to 0% silently: with nothing configured
-- it refuses, which is right, but it would also stop every purchase in his sandbox
-- until he picks a number.
--
-- This seeds exactly one explicit active rate at 0% — the behaviour that was implicit
-- until now — so the strict path resolves honestly instead of defaulting, and his own
-- purchase tests keep working. It is a placeholder, not a decision: when he gives the
-- number, this row is a one-line update.
--
-- The note column exists so the row says so out loud wherever it is read.

begin;

alter table public.commission_rates add column if not exists note text;

insert into public.commission_rates (rate_percentage, fixed_amount, is_active, effective_from, note)
select 0, 0, true, now(),
       'Temporary placeholder: explicit 0% platform commission, pending the platform owner''s decision. Replace this row''s rate_percentage when he sets the real number.'
where not exists (select 1 from public.commission_rates where is_active);

commit;

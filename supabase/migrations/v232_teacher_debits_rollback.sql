-- Rollback for v232: teacher debits.
drop policy if exists teacher_debits_own_read on public.teacher_debits;
drop table if exists public.teacher_debits;

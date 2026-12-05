-- v232: teacher debits (gateway fee a teacher bears on a refund)
--
-- When a teacher (or an agent acting for a teacher) refunds a course, that
-- teacher bears the payment gateway fee for it. The fee becomes a real debit
-- that is deducted from the teacher's next payouts and carried forward until
-- it is cleared.
--
-- One row per refund (UNIQUE refund_id) so the same refund can never be
-- counted twice. `applied_amount` grows as payouts settle it.

create table if not exists public.teacher_debits (
  id uuid primary key default gen_random_uuid(),
  teacher_id uuid not null references public.users(id) on delete cascade,
  refund_id uuid unique references public.refunds(id) on delete cascade,
  currency text not null default 'EGP',
  amount numeric(12,2) not null check (amount > 0),
  applied_amount numeric(12,2) not null default 0 check (applied_amount >= 0),
  status text not null default 'open' check (status in ('open', 'settled', 'void')),
  reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint teacher_debits_applied_within_amount check (applied_amount <= amount)
);

create index if not exists teacher_debits_teacher_open_idx
  on public.teacher_debits (teacher_id, currency)
  where status = 'open';

alter table public.teacher_debits enable row level security;

-- Read-only for the teacher's own rows; writes go through the service role.
drop policy if exists teacher_debits_own_read on public.teacher_debits;
create policy teacher_debits_own_read on public.teacher_debits
  for select using (auth.uid() = teacher_id);

comment on table public.teacher_debits is
  'Debits a teacher owes the platform (gateway fees he bore on refunds), deducted from later payouts.';

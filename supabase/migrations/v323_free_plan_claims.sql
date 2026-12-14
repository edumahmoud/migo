-- v323 — one free activation per student per course, recorded where nothing deletes it.
--
-- A zero-price plan used to be re-activatable every time it expired: the only trace of a
-- free activation was the order and the enrollment, and an expired or deleted enrollment
-- left nothing behind, so the same student could take the same course free forever.
--
-- This table is that trace. One row per (student, course), written the first time a student
-- activates a free plan, and never removed when the enrollment expires or is deleted. The
-- unique constraint is the enforcement: the second activation attempt loses the insert and
-- the route refuses it. It deliberately does NOT record teacher grants or admin grants —
-- those are not the free plan and must keep working.

create table if not exists public.free_plan_claims (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.users(id) on delete cascade,
  subject_id uuid not null references public.subjects(id) on delete cascade,
  plan_id uuid,
  order_id uuid,
  claimed_at timestamptz not null default now(),
  constraint free_plan_claims_one_per_course unique (student_id, subject_id)
);

create index if not exists free_plan_claims_subject_idx on public.free_plan_claims (subject_id);

-- Backfill: any student who has already taken a course free has used their one activation.
-- A free order is one with provider 'free' and amount 0. Enrollment rows that were deleted
-- are gone, but the order row is the best record that survives in the existing data.
insert into public.free_plan_claims (student_id, subject_id, plan_id, order_id, claimed_at)
select o.student_id, o.subject_id, o.plan_id, o.id, coalesce(o.created_at, now())
from public.orders o
where o.provider = 'free' and coalesce(o.amount, 0) = 0 and o.student_id is not null and o.subject_id is not null
on conflict (student_id, subject_id) do nothing;

-- Only the service role reads or writes this table; it is never exposed to a client.
alter table public.free_plan_claims enable row level security;

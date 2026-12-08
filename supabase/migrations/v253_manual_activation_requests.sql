-- v253: manual activation requests.
--
-- A teacher can no longer activate a pending order by themselves. They file a
-- request (student + course + reason) and an admin approves or rejects it.
-- Approving runs the same activation path as the old teacher button
-- (activate_subscription_after_payment), so the ledger is untouched.

create table if not exists public.manual_activation_requests (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete cascade,
  student_id uuid not null,
  subject_id uuid not null,
  teacher_id uuid not null,
  reason text not null,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  reviewed_by uuid,
  review_note text,
  reviewed_at timestamptz,
  created_at timestamptz not null default now()
);

-- One open request per order: a second ask while the first is pending is noise.
create unique index if not exists manual_activation_requests_one_open
  on public.manual_activation_requests (order_id)
  where status = 'pending';

create index if not exists manual_activation_requests_status_idx
  on public.manual_activation_requests (status, created_at desc);

create index if not exists manual_activation_requests_teacher_idx
  on public.manual_activation_requests (teacher_id, created_at desc);

alter table public.manual_activation_requests enable row level security;

comment on table public.manual_activation_requests is
  'Teacher-filed manual activation requests. Admins approve (which runs the normal activation) or reject with a reason. Reached only through the service role.';

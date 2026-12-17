-- A payment callback that does not match its order is acknowledged to the provider
-- (so it stops retrying) and then dropped on the floor: the order stays pending and
-- nothing records why. This table is that record, so a genuine mismatch is a row an
-- admin can look at instead of invisible money.
--
-- RLS is enabled with no policies: only the service role (the webhook) writes, and
-- only the service role reads. Nothing in the client can see it.

begin;

create table if not exists public.payment_anomalies (
  id uuid primary key default gen_random_uuid(),
  kind text not null,
  provider text,
  order_id uuid,
  provider_ref text,
  expected text,
  received text,
  currency text,
  detail text,
  created_at timestamptz not null default now()
);

create index if not exists payment_anomalies_created_at_idx on public.payment_anomalies (created_at desc);
create index if not exists payment_anomalies_order_idx on public.payment_anomalies (order_id);

alter table public.payment_anomalies enable row level security;
revoke all on table public.payment_anomalies from anon, authenticated;

commit;

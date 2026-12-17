-- ============================================================
-- v337: payment_anomalies becomes a work queue, not a log
-- ============================================================
-- A row is 'open' until someone (or a later automatic check) closes it. The
-- dedupe index makes a provider retry idempotent: the same mismatch on the same
-- provider reference cannot produce a second row, which is what lets the webhook
-- treat a duplicate insert as "already recorded" and still answer 200.
-- ============================================================

begin;

alter table public.payment_anomalies
  add column if not exists status text not null default 'open',
  add column if not exists resolution_note text,
  add column if not exists resolved_by uuid,
  add column if not exists resolved_at timestamptz;

alter table public.payment_anomalies
  drop constraint if exists payment_anomalies_status_check;
alter table public.payment_anomalies
  add constraint payment_anomalies_status_check
  check (status in ('open', 'resolved', 'ignored'));

create unique index if not exists payment_anomalies_dedupe_idx
  on public.payment_anomalies (kind, provider_ref)
  where provider_ref is not null;

create index if not exists payment_anomalies_open_idx
  on public.payment_anomalies (created_at desc)
  where status = 'open';

commit;

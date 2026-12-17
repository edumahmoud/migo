begin;
drop index if exists public.payment_anomalies_open_idx;
drop index if exists public.payment_anomalies_dedupe_idx;
alter table public.payment_anomalies drop constraint if exists payment_anomalies_status_check;
alter table public.payment_anomalies
  drop column if exists resolved_at,
  drop column if exists resolved_by,
  drop column if exists resolution_note,
  drop column if exists status;
commit;

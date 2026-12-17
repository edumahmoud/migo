begin;
drop index if exists public.refund_requests_execution_status_idx;
drop index if exists public.refund_requests_idempotency_key_uidx;
alter table public.refund_requests
  drop column if exists execution_attempts,
  drop column if exists provider_refund_id,
  drop column if exists idempotency_key;
commit;

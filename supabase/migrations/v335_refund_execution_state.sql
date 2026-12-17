-- ============================================================
-- v335: refund request execution state machine
-- ============================================================
-- An approved request moves approved -> executing -> completed | failed |
-- unknown. The stable idempotency key makes a retry after a crash address the
-- same refund, and provider_refund_id keeps the gateway's own id on the request
-- so reconciliation never has to guess.
-- ============================================================

begin;

alter table public.refund_requests
  add column if not exists idempotency_key text,
  add column if not exists provider_refund_id text,
  add column if not exists execution_attempts integer not null default 0;

-- Stable, unique per request: the key is derived from the request id, so a
-- retry reuses it rather than minting a new one.
update public.refund_requests
   set idempotency_key = 'refundreq:' || id::text
 where idempotency_key is null;

create unique index if not exists refund_requests_idempotency_key_uidx
  on public.refund_requests (idempotency_key)
  where idempotency_key is not null;

create index if not exists refund_requests_execution_status_idx
  on public.refund_requests (execution_status, last_execution_at)
  where execution_status = 'executing';

commit;

-- v246: give every gateway callback an identity of its own.
--
-- Until now nothing recorded "this transaction callback was already handled".
-- A retried callback was only harmless because every guard downstream happened
-- to be idempotent (order status, the activation RPC, the unique refund id).
-- That is an accident of the current code, not a guarantee, and a duplicate
-- that slips between two guards is a double charge or a double refund.
--
-- One row per gateway transaction. The webhook inserts here before any money
-- code runs: a second insert with the same key fails on the unique index, and
-- the route answers "duplicate" without touching the order, the ledger or the
-- refunds. `processed_at` is only a record of what happened — a row that was
-- never marked processed is allowed through again, so a crash mid-callback
-- cannot swallow a real payment.

CREATE TABLE IF NOT EXISTS public.payment_webhook_events (
  id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider                TEXT NOT NULL,
  -- The idempotency key: "<provider>:tx:<transactionId>", or a body hash when
  -- the callback carries no id.
  event_key               TEXT NOT NULL,
  kind                    TEXT NOT NULL DEFAULT 'unknown'
                            CHECK (kind IN ('payment', 'refund', 'unknown')),
  provider_transaction_id TEXT,
  order_id                UUID,
  payload_hash            TEXT NOT NULL,
  received_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  processed_at            TIMESTAMPTZ,
  outcome                 TEXT,
  UNIQUE (provider, event_key)
);

CREATE INDEX IF NOT EXISTS payment_webhook_events_received_idx
  ON public.payment_webhook_events (received_at DESC);

-- Service role only, like every other money table.
ALTER TABLE public.payment_webhook_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.payment_webhook_events FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.payment_webhook_events TO service_role;

COMMENT ON TABLE public.payment_webhook_events IS
  'One row per gateway callback, keyed by provider + transaction id. The webhook inserts before processing; a duplicate key means the callback was already seen.';

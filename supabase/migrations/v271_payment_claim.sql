-- v271: the payment claim gets its own column.
--
-- The "one request at a time is creating a session" claim used to be written
-- into orders.payment_attempt_at. That column is the timestamp the attempt-reuse
-- window measures, so the two meanings collided: a request that took the claim
-- and then failed left the order looking like a fresh attempt while its stored
-- checkout URL was the one that had just failed. The next tap was handed that
-- dead page back instead of a new session.
--
-- A claim is a different fact from an attempt: it is held while a request is
-- talking to the gateway and released the moment the attempt is recorded or the
-- call fails. A stale value simply expires after the claim window (60 s), so no
-- row can be left permanently locked.

ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS payment_claim_at timestamptz;

COMMENT ON COLUMN public.orders.payment_claim_at IS
  'Set while one request is creating a gateway session for this order; cleared when the attempt is recorded or the request fails. A value older than the claim window is ignored.';

-- Rollback (safe: the column carries no history and no other object depends on it)
-- ALTER TABLE public.orders DROP COLUMN IF EXISTS payment_claim_at;

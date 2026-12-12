-- v300 — DRAFT, NOT APPLIED.
--
-- The reconciliation queue the gateway-fee work still needs. Until this is
-- applied and its queue insert is proven, a payment whose provider fee is not
-- known posts the configured figure and nothing records that it is waiting.
--
-- Shape:
--   gateway_fee_posting_jobs        one row per provider transaction that still
--                                   needs its real fee
--   gateway_fee_posting_job_orders  the sibling orders that transaction paid,
--                                   with what each was charged
--
-- The insert belongs inside activate_subscription_after_payment, so the queue
-- row is written in the same transaction as the access grant. It must be
-- wrapped so a queue failure can never abort a payment: a student who paid
-- keeps access even if the queue is broken.
--
-- Deliberately not applied tonight: the function patch needs the same read-back
-- and scratch proof v299 got, and a bug here sits directly on the paid path.

BEGIN;

CREATE TABLE IF NOT EXISTS public.gateway_fee_posting_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gateway_id uuid REFERENCES public.payment_gateways(id),
  provider_txn_id text NOT NULL CHECK (length(provider_txn_id) BETWEEN 1 AND 255),
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  gross_minor bigint NOT NULL CHECK (gross_minor > 0),
  state text NOT NULL DEFAULT 'awaiting_evidence'
    CHECK (state IN ('awaiting_evidence', 'ready', 'posted', 'manual_review')),
  reason text NOT NULL DEFAULT 'not_checked' CHECK (reason IN (
    'not_checked', 'provider_unavailable', 'fee_components_missing',
    'deduction_unattributed', 'verified_fee', 'confirmed_absent',
    'historic_posting', 'allocation_mismatch', 'provider_not_wired')),
  fee_source text CHECK (fee_source IN ('callback', 'inquiry', 'configured_fallback')),
  fee_minor bigint CHECK (fee_minor >= 0 AND fee_minor <= gross_minor),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  posted_at timestamptz,
  UNIQUE (gateway_id, provider_txn_id),
  CHECK ((state = 'posted') = (posted_at IS NOT NULL)),
  CHECK (state NOT IN ('ready', 'posted') OR (fee_source IS NOT NULL AND fee_minor IS NOT NULL))
);

CREATE TABLE IF NOT EXISTS public.gateway_fee_posting_job_orders (
  job_id uuid NOT NULL REFERENCES public.gateway_fee_posting_jobs(id) ON DELETE CASCADE,
  order_id uuid NOT NULL REFERENCES public.orders(id),
  paid_minor bigint NOT NULL CHECK (paid_minor > 0),
  PRIMARY KEY (job_id, order_id)
);

CREATE INDEX IF NOT EXISTS gateway_fee_jobs_waiting_idx
  ON public.gateway_fee_posting_jobs (next_attempt_at, id)
  WHERE state = 'awaiting_evidence';

ALTER TABLE public.gateway_fee_posting_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gateway_fee_posting_job_orders ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.gateway_fee_posting_jobs, public.gateway_fee_posting_job_orders FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.gateway_fee_posting_jobs TO service_role;
GRANT SELECT, INSERT ON public.gateway_fee_posting_job_orders TO service_role;

COMMIT;

-- Then, in a second reviewed step, patch activate_subscription_after_payment to
-- insert the job when p_actual_gateway_fee IS NULL, wrapped in
-- BEGIN ... EXCEPTION WHEN OTHERS THEN NULL; END so it cannot fail a payment.

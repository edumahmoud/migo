-- Scratch/review only. Not a deployable migration until access granting, verified
-- ingestion, posting, retry and the admin view are wired in the same release.
BEGIN;
CREATE TABLE public.gateway_fee_posting_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gateway_id uuid NOT NULL REFERENCES public.payment_gateways(id),
  provider_txn_id text NOT NULL CHECK (length(provider_txn_id) BETWEEN 1 AND 255),
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  gross_minor bigint NOT NULL CHECK (gross_minor > 0),
  state text NOT NULL DEFAULT 'awaiting_evidence' CHECK (state IN ('awaiting_evidence', 'ready', 'posted', 'manual_review')),
  reason text NOT NULL DEFAULT 'not_checked' CHECK (reason IN (
    'not_checked', 'provider_unavailable', 'fee_components_missing', 'deduction_unattributed',
    'verified_fee', 'confirmed_absent', 'historic_posting', 'allocation_mismatch'
  )),
  fee_source text CHECK (fee_source IN ('callback', 'inquiry', 'configured_fallback')),
  fee_minor bigint CHECK (fee_minor >= 0 AND fee_minor <= gross_minor),
  settled_minor bigint CHECK (settled_minor > 0 AND settled_minor <= gross_minor),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  posted_at timestamptz,
  UNIQUE (gateway_id, provider_txn_id),
  CHECK ((state = 'posted') = (posted_at IS NOT NULL)),
  CHECK (state NOT IN ('ready', 'posted') OR (fee_source IS NOT NULL AND fee_minor IS NOT NULL)),
  CHECK (fee_source IS DISTINCT FROM 'configured_fallback' OR reason = 'confirmed_absent')
);
CREATE TABLE public.gateway_fee_posting_job_orders (
  job_id uuid NOT NULL REFERENCES public.gateway_fee_posting_jobs(id),
  order_id uuid NOT NULL REFERENCES public.orders(id),
  paid_minor bigint NOT NULL CHECK (paid_minor > 0),
  PRIMARY KEY (job_id, order_id)
);
CREATE INDEX gateway_fee_jobs_waiting_idx ON public.gateway_fee_posting_jobs (next_attempt_at, id)
  WHERE state = 'awaiting_evidence';
ALTER TABLE public.gateway_fee_posting_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gateway_fee_posting_job_orders ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.gateway_fee_posting_jobs, public.gateway_fee_posting_job_orders FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.gateway_fee_posting_jobs TO service_role;
GRANT SELECT, INSERT ON public.gateway_fee_posting_job_orders TO service_role;
COMMIT;

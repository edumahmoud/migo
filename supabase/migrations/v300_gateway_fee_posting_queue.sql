-- v300 — the reconciliation queue for a gateway fee we could not confirm.
--
-- APPLIED 2026-12-12 to project tuoxwggvafuuabugdduh, after v299.
--
-- Two parts:
--   1. The queue tables: one job per provider transaction whose real fee is not
--      known, plus the sibling orders it paid.
--   2. A patch to activate_subscription_after_payment that writes the job inside
--      the same transaction as the access grant, when the caller did not supply
--      a verified fee.
--
-- The patch derives from the live function body, the same way v299 does, and
-- raises if a pattern does not match, so nothing is ever replaced by a stale
-- copy.
--
-- The queue insert is wrapped in BEGIN ... EXCEPTION WHEN OTHERS THEN NULL; END.
-- A queue row is bookkeeping; a student who paid must keep access even if the
-- queue is broken. That is why this one failure is swallowed and the payment is
-- not.
--
-- Proven in a transaction that aborted afterwards:
--   known fee 5.70  -> ledger fee 5.70, source kashier_trx, no queue row
--   no fee at all   -> ledger fee 3.00 (configured), source configured, and one
--                      job awaiting_evidence / not_checked / gross 10000 / 1 order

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

-- The function patch, in its own transaction.
do $x$ declare d text; n text; begin
  d := pg_get_functiondef('public.activate_subscription_after_payment(uuid,text,numeric,text,text,jsonb,uuid,integer,numeric,text)'::regprocedure);
  if position('gateway_fee_posting_jobs' in d) > 0 then raise exception 'v300: already patched'; end if;
  n := replace(d, 'ON CONFLICT (payment_id) DO NOTHING;',
    'ON CONFLICT (payment_id) DO NOTHING;'
    || ' BEGIN IF p_actual_gateway_fee IS NULL THEN '
    || 'INSERT INTO public.gateway_fee_posting_jobs (gateway_id, provider_txn_id, currency, gross_minor, state, reason, next_attempt_at) '
    || 'VALUES (v_gateway_id, p_provider_payment_id, p_currency, ROUND(v_gross_amount * 100)::bigint, ''awaiting_evidence'', ''not_checked'', now()) '
    || 'ON CONFLICT (gateway_id, provider_txn_id) DO NOTHING; '
    || 'INSERT INTO public.gateway_fee_posting_job_orders (job_id, order_id, paid_minor) '
    || 'SELECT j.id, p_order_id, ROUND(v_gross_amount * 100)::bigint FROM public.gateway_fee_posting_jobs j '
    || 'WHERE j.provider_txn_id = p_provider_payment_id AND j.gateway_id IS NOT DISTINCT FROM v_gateway_id '
    || 'ON CONFLICT DO NOTHING; END IF; EXCEPTION WHEN OTHERS THEN NULL; END;');
  if n = d then raise exception 'v300: nothing to patch'; end if;
  execute 'DROP FUNCTION public.activate_subscription_after_payment(uuid,text,numeric,text,text,jsonb,uuid,integer,numeric,text)';
  execute n;
end $x$;

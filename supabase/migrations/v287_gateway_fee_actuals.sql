-- v287 — the fee a payment gateway actually took, per ledger entry.
--
-- financial_ledger is append-only, so the provider's own figure is never
-- written back onto a ledger row. It lands here instead: one row per ledger
-- entry per source, so a re-fetch appends nothing and an estimate can never
-- overwrite a fact.
CREATE TABLE IF NOT EXISTS public.gateway_fee_actuals (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ledger_id     uuid NOT NULL REFERENCES public.financial_ledger(id) ON DELETE CASCADE,
  provider      text NOT NULL,
  fee           numeric(14, 2),
  vat           numeric(14, 2),
  currency      text,
  -- where the number came from: paymob_inquiry | kashier_trx
  source        text NOT NULL,
  -- the provider's own reference we asked about
  provider_txn_id text,
  fetched_at    timestamptz NOT NULL DEFAULT now(),
  raw           jsonb
);

CREATE UNIQUE INDEX IF NOT EXISTS gateway_fee_actuals_ledger_source_key
  ON public.gateway_fee_actuals (ledger_id, source);

CREATE INDEX IF NOT EXISTS gateway_fee_actuals_provider_idx
  ON public.gateway_fee_actuals (provider, fetched_at DESC);

ALTER TABLE public.gateway_fee_actuals ENABLE ROW LEVEL SECURITY;

-- Readable by admins only; writes come from the service role.
DROP POLICY IF EXISTS gateway_fee_actuals_admin_read ON public.gateway_fee_actuals;
CREATE POLICY gateway_fee_actuals_admin_read ON public.gateway_fee_actuals
  FOR SELECT USING (
    EXISTS (
      SELECT 1 FROM public.users u
      WHERE u.id = auth.uid() AND u.role IN ('admin', 'superadmin')
    )
  );

COMMENT ON TABLE public.gateway_fee_actuals IS
  'Fee actually charged by the payment gateway per ledger entry, fetched from the provider API. Append-only companion to financial_ledger.';

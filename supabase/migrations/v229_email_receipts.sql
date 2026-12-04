-- v229: log of receipt emails (purchase + refund) so each one is sent at most once.
-- Existing purchases and refunds are marked 'baseline' so nobody gets an old receipt.
-- Rollback: v229_email_receipts_rollback.sql

CREATE TABLE IF NOT EXISTS public.email_receipts (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind        text NOT NULL CHECK (kind IN ('purchase', 'refund')),
  ref_key     text NOT NULL,
  user_id     uuid,
  status      text NOT NULL DEFAULT 'sending' CHECK (status IN ('sending', 'sent', 'failed', 'baseline')),
  attempts    integer NOT NULL DEFAULT 1,
  error       text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (kind, ref_key)
);

ALTER TABLE public.email_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.email_receipts FROM anon, authenticated;
GRANT ALL ON public.email_receipts TO service_role;

INSERT INTO public.email_receipts (kind, ref_key, user_id, status, attempts)
SELECT DISTINCT ON (ref) 'purchase', ref, student_id, 'baseline', 0
FROM (
  SELECT split_part(coalesce(provider_payment_id, id::text), ':', 1) AS ref, student_id
  FROM public.financial_ledger
) x
ON CONFLICT (kind, ref_key) DO NOTHING;

INSERT INTO public.email_receipts (kind, ref_key, user_id, status, attempts)
SELECT 'refund', id::text, student_id, 'baseline', 0 FROM public.refunds
ON CONFLICT (kind, ref_key) DO NOTHING;

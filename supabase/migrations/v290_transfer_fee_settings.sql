-- v290: the platform's settlement transfer-fee settings, and the fee's VAT
-- recorded separately from the fee itself.
--
-- The fee is a percentage of the payout amount; the VAT is a percentage of the
-- fee (not of the payout). Both are settings the admin can change, and both are
-- stored on the payout as two separate numbers plus their total. None of this is
-- the payment gateway fee on the student's payment (financial_ledger.gateway_fee).
ALTER TABLE public.institution_settings
  ADD COLUMN IF NOT EXISTS transfer_fee_percent numeric(6,3) NOT NULL DEFAULT 0
    CHECK (transfer_fee_percent >= 0 AND transfer_fee_percent <= 100),
  ADD COLUMN IF NOT EXISTS transfer_vat_percent numeric(6,3) NOT NULL DEFAULT 14
    CHECK (transfer_vat_percent >= 0 AND transfer_vat_percent <= 100);

COMMENT ON COLUMN public.institution_settings.transfer_fee_percent IS
  'Settlement transfer fee as a percentage of the payout amount (0 = not configured).';
COMMENT ON COLUMN public.institution_settings.transfer_vat_percent IS
  'VAT percentage applied to the settlement transfer fee, not to the payout amount.';

ALTER TABLE public.teacher_payouts
  ADD COLUMN IF NOT EXISTS transfer_vat numeric(12,2) NOT NULL DEFAULT 0
    CHECK (transfer_vat >= 0),
  -- True when the admin typed the fee instead of taking it from the settings.
  ADD COLUMN IF NOT EXISTS transfer_fee_manual boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.teacher_payouts.transfer_vat IS
  'VAT on the settlement transfer fee (separate from the fee itself).';

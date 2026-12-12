-- v289: the transfer fee of a settlement, kept separate from the gateway fee.
--
-- The gateway fee (financial_ledger.gateway_fee) is what the payment gateway
-- charged on the student's payment. This is a different thing: what the bank or
-- wallet charged to move the teacher's money. They must never be mixed, so the
-- settlement carries its own columns and its own label everywhere.
--
-- fee_bearer = 'platform' (default): the teacher receives his full share and the
-- fee is booked as a platform expense. fee_bearer = 'teacher': the fee comes off
-- what he receives, and the difference is visible on the settlement itself.
ALTER TABLE public.teacher_payouts
  ADD COLUMN IF NOT EXISTS transfer_fee numeric(12,2) NOT NULL DEFAULT 0
    CHECK (transfer_fee >= 0),
  ADD COLUMN IF NOT EXISTS fee_bearer text NOT NULL DEFAULT 'platform'
    CHECK (fee_bearer IN ('platform', 'teacher')),
  -- The real bank/wallet reference the admin types in after making the transfer.
  ADD COLUMN IF NOT EXISTS transfer_reference text
    CHECK (transfer_reference IS NULL OR length(transfer_reference) <= 120),
  -- Set when the platform bore the fee and it was booked as a platform expense.
  ADD COLUMN IF NOT EXISTS fee_expense_id uuid REFERENCES public.platform_expenses(id) ON DELETE SET NULL;

COMMENT ON COLUMN public.teacher_payouts.transfer_fee IS
  'Settlement transfer fee (bank/wallet), NOT the payment gateway fee on the student payment.';
COMMENT ON COLUMN public.teacher_payouts.fee_bearer IS
  'Who bore transfer_fee: platform (teacher received the full share) or teacher.';

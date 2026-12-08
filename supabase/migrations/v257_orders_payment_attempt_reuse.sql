-- v257 — one live gateway session per order, and a record of a duplicate charge.
--
-- A: the three columns keep the checkout URL a card attempt produced, so a
--    student who reopens the payment sheet lands on the same Paymob session
--    instead of a second chargeable one. Additive only: no existing row changes.
-- B: the event type lets the webhook record a second, different charge for an
--    already-paid order. It is a log entry — nothing touches financial_ledger.

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS payment_checkout_url   TEXT,
  ADD COLUMN IF NOT EXISTS payment_attempt_at     TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS payment_attempt_method TEXT;

COMMENT ON COLUMN public.orders.payment_checkout_url IS
  'Hosted checkout URL of the live card attempt. Reused while fresh so one order cannot open two payable sessions.';
COMMENT ON COLUMN public.orders.payment_attempt_at IS
  'When payment_checkout_url was issued. Cleared on every fresh attempt.';

-- Widen the money-event vocabulary by one value. The CHECK is dropped and
-- re-added by name; no row is read, updated or deleted.
DO $$
DECLARE c TEXT;
BEGIN
  SELECT conname INTO c
  FROM pg_constraint
  WHERE conrelid = 'public.financial_events'::regclass
    AND contype = 'c'
    AND pg_get_constraintdef(oid) LIKE '%payment.succeeded%';

  IF c IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.financial_events DROP CONSTRAINT %I', c);
  END IF;

  ALTER TABLE public.financial_events
    ADD CONSTRAINT financial_events_event_type_check CHECK (event_type IN (
      'payment.succeeded', 'payment.failed', 'payment.pending',
      'payment.duplicate_charge_detected',
      'refund.requested', 'refund.succeeded', 'refund.failed',
      'fee.charged',
      'payout.created', 'payout.paid', 'payout.failed',
      'debit.opened', 'debit.settled',
      'expense.recorded',
      'adjustment.recorded',
      'settlement.imported'
    ));
END $$;

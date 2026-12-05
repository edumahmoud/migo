-- Rollback for the read-only payment method backfill (no schema change; data under payments.raw_payload).
UPDATE public.payments SET raw_payload = raw_payload - 'paymentMethod' - 'paymentMethodChecked'
 WHERE raw_payload ? 'paymentMethod' OR raw_payload ? 'paymentMethodChecked';

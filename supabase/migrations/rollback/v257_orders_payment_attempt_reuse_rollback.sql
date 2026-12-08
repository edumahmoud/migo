ALTER TABLE public.orders
  DROP COLUMN IF EXISTS payment_checkout_url,
  DROP COLUMN IF EXISTS payment_attempt_at,
  DROP COLUMN IF EXISTS payment_attempt_method;

-- The widened CHECK is left in place on purpose: narrowing it would fail if a
-- duplicate-charge event was already recorded, and the extra value is harmless.

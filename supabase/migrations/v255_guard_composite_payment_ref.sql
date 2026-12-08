-- v255: a composite `<txn>:<orderId>` payment reference is only legitimate
-- when the order belongs to a checkout session.
--
-- Why: a multi-subject cart is ONE payment covering several orders, so the
-- activation writes one payments row per order with
-- `provider_payment_id = '<paymob_txn>:<order_id>'`. That form is fine there.
--
-- It is NOT fine for a standalone order. On 2026-12-08 a replayed signed
-- redirect activated order 36076064 (350 EGP, no transaction at Paymob at all)
-- using the transaction id of a different, already-paid order — and wrote
-- `590725063:36076064-…` into payments + financial_ledger, inventing 350 EGP of
-- revenue and 252.50 EGP of teacher earnings.
--
-- The route now refuses that replay before it gets here; this trigger makes
-- the database refuse it too, whoever the writer is (route, RPC, webhook).
-- The error message carries the code the routes check for:
--   composite_payment_ref_requires_session
--
-- Rollback: v255_guard_composite_payment_ref_rollback.sql

CREATE OR REPLACE FUNCTION public.payments_guard_composite_ref()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_session UUID;
  v_suffix  TEXT;
BEGIN
  IF NEW.provider_payment_id IS NULL OR NEW.order_id IS NULL THEN
    RETURN NEW;
  END IF;

  -- Only the `<digits>:<uuid>` form is a composite per-order reference.
  IF NEW.provider_payment_id !~ '^[0-9]+:[0-9a-fA-F-]{36}$' THEN
    RETURN NEW;
  END IF;

  v_suffix := split_part(NEW.provider_payment_id, ':', 2);

  SELECT o.checkout_session_id INTO v_session
  FROM public.orders o
  WHERE o.id = NEW.order_id;

  IF v_session IS NULL THEN
    RAISE EXCEPTION
      'composite_payment_ref_requires_session: order % is not part of a checkout session (ref %)',
      NEW.order_id, NEW.provider_payment_id
      USING ERRCODE = 'check_violation';
  END IF;

  IF v_suffix IS DISTINCT FROM NEW.order_id::text THEN
    RAISE EXCEPTION
      'composite_payment_ref_requires_session: suffix % does not match order %',
      v_suffix, NEW.order_id
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$fn$;

DROP TRIGGER IF EXISTS payments_guard_composite_ref ON public.payments;
CREATE TRIGGER payments_guard_composite_ref
BEFORE INSERT ON public.payments
FOR EACH ROW
EXECUTE FUNCTION public.payments_guard_composite_ref();

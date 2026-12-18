-- v328 — a paid coin top-up can no longer be stranded by a cancellation, and every credited
-- top-up keeps the fee the gateway actually charged.
--
-- What happened (2026-12-15, Kashier TX-5565791887): a 100 EGP / 1,000-coin top-up was collected
-- at the gateway. The coin rail never settled it — the provider callback still went to the course
-- webhook, which knew nothing about coin orders at the time — so the order stayed pending, and the
-- admin queue's "reject" cancelled it. `cancelled` is a status no settlement path looks at, and
-- coin_credit_from_payment refuses anything that is not pending/awaiting_confirmation/paid. A paid
-- order therefore could never be delivered, by design, and the money stayed with the gateway.
--
-- Three rules this adds:
--   1. Cancelling an order that carries payment evidence is refused at the data layer, not only in
--      the admin route, so a future screen or script cannot create the same trap.
--   2. A provider-verified credit may settle a cancelled order (p_allow_cancelled). The order keeps
--      the same exactly-once ledger row, so the buyer gets the coins they paid for and nothing is
--      credited twice.
--   3. A credited top-up stores the fee the gateway actually charged (fee + VAT + where it came
--      from), so coin revenue can be netted instead of reading as fee-free profit.
--
-- Additive and backward compatible: existing orders keep working with NULL fees, and a two-argument
-- call to coin_credit_from_payment still behaves exactly as before.
--
-- Rollback: v328_coin_paid_never_stranded_rollback.sql

begin;

-- -------------------------------------------------------------
-- 1. The real fee the gateway charged for this top-up
-- -------------------------------------------------------------
ALTER TABLE public.coin_orders
  ADD COLUMN IF NOT EXISTS gateway_fee            numeric(10,2),
  ADD COLUMN IF NOT EXISTS gateway_fee_vat        numeric(10,2),
  ADD COLUMN IF NOT EXISTS gateway_fee_source     text,
  ADD COLUMN IF NOT EXISTS gateway_fee_fetched_at timestamptz;

COMMENT ON COLUMN public.coin_orders.gateway_fee IS
  'The fee the gateway itself reported for this transaction (not a configured estimate). NULL until the provider answers.';
COMMENT ON COLUMN public.coin_orders.gateway_fee_vat IS
  'The VAT the gateway reported next to gateway_fee. NULL when the provider does not report it.';
COMMENT ON COLUMN public.coin_orders.gateway_fee_source IS
  'Where the fee came from: kashier_trx | paymob_trx | paymob_inquiry. NULL means no actual fee is stored yet.';

-- -------------------------------------------------------------
-- 2. A provider-verified credit may settle a cancelled order
-- -------------------------------------------------------------
-- The old signature is replaced, not overloaded: a two-argument call must reach this body, and a
-- leftover (uuid, text) function would keep winning the resolution.
DROP FUNCTION IF EXISTS public.coin_credit_from_payment(uuid, text);

CREATE OR REPLACE FUNCTION public.coin_credit_from_payment(
  p_coin_order_id uuid,
  p_provider_txn_id text DEFAULT NULL,
  p_allow_cancelled boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order public.coin_orders;
  v_balance bigint;
  v_ref text;
  v_other uuid;
BEGIN
  SELECT * INTO v_order FROM public.coin_orders WHERE id = p_coin_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'order_not_found');
  END IF;

  IF v_order.status = 'credited' THEN
    SELECT balance INTO v_balance FROM public.coin_accounts WHERE user_id = v_order.user_id;
    RETURN jsonb_build_object('ok', true, 'credited', false, 'balance', coalesce(v_balance, 0));
  END IF;

  -- A cancelled order is normally not payable: the admin queue rejected it. The single exception
  -- is a payment the provider itself confirmed (p_allow_cancelled, only passed by a verified
  -- settlement path). Without it, a rejected-but-paid order would keep the buyer's money forever.
  IF v_order.status NOT IN ('pending', 'awaiting_confirmation', 'paid')
     AND NOT (p_allow_cancelled AND v_order.status = 'cancelled') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'order_not_payable', 'status', v_order.status);
  END IF;

  -- One provider transaction, one order.
  IF p_provider_txn_id IS NOT NULL THEN
    SELECT id INTO v_other
      FROM public.coin_orders
     WHERE provider_txn_id = p_provider_txn_id AND id <> v_order.id
     LIMIT 1;
    IF v_other IS NOT NULL THEN
      RETURN jsonb_build_object('ok', false, 'error', 'transaction_already_used', 'order', v_other);
    END IF;
  END IF;

  v_ref := 'coin_order:' || v_order.id::text;

  INSERT INTO public.coin_ledger (user_id, delta, reason, coin_order_id, ref_key, note)
  VALUES (v_order.user_id, v_order.coins, 'purchase', v_order.id, v_ref, coalesce(p_provider_txn_id, v_order.provider_txn_id))
  ON CONFLICT (reason, ref_key) DO NOTHING;

  IF NOT FOUND THEN
    UPDATE public.coin_orders
       SET status = 'credited', credited_at = coalesce(credited_at, now()), updated_at = now()
     WHERE id = v_order.id;
    SELECT balance INTO v_balance FROM public.coin_accounts WHERE user_id = v_order.user_id;
    RETURN jsonb_build_object('ok', true, 'credited', false, 'balance', coalesce(v_balance, 0));
  END IF;

  INSERT INTO public.coin_accounts (user_id, balance, updated_at)
  VALUES (v_order.user_id, v_order.coins, now())
  ON CONFLICT (user_id) DO UPDATE SET balance = public.coin_accounts.balance + excluded.balance, updated_at = now()
  RETURNING balance INTO v_balance;

  UPDATE public.coin_orders
     SET status = 'credited',
         paid_at = coalesce(paid_at, now()),
         credited_at = now(),
         provider_txn_id = coalesce(p_provider_txn_id, provider_txn_id),
         updated_at = now()
   WHERE id = v_order.id;

  RETURN jsonb_build_object('ok', true, 'credited', true, 'balance', v_balance);
END $$;

REVOKE ALL ON FUNCTION public.coin_credit_from_payment(uuid, text, boolean) FROM public;
GRANT EXECUTE ON FUNCTION public.coin_credit_from_payment(uuid, text, boolean) TO service_role;

-- -------------------------------------------------------------
-- 3. Cancelling a paid top-up is refused here, whatever the caller is
-- -------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.coin_orders_guard_cancel()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.status = 'cancelled'
     AND OLD.status IS DISTINCT FROM 'cancelled'
     AND (OLD.provider_txn_id IS NOT NULL OR OLD.paid_at IS NOT NULL) THEN
    RAISE EXCEPTION
      'coin order % carries a payment (provider txn %, paid_at %) — a paid top-up is delivered or refunded, never cancelled',
      OLD.id, coalesce(OLD.provider_txn_id, '—'), coalesce(OLD.paid_at::text, '—')
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS coin_orders_guard_cancel ON public.coin_orders;
CREATE TRIGGER coin_orders_guard_cancel
  BEFORE UPDATE ON public.coin_orders
  FOR EACH ROW EXECUTE FUNCTION public.coin_orders_guard_cancel();

commit;

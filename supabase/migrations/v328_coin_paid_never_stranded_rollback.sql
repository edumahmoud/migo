-- Rollback of v328_coin_paid_never_stranded.sql
--
-- Restores the two-argument credit function and the plain coin order shape. The fee columns are
-- dropped, so a rollback loses the recorded actual fees — take a copy first if any are stored:
--   select id, gateway_fee, gateway_fee_vat, gateway_fee_source from public.coin_orders
--    where gateway_fee_source is not null;

begin;

DROP TRIGGER IF EXISTS coin_orders_guard_cancel ON public.coin_orders;
DROP FUNCTION IF EXISTS public.coin_orders_guard_cancel();

DROP FUNCTION IF EXISTS public.coin_credit_from_payment(uuid, text, boolean);

CREATE OR REPLACE FUNCTION public.coin_credit_from_payment(p_coin_order_id uuid, p_provider_txn_id text DEFAULT NULL)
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

  IF v_order.status NOT IN ('pending', 'awaiting_confirmation', 'paid') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'order_not_payable', 'status', v_order.status);
  END IF;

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

REVOKE ALL ON FUNCTION public.coin_credit_from_payment(uuid, text) FROM public;
GRANT EXECUTE ON FUNCTION public.coin_credit_from_payment(uuid, text) TO service_role;

ALTER TABLE public.coin_orders
  DROP COLUMN IF EXISTS gateway_fee,
  DROP COLUMN IF EXISTS gateway_fee_vat,
  DROP COLUMN IF EXISTS gateway_fee_source,
  DROP COLUMN IF EXISTS gateway_fee_fetched_at;

commit;

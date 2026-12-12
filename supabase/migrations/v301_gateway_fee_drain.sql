-- v301 — price a queued gateway fee, and keep the provider's own reference.
--
-- NOT APPLIED YET. Review first; this adds a function and two columns.
--
-- Part 1: orders.gateway_transaction_ref.
--   Kashier charges fees against its own reference (TX-...), not our order uuid.
--   The reference was already known at activation time (the webhook result and the
--   verify path both produce it) but only survived inside the queue job. It is now
--   kept on the order too.
--   The ledger row already carries the same reference as provider_payment_id, and
--   the transactions screen already shows it (gateway_txn_id in
--   /api/admin/financial-ledger), so no ledger column is added.
--
-- Part 2: apply_actual_gateway_fee(p_order_id, p_fee, p_source, p_transaction_ref).
--   Writes a fee onto an existing ledger row and recomputes the teacher/platform
--   split with the same formula activate_subscription_after_payment uses:
--     v_gw_share := order_fees.teacher_share_percent of the deducted fee, overridden
--     by users.gateway_fee_teacher_share when that is set;
--     teacher := round(fee * share / 100, 2); platform := fee - teacher.
--   It refuses a row that already carries a non-zero gateway fee, and refuses a
--   fee larger than the row's gross, so a second run cannot double-post.

BEGIN;

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS gateway_transaction_ref text;

COMMENT ON COLUMN public.orders.gateway_transaction_ref IS
  'The gateway''s own transaction reference (Kashier TX-...). The id fees are charged against.';
CREATE OR REPLACE FUNCTION public.apply_actual_gateway_fee(
  p_order_id uuid,
  p_fee numeric,
  p_source text,
  p_transaction_ref text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $fn$
DECLARE
  v_row public.financial_ledger%ROWTYPE;
  v_teacher_id uuid;
  v_share numeric;
  v_override numeric;
  v_teacher numeric;
  v_platform numeric;
BEGIN
  IF p_fee IS NULL OR p_fee < 0 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_fee');
  END IF;

  SELECT * INTO v_row FROM public.financial_ledger WHERE order_id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'no_ledger_row');
  END IF;

  -- Never rewrite a figure that is already posted, and never post more than was charged.
  IF COALESCE(v_row.gateway_fee, 0) > 0 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'already_posted', 'gateway_fee', v_row.gateway_fee);
  END IF;
  IF p_fee > COALESCE(v_row.gross_amount, 0) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'fee_exceeds_charge');
  END IF;

  SELECT s.teacher_id INTO v_teacher_id
  FROM public.orders o
  LEFT JOIN public.subjects s ON s.id = o.subject_id
  WHERE o.id = p_order_id;

  -- The teacher's own setting wins; the fee's default is the fallback.
  v_share := COALESCE((
    SELECT of.teacher_share_percent FROM public.order_fees of
    WHERE of.order_id = p_order_id AND of.charge_mode = 'deducted'
    ORDER BY of.sort_order LIMIT 1
  ), 0);

  SELECT u.gateway_fee_teacher_share INTO v_override FROM public.users u WHERE u.id = v_teacher_id;
  IF v_override IS NOT NULL THEN
    v_share := v_override;
  END IF;

  v_teacher := ROUND(p_fee * v_share / 100.0, 2);
  v_platform := p_fee - v_teacher;

  UPDATE public.financial_ledger
  SET gateway_fee = ROUND(p_fee, 2),
      gateway_fee_source = p_source,
      gateway_fee_mode = 'deducted',
      gateway_fee_teacher = v_teacher,
      gateway_fee_platform = v_platform,
      -- teacher_share and platform_share are left exactly as the activation
      -- posted them: this function prices a fee, it does not re-cut the split.
      updated_at = now()
  WHERE order_id = p_order_id;

  RETURN jsonb_build_object(
    'ok', true,
    'gateway_fee', ROUND(p_fee, 2),
    'teacher', v_teacher,
    'platform', v_platform,
    'share', v_share
  );
END;
$fn$;

COMMIT;

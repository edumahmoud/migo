-- v305 - a deducted fee posted after the row was priced is netted out of the side that bears it.
--
-- PREPARED, NOT APPLIED. Nothing here runs until someone applies it.
--
-- The gateway reports its fee with the transaction, so apply_actual_gateway_fee posts it
-- after the order was priced. v304 deliberately left teacher_share and platform_share
-- alone, which leaves the stored row breaking the invariant the rest of the money screens
-- rely on (gateway-fee-split.ts, the balance check in lib/finance/statement.ts and the
-- admin receipt): teacher_share + platform_share + gateway_fee = gross_amount.
--
-- This version takes the fee out of the side the ledger says bears it (gateway_fee_platform,
-- the teacher bears the rest) and keeps net_amount = the teacher's net, in the same
-- transaction as the ledger update. It nets only when the shares still add up to the gross,
-- so a row that was priced net of the fee is never charged the fee twice.
--
-- The statement and the receipt already net such a fee when they read a row, so applying
-- this changes no figure on any screen; it makes the stored row say what the screens show.

BEGIN;

DROP FUNCTION IF EXISTS public.apply_actual_gateway_fee(uuid, numeric, text, text);

CREATE OR REPLACE FUNCTION public.apply_actual_gateway_fee(
  p_order_id uuid,
  p_fee numeric,
  p_source text,
  p_transaction_ref text,
  p_provider text DEFAULT NULL,
  p_fee_vat numeric DEFAULT NULL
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
  v_fee_only numeric;
  v_shares_gross boolean;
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

  -- Has the fee already been taken out of the split? The shares of a row priced with
  -- the fee still unknown add up to the gross; a row priced net of it adds up to
  -- gross - fee.
  v_shares_gross := ROUND(v_row.teacher_share + v_row.platform_share, 2) = ROUND(v_row.gross_amount, 2);

  UPDATE public.financial_ledger
  SET gateway_fee = ROUND(p_fee, 2),
      gateway_fee_source = p_source,
      gateway_fee_mode = 'deducted',
      gateway_fee_teacher = v_teacher,
      gateway_fee_platform = v_platform,
      -- Taken out of the side that bears it, once. A row that was already priced net of
      -- the fee keeps its split.
      teacher_share = CASE WHEN v_shares_gross THEN ROUND(teacher_share - v_teacher, 2) ELSE teacher_share END,
      platform_share = CASE WHEN v_shares_gross THEN ROUND(platform_share - v_platform, 2) ELSE platform_share END,
      net_amount = CASE WHEN v_shares_gross THEN ROUND(teacher_share - v_teacher, 2) ELSE net_amount END,
      updated_at = now()
  WHERE order_id = p_order_id;

  -- The evidence row, in the same transaction as the figure it explains.
  v_fee_only := CASE
    WHEN p_fee_vat IS NULL THEN ROUND(p_fee, 2)
    ELSE ROUND(p_fee, 2) - ROUND(p_fee_vat, 2)
  END;

  INSERT INTO public.gateway_fee_actuals (ledger_id, provider, fee, vat, currency, source, provider_txn_id, raw)
  VALUES (
    v_row.id,
    COALESCE(p_provider, 'kashier'),
    v_fee_only,
    p_fee_vat,
    v_row.currency,
    p_source,
    p_transaction_ref,
    NULL
  )
  ON CONFLICT (ledger_id, source) DO NOTHING;

  RETURN jsonb_build_object(
    'ok', true,
    'gateway_fee', ROUND(p_fee, 2),
    'teacher', v_teacher,
    'platform', v_platform,
    'share', v_share,
    'shares_netted', v_shares_gross
  );
END;
$fn$;

COMMIT;

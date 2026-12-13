-- Rollback for v305: restore the v304 function, which prices the fee and leaves the split alone.
--
-- Safe in either order with v306's rollback: the statement and the receipt net a posted fee
-- themselves, so the screens read the same figures whichever shape the rows are in.

-- v304 (restored) - the fee the drain posts also writes its evidence row, in one transaction.
--
-- APPLIED 2026-12-13 to project tuoxwggvafuuabugdduh.
--
-- apply_actual_gateway_fee priced the ledger and stopped there. gateway_fee_actuals,
-- which is what the admin screen reads first, was left empty, so the screen showed
-- the ledger figure labelled "estimated" even though the figure had just been read
-- from the provider. Two numbers, one of them undocumented.
--
-- The evidence row is now written by the same function, in the same transaction as
-- the ledger update, so the label cannot drift from the number it describes.
--
-- The evidence row carries the fee WITHOUT its VAT, which is how the backfill
-- endpoint stores it (fee 5.00, vat 0.70), while the ledger carries the total. The
-- two new arguments are optional: a caller that passes neither still prices the
-- ledger, and the evidence row then records the total as the fee with no VAT split,
-- which is honest rather than invented.
--
-- Idempotent on the table's own unique key (ledger_id, source): a second posting
-- for the same ledger row and source inserts nothing.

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
    'share', v_share
  );
END;
$fn$;

COMMIT;

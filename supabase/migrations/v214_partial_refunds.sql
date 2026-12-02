-- v214: partial refunds. Several completed refunds may exist for one ledger
-- row as long as their sum stays within the gross amount. Only one refund can
-- be pending at a time (blocks double clicks). The ledger row becomes
-- 'refunded' only when the completed refunds add up to the full amount.

DROP INDEX IF EXISTS public.refunds_one_active_per_ledger;
CREATE UNIQUE INDEX IF NOT EXISTS refunds_one_pending_per_ledger
  ON public.refunds(ledger_id) WHERE status = 'pending';

CREATE OR REPLACE FUNCTION public.finalize_refund(p_refund_id uuid, p_provider_refund_id text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_ref public.refunds%ROWTYPE;
  v_ledger public.financial_ledger%ROWTYPE;
  v_done numeric;
  v_full boolean;
BEGIN
  SELECT * INTO v_ref FROM public.refunds WHERE id = p_refund_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'refund not found'; END IF;
  IF v_ref.status = 'completed' THEN
    RETURN jsonb_build_object('already', true, 'teacher_was_settled', v_ref.teacher_was_settled, 'fully_refunded', false);
  END IF;
  IF v_ref.status <> 'pending' THEN RAISE EXCEPTION 'refund is %', v_ref.status; END IF;

  SELECT * INTO v_ledger FROM public.financial_ledger WHERE id = v_ref.ledger_id FOR UPDATE;
  IF v_ledger.status NOT IN ('paid','settled') THEN
    RAISE EXCEPTION 'ledger status is %', v_ledger.status;
  END IF;

  SELECT COALESCE(sum(amount), 0) INTO v_done FROM public.refunds
   WHERE ledger_id = v_ref.ledger_id AND status = 'completed';
  IF v_done + v_ref.amount > v_ledger.gross_amount THEN
    RAISE EXCEPTION 'refund exceeds the paid amount';
  END IF;
  v_full := (v_done + v_ref.amount) >= v_ledger.gross_amount;

  IF v_full THEN
    UPDATE public.financial_ledger SET status = 'refunded', updated_at = now() WHERE id = v_ref.ledger_id;
  END IF;
  UPDATE public.refunds
     SET status = 'completed',
         provider_refund_id = COALESCE(p_provider_refund_id, provider_refund_id),
         teacher_was_settled = (v_ledger.status = 'settled'),
         completed_at = now(), updated_at = now()
   WHERE id = p_refund_id;

  RETURN jsonb_build_object('already', false, 'teacher_was_settled', v_ledger.status = 'settled', 'fully_refunded', v_full);
END $$;

REVOKE ALL ON FUNCTION public.finalize_refund(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finalize_refund(uuid, text) TO service_role;

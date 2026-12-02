-- Rollback v214. Fails on the index if a ledger row already has several completed refunds.
DROP INDEX IF EXISTS public.refunds_one_pending_per_ledger;
CREATE UNIQUE INDEX IF NOT EXISTS refunds_one_active_per_ledger
  ON public.refunds(ledger_id) WHERE status IN ('pending','completed');

CREATE OR REPLACE FUNCTION public.finalize_refund(p_refund_id uuid, p_provider_refund_id text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_ref public.refunds%ROWTYPE;
  v_ledger_status text;
BEGIN
  SELECT * INTO v_ref FROM public.refunds WHERE id = p_refund_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'refund not found'; END IF;
  IF v_ref.status = 'completed' THEN
    RETURN jsonb_build_object('already', true, 'teacher_was_settled', v_ref.teacher_was_settled);
  END IF;
  IF v_ref.status <> 'pending' THEN RAISE EXCEPTION 'refund is %', v_ref.status; END IF;
  SELECT status INTO v_ledger_status FROM public.financial_ledger WHERE id = v_ref.ledger_id FOR UPDATE;
  IF v_ledger_status NOT IN ('paid','settled') THEN
    RAISE EXCEPTION 'ledger status is %', v_ledger_status;
  END IF;
  UPDATE public.financial_ledger SET status = 'refunded', updated_at = now() WHERE id = v_ref.ledger_id;
  UPDATE public.refunds
     SET status = 'completed',
         provider_refund_id = COALESCE(p_provider_refund_id, provider_refund_id),
         teacher_was_settled = (v_ledger_status = 'settled'),
         completed_at = now(), updated_at = now()
   WHERE id = p_refund_id;
  RETURN jsonb_build_object('already', false, 'teacher_was_settled', v_ledger_status = 'settled');
END $$;

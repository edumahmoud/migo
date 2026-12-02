-- v213: real refunds. One row per refund request, with the split between
-- teacher and platform, and the recovery of the teacher part from later payouts.

CREATE TABLE IF NOT EXISTS public.refunds (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ledger_id               uuid NOT NULL REFERENCES public.financial_ledger(id) ON DELETE CASCADE,
  payment_id              uuid,
  order_id                uuid,
  student_id              uuid,
  subject_id              uuid,
  teacher_id              uuid,
  gateway_id              uuid,
  provider_transaction_id text,
  provider_refund_id      text,
  mode                    text NOT NULL DEFAULT 'gateway' CHECK (mode IN ('gateway','manual')),
  amount                  numeric(12,2) NOT NULL CHECK (amount > 0),
  currency                text NOT NULL DEFAULT 'EGP',
  teacher_part            numeric(12,2) NOT NULL DEFAULT 0,
  platform_part           numeric(12,2) NOT NULL DEFAULT 0,
  gateway_fee             numeric(12,2) NOT NULL DEFAULT 0,
  teacher_was_settled     boolean NOT NULL DEFAULT false,
  teacher_recovered       numeric(12,2) NOT NULL DEFAULT 0,
  status                  text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','completed','failed')),
  reason                  text,
  error_message           text,
  initiated_by            uuid,
  created_at              timestamptz NOT NULL DEFAULT now(),
  completed_at            timestamptz,
  updated_at              timestamptz NOT NULL DEFAULT now()
);

-- Only one live refund per ledger row (blocks double clicks and races).
CREATE UNIQUE INDEX IF NOT EXISTS refunds_one_active_per_ledger
  ON public.refunds(ledger_id) WHERE status IN ('pending','completed');
CREATE INDEX IF NOT EXISTS idx_refunds_teacher ON public.refunds(teacher_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_refunds_status ON public.refunds(status);

CREATE TABLE IF NOT EXISTS public.refund_recoveries (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  refund_id  uuid NOT NULL REFERENCES public.refunds(id) ON DELETE CASCADE,
  payout_id  uuid NOT NULL REFERENCES public.teacher_payouts(id) ON DELETE CASCADE,
  teacher_id uuid NOT NULL,
  amount     numeric(12,2) NOT NULL CHECK (amount > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_refund_recoveries_payout ON public.refund_recoveries(payout_id);
CREATE INDEX IF NOT EXISTS idx_refund_recoveries_refund ON public.refund_recoveries(refund_id);

ALTER TABLE public.teacher_payouts ADD COLUMN IF NOT EXISTS refund_deduction numeric(12,2) NOT NULL DEFAULT 0;

ALTER TABLE public.refunds ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.refund_recoveries ENABLE ROW LEVEL SECURITY;
-- No policies: service role only (all access goes through the API routes).

-- Mark a refund completed and the ledger row refunded, atomically.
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

-- Take pending refund amounts out of a payout that is being settled now.
-- Never takes more than p_available, so a payout never goes negative; the
-- rest stays owed and is taken from the next payout.
CREATE OR REPLACE FUNCTION public.apply_refund_recoveries(p_teacher_id uuid, p_payout_id uuid, p_available numeric)
RETURNS numeric
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  r record;
  v_left numeric := COALESCE(p_available, 0);
  v_take numeric;
  v_total numeric := 0;
BEGIN
  FOR r IN
    SELECT id, teacher_part, teacher_recovered FROM public.refunds
     WHERE teacher_id = p_teacher_id AND status = 'completed'
       AND teacher_was_settled AND teacher_recovered < teacher_part
     ORDER BY completed_at ASC
     FOR UPDATE
  LOOP
    EXIT WHEN v_left <= 0;
    v_take := LEAST(r.teacher_part - r.teacher_recovered, v_left);
    IF v_take > 0 THEN
      INSERT INTO public.refund_recoveries(refund_id, payout_id, teacher_id, amount)
      VALUES (r.id, p_payout_id, p_teacher_id, v_take);
      UPDATE public.refunds SET teacher_recovered = teacher_recovered + v_take, updated_at = now() WHERE id = r.id;
      v_left := v_left - v_take;
      v_total := v_total + v_take;
    END IF;
  END LOOP;
  IF v_total > 0 THEN
    UPDATE public.teacher_payouts SET refund_deduction = v_total WHERE id = p_payout_id;
  END IF;
  RETURN v_total;
END $$;

REVOKE ALL ON FUNCTION public.finalize_refund(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.apply_refund_recoveries(uuid, uuid, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finalize_refund(uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.apply_refund_recoveries(uuid, uuid, numeric) TO service_role;

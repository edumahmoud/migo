-- v299 — post the gateway fee the provider actually charged.
--
-- Until now activate_subscription_after_payment split the fee snapshotted on
-- order_fees, which is our own configured figure. Kashier reports what it
-- charged on the transaction detail, so an activation can now be given that
-- figure and will split it exactly the way v209 splits a deducted fee: the
-- teacher bears the teacher share of it, the platform the rest, and
-- gateway_fee / gateway_fee_teacher / gateway_fee_platform record both parts.
--
-- The two new parameters are trailing and default to NULL, so every existing
-- caller keeps today's behaviour: the configured fee, source 'configured'. The
-- old eight-argument signature is dropped, because CREATE OR REPLACE with extra
-- defaulted parameters would leave the old function in place and keep serving
-- it silently.
--
-- Nothing here touches an existing ledger row. financial_ledger stays one row
-- per payment, written once, with the fee it was posted with.

BEGIN;

ALTER TABLE public.financial_ledger
  ADD COLUMN IF NOT EXISTS gateway_fee_source text;

ALTER TABLE public.financial_ledger
  DROP CONSTRAINT IF EXISTS financial_ledger_gateway_fee_source_check;
ALTER TABLE public.financial_ledger
  ADD CONSTRAINT financial_ledger_gateway_fee_source_check
  CHECK (gateway_fee_source IS NULL OR gateway_fee_source IN ('kashier_trx', 'paymob_inquiry', 'configured'));

COMMENT ON COLUMN public.financial_ledger.gateway_fee_source IS
  'Where gateway_fee came from: kashier_trx or paymob_inquiry (the provider reported it), configured (our own snapshot), NULL when no fee applied.';

DROP FUNCTION IF EXISTS public.activate_subscription_after_payment(UUID, TEXT, NUMERIC, TEXT, TEXT, JSONB, UUID, INTEGER);

CREATE OR REPLACE FUNCTION public.activate_subscription_after_payment(
  p_order_id UUID,
  p_provider_payment_id TEXT,
  p_amount NUMERIC,
  p_currency TEXT,
  p_status TEXT,
  p_raw_payload JSONB,
  p_confirmed_by UUID DEFAULT NULL,
  p_period_days INTEGER DEFAULT 30,
  p_actual_gateway_fee NUMERIC DEFAULT NULL,
  p_actual_fee_source TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $fn$
DECLARE
 v_order RECORD;
 v_payment_id UUID;
 v_teacher_id UUID;
 v_gateway_id UUID;
 v_commission_rate NUMERIC(5,2);
 v_gross_amount NUMERIC(12,2);
 v_platform_share NUMERIC(12,2);
 v_teacher_share NUMERIC(12,2);
 v_net_amount NUMERIC(12,2);
 v_gateway_fee NUMERIC(12,2) := 0;
 v_ledger_exists BOOLEAN := false;
 v_subscription_total NUMERIC(12,2);
 v_platform_commission_amt NUMERIC(12,2) := 0;
 v_has_comm_row BOOLEAN := false;
 v_fixed NUMERIC(12,2) := 0;
 v_tax_amount NUMERIC(12,2) := 0;
 v_other_fees_amount NUMERIC(12,2) := 0;
 v_fees_breakdown JSONB := '[]'::jsonb;
 v_fee_row RECORD;
 v_existing_payment UUID;
 v_already_paid BOOLEAN := false;
 v_period_days INTEGER := COALESCE(p_period_days, 30);
 v_period_interval INTERVAL;
 v_gw_total NUMERIC(12,2) := 0;
 v_gw_share NUMERIC(5,2) := 0;
 v_gw_teacher NUMERIC(12,2) := 0;
 v_gw_platform NUMERIC(12,2) := 0;
 v_comm_base NUMERIC(12,2);
 v_override NUMERIC(5,2);
BEGIN
 -- Validate period days (defensive — callers should pass sane values).
 IF v_period_days <= 0 OR v_period_days > 3650 THEN
 v_period_days := 30;
 END IF;
 v_period_interval := make_interval(days => v_period_days);

 -- ─── 1. Load the order row ───
 SELECT
 o.id, o.student_id, o.subject_id, o.amount, o.currency,
 o.status, o.provider_order_ref, o.base_amount, o.grand_total,
 o.fees_breakdown, o.gateway_id, o.plan_id, o.plan_duration_days
 INTO v_order
 FROM public.orders o
 WHERE o.id = p_order_id;

 IF NOT FOUND THEN
 RETURN jsonb_build_object('success', false, 'error', 'ORDER_NOT_FOUND');
 END IF;

 -- If the order carries a plan_duration_days snapshot, prefer it
 -- over the parameter (the snapshot is the source of truth).
 IF v_order.plan_duration_days IS NOT NULL AND v_order.plan_duration_days > 0 AND v_order.plan_duration_days <= 3650 THEN
 v_period_days := v_order.plan_duration_days;
 v_period_interval := make_interval(days => v_period_days);
 END IF;

 -- ─── 2. Idempotency: skip if order already paid ───
 IF v_order.status = 'paid' THEN
 v_already_paid := true;
 -- Don't RETURN — fall through to ledger reconciliation (v85 fix).
 END IF;

 -- ─── 3. Insert payment row (idempotent on provider_payment_id) ───
 SELECT id INTO v_existing_payment
 FROM public.payments
 WHERE provider_payment_id = p_provider_payment_id;

 IF v_existing_payment IS NULL THEN
 INSERT INTO public.payments (
 order_id, provider_payment_id, amount, currency, status,
 raw_payload, confirmed_by
 ) VALUES (
 p_order_id, p_provider_payment_id, p_amount, p_currency, p_status,
 p_raw_payload, p_confirmed_by
 )
 ON CONFLICT (provider_payment_id) DO NOTHING
 RETURNING id INTO v_payment_id;

 IF v_payment_id IS NULL THEN
 -- Concurrent insert by webhook — fetch the existing row.
 SELECT id INTO v_payment_id
 FROM public.payments
 WHERE provider_payment_id = p_provider_payment_id;
 END IF;
 ELSE
 v_payment_id := v_existing_payment;
 END IF;

 -- ─── 4. Update order status ───
 UPDATE public.orders
 SET
 status = 'paid',
 paid_at = now(),
 activated_at = now(),
 updated_at = now()
 WHERE id = p_order_id AND status = 'pending';

 -- ─── 5. UPSERT enrollment (use plan duration, not hardcoded month) ───
 INSERT INTO public.subject_students
 (subject_id, student_id, status, enrollment_method, enrolled_at,
 current_period_start, current_period_end, next_billing_at, monthly_price)
 VALUES
 (v_order.subject_id, v_order.student_id, 'approved', 'self_paid', now(),
 now(), now() + v_period_interval, now() + v_period_interval, p_amount)
 ON CONFLICT (subject_id, student_id) DO UPDATE
 SET
 status = 'approved',
 enrollment_method = 'self_paid',
 enrolled_at = now(),
 monthly_price = p_amount,
 current_period_start = CASE
 WHEN subject_students.current_period_end IS NOT NULL
 AND subject_students.status = 'approved'
 AND subject_students.current_period_end > now()
 THEN subject_students.current_period_start
 ELSE now()
 END,
 current_period_end = CASE
 WHEN subject_students.current_period_end IS NOT NULL
 AND subject_students.status = 'approved'
 AND subject_students.current_period_end > now()
 THEN subject_students.current_period_end + v_period_interval
 ELSE now() + v_period_interval
 END,
 next_billing_at = CASE
 WHEN subject_students.current_period_end IS NOT NULL
 AND subject_students.status = 'approved'
 AND subject_students.current_period_end > now()
 THEN subject_students.current_period_end + v_period_interval
 ELSE now() + v_period_interval
 END;

 -- ─── 6. Activate student account (defensive — only pending → active) ───
 UPDATE public.users
 SET account_status = 'active', updated_at = now()
 WHERE id = v_order.student_id
 AND account_status IN ('pending', 'pending_verification', NULL);

 -- ─── 7. Financial ledger (idempotent on payment_id) ───
 SELECT EXISTS(
 SELECT 1 FROM public.financial_ledger WHERE payment_id = v_payment_id
 ) INTO v_ledger_exists;

 IF NOT v_ledger_exists AND v_payment_id IS NOT NULL THEN
 SELECT teacher_id INTO v_teacher_id
 FROM public.subjects WHERE id = v_order.subject_id;

 IF v_teacher_id IS NULL THEN
 v_teacher_id := '00000000-0000-0000-0000-000000000000'::uuid;
 END IF;

 v_gateway_id := v_order.gateway_id;

 -- v88 — subscription_total = base_amount (the plan/subject price
 -- BEFORE fees). Falls back to orders.amount for pre-v88 orders.
 v_subscription_total := COALESCE(v_order.base_amount, v_order.amount);

 -- v119: restore the v88/v112 fee breakdown aggregation.
 -- v116 removed this and only tracked platform_commission —
 -- losing tax + other_fees + the JSONB breakdown.
 -- We restore the full aggregation from order_fees:
 -- - platform_commission → v_platform_commission_amt
 -- - tax* → v_tax_amount
 -- - everything else → v_other_fees_amount
 -- - all rows → v_fees_breakdown (JSONB array)
 FOR v_fee_row IN
 SELECT code, name_ar, name_en, fee_kind, value, base_amount, calculated_amount, charge_mode, teacher_share_percent
 FROM public.order_fees
 WHERE order_id = p_order_id
 ORDER BY sort_order
 LOOP
 -- v209: a fee the student does NOT pay on top (charge_mode = 'deducted') is taken out of the
 -- paid price. It is kept out of the student-facing breakdown and recorded in its own columns.
 IF v_fee_row.charge_mode = 'deducted' THEN
 v_gw_total := v_gw_total + v_fee_row.calculated_amount;
 v_gw_share := v_fee_row.teacher_share_percent;
 CONTINUE;
 END IF;
 v_fees_breakdown := v_fees_breakdown || jsonb_build_object(
 'code', v_fee_row.code,
 'name_ar', v_fee_row.name_ar,
 'name_en', v_fee_row.name_en,
 'fee_kind', v_fee_row.fee_kind,
 'value', v_fee_row.value,
 'base_amount', v_fee_row.base_amount,
 'calculated_amount', v_fee_row.calculated_amount
 );
 IF v_fee_row.code = 'platform_commission' THEN
 v_has_comm_row := true;
 v_platform_commission_amt := v_platform_commission_amt + v_fee_row.calculated_amount;
 ELSIF v_fee_row.code LIKE 'tax%' THEN
 v_tax_amount := v_tax_amount + v_fee_row.calculated_amount;
 ELSE
 v_other_fees_amount := v_other_fees_amount + v_fee_row.calculated_amount;
 END IF;
 END LOOP;

 -- v119: per-teacher commission_rate snapshot (v112 logic).
 -- Resolution order:
 -- 1. users.commission_rate (per-teacher override)
 -- 2. commission_rates where is_active = true (global fallback)
 -- 3. 0
 SELECT u.commission_rate INTO v_commission_rate
 FROM public.users u WHERE u.id = v_teacher_id;

 IF v_commission_rate IS NULL THEN
 SELECT rate_percentage INTO v_commission_rate
 FROM public.commission_rates WHERE is_active = true
 ORDER BY effective_from DESC LIMIT 1;
 END IF;

 IF v_commission_rate IS NULL THEN
 v_commission_rate := 0;
 END IF;


 -- v186: the platform commission comes out of the TEACHER'S share only.
 -- The student pays the exact price (no commission row in order_fees).
 -- Orders created before v186 still carry a platform_commission row in
 -- order_fees; for those the row amount is kept (legacy behavior).
 -- v209: gateway fee deducted from the paid price. The teacher bears s% of it (teacher override,
 -- else the fee's default), the platform the rest. The commission (percentage + fixed) is computed
 -- on the price minus the teacher's part of the fee.
 -- v299: the gateway's own figure for this transaction, when the caller has it
 -- bound to the verified payment. It replaces the configured snapshot instead of
 -- being added to it, and it is refused rather than rounded into place when it is
 -- negative, larger than the charge, or names a source we do not record.
 IF p_actual_gateway_fee IS NOT NULL THEN
   IF p_actual_gateway_fee < 0
      OR p_actual_gateway_fee > COALESCE(v_order.grand_total, v_order.amount) THEN
     RETURN jsonb_build_object('success', false, 'error', 'actual_gateway_fee_invalid',
       'fee', p_actual_gateway_fee, 'gross', COALESCE(v_order.grand_total, v_order.amount));
   END IF;
   IF p_actual_fee_source IS NULL
      OR p_actual_fee_source NOT IN ('kashier_trx', 'paymob_inquiry') THEN
     RETURN jsonb_build_object('success', false, 'error', 'actual_gateway_fee_source_invalid',
       'source', p_actual_fee_source);
   END IF;
   v_gw_total := ROUND(p_actual_gateway_fee, 2);
 END IF;

 IF v_gw_total > 0 THEN
   SELECT u.gateway_fee_teacher_share INTO v_override FROM public.users u WHERE u.id = v_teacher_id;
   IF v_override IS NOT NULL THEN v_gw_share := v_override; END IF;
   v_gw_total := ROUND(v_gw_total, 2);
   v_gw_teacher := ROUND(v_gw_total * v_gw_share / 100.0, 2);
   v_gw_platform := v_gw_total - v_gw_teacher;
 END IF;
 v_comm_base := GREATEST(v_subscription_total - v_gw_teacher, 0);

 IF NOT v_has_comm_row THEN
   v_platform_commission_amt := ROUND(v_comm_base * v_commission_rate / 100.0, 2);

   -- v207: fixed amount per subscription on top of the percentage.
   SELECT u.commission_fixed_amount INTO v_fixed FROM public.users u WHERE u.id = v_teacher_id;
   IF v_fixed IS NULL THEN
     SELECT cr.fixed_amount INTO v_fixed FROM public.commission_rates cr
       WHERE cr.is_active = true ORDER BY cr.effective_from DESC LIMIT 1;
   END IF;
   v_fixed := GREATEST(COALESCE(v_fixed, 0), 0);
   v_platform_commission_amt := LEAST(v_platform_commission_amt + v_fixed, v_comm_base);
 END IF;

 -- v119: restore the v112 financial calculations.
 -- gross_amount = grand_total (what Paymob charged)
 -- platform_share = commission + tax + other_fees
 -- (everything the platform keeps)
 -- teacher_share = subscription_total - commission
 -- (teacher gets the base subscription
 -- minus ONLY the commission, NOT the fees)
 -- net_amount = teacher_share
 v_gross_amount := COALESCE(v_order.grand_total, v_order.amount);
 v_platform_share := v_platform_commission_amt - v_gw_platform + v_tax_amount + v_other_fees_amount;
 v_teacher_share := v_comm_base - v_platform_commission_amt;
 v_gateway_fee := v_gw_total;
 IF v_teacher_share < 0 THEN
 v_teacher_share := 0;
 END IF;
 v_net_amount := v_teacher_share;

 -- v119: INSERT using the EXISTING columns from v88.
 -- v116 used "metadata" which does not exist in the schema.
 -- We use subscription_total, tax_amount, other_fees_amount,
 -- fees_breakdown (all added by v88_fees_on_top.sql).
 -- Also fix status from 'pending' to 'paid' (the payment IS
 -- confirmed at this point).
 INSERT INTO public.financial_ledger (
 payment_id, order_id, student_id, subject_id, teacher_id,
 gateway_id, provider_payment_id, currency,
 gross_amount, platform_share, teacher_share, gateway_fee, net_amount,
 commission_rate, status,
 subscription_total, tax_amount, other_fees_amount, fees_breakdown,
 gateway_fee_teacher, gateway_fee_platform, gateway_fee_mode, gateway_fee_source
 ) VALUES (
 v_payment_id, p_order_id, v_order.student_id, v_order.subject_id,
 v_teacher_id, v_gateway_id, p_provider_payment_id, p_currency,
 v_gross_amount, v_platform_share, v_teacher_share, v_gateway_fee, v_net_amount,
 v_commission_rate, 'paid',
 v_subscription_total, v_tax_amount, v_other_fees_amount, v_fees_breakdown,
 v_gw_teacher, v_gw_platform, CASE WHEN v_gw_total > 0 THEN 'deducted' ELSE NULL END,
 CASE WHEN p_actual_gateway_fee IS NOT NULL THEN p_actual_fee_source
      WHEN v_gw_total > 0 THEN 'configured' ELSE NULL END
 )
 ON CONFLICT (payment_id) DO NOTHING;
 END IF;

 RETURN jsonb_build_object(
 'success', true,
 'already_paid', v_already_paid,
 'payment_id', v_payment_id,
 'period_days', v_period_days
 );
END;
$fn$;

COMMIT;

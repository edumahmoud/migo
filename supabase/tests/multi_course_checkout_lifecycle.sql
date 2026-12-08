-- =============================================================
-- multi_course_checkout_lifecycle.sql
-- One checkout session, two courses, one payment, and every report after it.
--
-- Runs on an ISOLATED test database (a copy of the schema), never on production
-- and never against a real gateway. See docs/financial-events-runbook.md.
--
-- The webhook does two things this test reproduces exactly:
--   1. it validates SUM(orders.grand_total) of the session against the amount the
--      gateway reports for the single transaction;
--   2. it calls activate_subscription_after_payment() once per sibling order with
--      provider_payment_id = '<txId>:<orderUuid>'.
--
-- What it proves:
--   A. Two orders of one session, two different courses, two different amounts:
--      one transaction, one payment per order, one ledger row per order, each
--      carrying its own '<txId>:<orderUuid>'.
--   B. Refunding one course refunds that course in full and leaves the other
--      order, its ledger row, its enrollment and its money untouched.
--   C. The reports (statement totals, per teacher/platform, per order, per day)
--      show what actually happened: collected minus refunded, with the teacher
--      and platform shares of the refunded course reversed and the remaining
--      course's shares kept.
--   D. Refunding both courses, replaying the webhook, and a failure in the
--      middle change nothing twice.
--
-- Any failed assertion raises and rolls the whole test back.
-- =============================================================

\set ON_ERROR_STOP on
\timing off

BEGIN;

-- -------------------------------------------------------------
-- 0. Clean slate (this database only)
-- -------------------------------------------------------------
ALTER TABLE public.financial_events DISABLE TRIGGER USER;
DELETE FROM public.financial_events;
ALTER TABLE public.financial_events ENABLE TRIGGER USER;
DELETE FROM public.refund_recoveries;
DELETE FROM public.teacher_debits;
DELETE FROM public.refund_requests;
DELETE FROM public.refunds;
DELETE FROM public.teacher_payout_ledger_entries;
DELETE FROM public.teacher_payout_audit_log;
DELETE FROM public.teacher_payouts;
DELETE FROM public.payment_gateway_audit_log;
DELETE FROM public.payment_webhook_events;
DELETE FROM public.paymob_statement_imports;
DELETE FROM public.financial_ledger;
DELETE FROM public.payments;
DELETE FROM public.order_fees;
DELETE FROM public.orders;
DELETE FROM public.subject_students;

SET session_replication_role = replica;
DELETE FROM public.users;
DELETE FROM public.subjects;
DELETE FROM public.payment_gateways;
SET session_replication_role = default;

-- -------------------------------------------------------------
-- 1. Seed: one teacher, one student, two courses, one gateway
-- -------------------------------------------------------------
INSERT INTO public.users (id, email, name, username, role, student_code, account_status,
                          commission_rate, bears_refund_gateway_fee, created_at, updated_at)
VALUES
  ('11111111-1111-1111-1111-111111111111', 'teacher@multicourse.test', 'Teacher', 'mc-teacher', 'teacher',
   'T-MC-1', 'active', 30, false, now() - interval '90 days', now()),
  ('22222222-2222-2222-2222-222222222222', 'student@multicourse.test', 'Student', 'mc-student', 'student',
   'S-MC-1', 'active', NULL, false, now() - interval '90 days', now());

INSERT INTO public.payment_gateways (id, provider, display_name, environment, is_enabled, is_default)
VALUES ('44444444-4444-4444-4444-444444444444', 'paymob', 'Paymob', 'sandbox', true, true);

INSERT INTO public.subjects (id, teacher_id, name, created_at, updated_at, price, currency, subscription_open)
VALUES
  ('33333333-3333-3333-3333-333333333331', '11111111-1111-1111-1111-111111111111', 'Course A', now(), now(), 400, 'EGP', true),
  ('33333333-3333-3333-3333-333333333332', '11111111-1111-1111-1111-111111111111', 'Course B', now(), now(), 300, 'EGP', true);

-- -------------------------------------------------------------
-- 2. One checkout session, two orders (two courses, two amounts)
-- -------------------------------------------------------------
INSERT INTO public.orders (id, student_id, subject_id, amount, currency, provider, status,
                           created_at, updated_at, gateway_id, checkout_session_id,
                           base_amount, fees_total, grand_total, fees_breakdown)
VALUES
  ('55555555-5555-5555-5555-555555555551', '22222222-2222-2222-2222-222222222222',
   '33333333-3333-3333-3333-333333333331', 400, 'EGP', 'paymob', 'pending',
   now() - interval '10 minutes', now() - interval '10 minutes',
   '44444444-4444-4444-4444-444444444444', '66666666-6666-6666-6666-666666666666', 400, 0, 400, '[]'::jsonb),
  ('55555555-5555-5555-5555-555555555552', '22222222-2222-2222-2222-222222222222',
   '33333333-3333-3333-3333-333333333332', 300, 'EGP', 'paymob', 'pending',
   now() - interval '10 minutes', now() - interval '10 minutes',
   '44444444-4444-4444-4444-444444444444', '66666666-6666-6666-6666-666666666666', 300, 0, 300, '[]'::jsonb);

-- The session total the webhook validates the single transaction against.
DO $$
DECLARE v_total NUMERIC; v_count INT;
BEGIN
  SELECT SUM(grand_total), COUNT(*) INTO v_total, v_count
  FROM public.orders WHERE checkout_session_id = '66666666-6666-6666-6666-666666666666';
  IF v_count <> 2 OR v_total <> 700 THEN
    RAISE EXCEPTION 'FAIL session is % orders totalling % (expected 2 orders, 700)', v_count, v_total;
  END IF;
  RAISE NOTICE 'PASS one session, two courses, one transaction amount of 700';
END $$;

-- -------------------------------------------------------------
-- 3. The webhook closes both orders from that one transaction
-- -------------------------------------------------------------
DO $$
DECLARE
  o RECORD;
  v_res JSONB;
BEGIN
  FOR o IN SELECT id, grand_total FROM public.orders
           WHERE checkout_session_id = '66666666-6666-6666-6666-666666666666' ORDER BY grand_total
  LOOP
    v_res := public.activate_subscription_after_payment(
      o.id, 'TX-MC:' || o.id, o.grand_total, 'EGP', 'paid',
      jsonb_build_object('source', 'webhook', 'transaction', 'TX-MC'));
    IF COALESCE((v_res->>'success')::BOOLEAN, FALSE) IS NOT TRUE THEN
      RAISE EXCEPTION 'FAIL activation of order % returned %', o.id, v_res;
    END IF;
  END LOOP;
END $$;

DO $$
DECLARE v_pay INT; v_led INT; v_enr INT; v_bad INT;
BEGIN
  SELECT count(*) INTO v_pay FROM public.payments;
  SELECT count(*) INTO v_led FROM public.financial_ledger;
  SELECT count(*) INTO v_enr FROM public.subject_students WHERE status = 'approved';
  SELECT count(*) INTO v_bad FROM public.financial_ledger
   WHERE provider_payment_id NOT LIKE 'TX-MC:%';
  IF v_pay <> 2 OR v_led <> 2 OR v_enr <> 2 OR v_bad <> 0 THEN
    RAISE EXCEPTION 'FAIL after activation: payments=%, ledger=%, enrollments=%, ledger rows without the per-order tx id=%',
      v_pay, v_led, v_enr, v_bad;
  END IF;
  RAISE NOTICE 'PASS two payments, two ledger rows, two enrollments, each row keyed <txId>:<orderUuid>';
END $$;

DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN SELECT l.provider_payment_id, l.gross_amount, l.teacher_share, l.platform_share, o.subject_id
           FROM public.financial_ledger l JOIN public.orders o ON o.id = l.order_id ORDER BY l.gross_amount
  LOOP
    RAISE NOTICE 'ledger row: tx=%, gross=%, teacher=%, platform=%, subject=%',
      r.provider_payment_id, r.gross_amount, r.teacher_share, r.platform_share, r.subject_id;
  END LOOP;
END $$;

-- -------------------------------------------------------------
-- 4. Refund ONE course only (course A, the 400 one)
-- -------------------------------------------------------------
DO $$
DECLARE
  v_led RECORD; v_refund UUID; v_res JSONB;
BEGIN
  SELECT l.* INTO v_led FROM public.financial_ledger l
   WHERE l.order_id = '55555555-5555-5555-5555-555555555551';

  -- Exactly what lib/finance/refund-service.ts writes: the whole remaining amount of
  -- that one ledger row, with the split the refund runs with.
  INSERT INTO public.refunds (ledger_id, payment_id, order_id, student_id, subject_id, teacher_id,
                              gateway_id, provider_transaction_id, mode, amount, currency,
                              teacher_part, platform_part, gateway_fee, teacher_was_settled, status)
  VALUES (v_led.id, v_led.payment_id, v_led.order_id, v_led.student_id, v_led.subject_id, v_led.teacher_id,
          v_led.gateway_id, v_led.provider_payment_id, 'gateway', v_led.gross_amount, v_led.currency,
          v_led.teacher_share, v_led.platform_share, v_led.gateway_fee, false, 'pending')
  RETURNING id INTO v_refund;

  v_res := public.finalize_refund(v_refund, 'RF-MC-1');
  IF COALESCE((v_res->>'fully_refunded')::BOOLEAN, FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'FAIL refunding one course was not treated as a full reversal of that course: %', v_res;
  END IF;
  RAISE NOTICE 'PASS one course refunded in full (% of that course)', v_led.gross_amount;
END $$;

DO $$
DECLARE v_a TEXT; v_b TEXT; v_b_gross NUMERIC; v_b_teacher NUMERIC; v_b_platform NUMERIC;
        v_orders INT; v_enr INT;
BEGIN
  SELECT status INTO v_a FROM public.financial_ledger WHERE order_id = '55555555-5555-5555-5555-555555555551';
  SELECT status, gross_amount, teacher_share, platform_share INTO v_b, v_b_gross, v_b_teacher, v_b_platform
    FROM public.financial_ledger WHERE order_id = '55555555-5555-5555-5555-555555555552';
  SELECT count(*) INTO v_orders FROM public.orders WHERE status = 'paid';
  SELECT count(*) INTO v_enr FROM public.subject_students WHERE status = 'approved';

  IF v_a <> 'refunded' THEN RAISE EXCEPTION 'FAIL course A ledger is %, expected refunded', v_a; END IF;
  IF v_b <> 'paid' OR v_b_gross <> 300 OR v_b_teacher <> 210 OR v_b_platform <> 90 THEN
    RAISE EXCEPTION 'FAIL course B changed: status=%, gross=%, teacher=%, platform=%', v_b, v_b_gross, v_b_teacher, v_b_platform;
  END IF;
  IF v_orders <> 2 THEN RAISE EXCEPTION 'FAIL orders paid = % (expected 2)', v_orders; END IF;
  IF v_enr <> 2 THEN RAISE EXCEPTION 'FAIL approved enrollments = % (expected 2: the refund path in the app, not finalize_refund, decides enrollment)', v_enr; END IF;
  RAISE NOTICE 'PASS course A refunded, course B untouched (300 / teacher 210 / platform 90), no other row affected';
END $$;

-- -------------------------------------------------------------
-- 5. The reports: events log vs book, and the figures they show
-- -------------------------------------------------------------
SELECT public.backfill_financial_events(
  (now() AT TIME ZONE 'Africa/Cairo')::DATE - 1,
  (now() AT TIME ZONE 'Africa/Cairo')::DATE
) AS backfill_result \gset

DO $$
DECLARE v_diffs INT; v_total BIGINT;
BEGIN
  SELECT count(*), COALESCE(SUM(ABS(diff_cents)), 0) INTO v_diffs, v_total
  FROM public.financial_events_shadow_read(
    (now() AT TIME ZONE 'Africa/Cairo')::DATE - 1,
    (now() AT TIME ZONE 'Africa/Cairo')::DATE)
  WHERE diff_cents <> 0;
  IF v_diffs <> 0 OR v_total <> 0 THEN
    RAISE EXCEPTION 'FAIL shadow read: % rows, % cents', v_diffs, v_total;
  END IF;
  RAISE NOTICE 'PASS shadow read agrees with the book to the piastre after refunding one course';
END $$;

DO $$
DECLARE r RECORD; v_gross BIGINT; v_ref BIGINT; v_teachers BIGINT; v_platform BIGINT; v_profit BIGINT;
BEGIN
  SELECT
    COALESCE(SUM(amount_cents) FILTER (WHERE event_type = 'payment.succeeded'), 0),
    COALESCE(SUM(amount_cents) FILTER (WHERE event_type = 'refund.succeeded'), 0),
    COALESCE(SUM((metadata->>'teacher_share_cents')::BIGINT) FILTER (WHERE event_type = 'payment.succeeded'), 0)
      - COALESCE(SUM((metadata->>'teacher_share_cents')::BIGINT) FILTER (WHERE event_type = 'refund.succeeded'), 0),
    COALESCE(SUM((metadata->>'platform_share_cents')::BIGINT) FILTER (WHERE event_type = 'payment.succeeded'), 0)
      - COALESCE(SUM((metadata->>'platform_share_cents')::BIGINT) FILTER (WHERE event_type = 'refund.succeeded'), 0)
  INTO v_gross, v_ref, v_teachers, v_platform
  FROM public.financial_events;

  v_profit := v_platform;

  IF v_gross <> 70000 OR v_ref <> 40000 OR v_teachers <> 21000 OR v_platform <> 9000 OR v_profit <> 9000 THEN
    RAISE EXCEPTION 'FAIL reported figures: gross=% refunds=% teachers=% platform=% profit=% (expected 70000/40000/21000/9000/9000)',
      v_gross, v_ref, v_teachers, v_platform, v_profit;
  END IF;
  RAISE NOTICE 'PASS reports show 700 collected, 400 refunded, teacher 210, platform 90';
END $$;

-- -------------------------------------------------------------
-- 6. Refund the second course too
-- -------------------------------------------------------------
DO $$
DECLARE v_led RECORD; v_refund UUID;
BEGIN
  SELECT l.* INTO v_led FROM public.financial_ledger l
   WHERE l.order_id = '55555555-5555-5555-5555-555555555552';
  INSERT INTO public.refunds (ledger_id, payment_id, order_id, student_id, subject_id, teacher_id,
                              gateway_id, provider_transaction_id, mode, amount, currency,
                              teacher_part, platform_part, gateway_fee, teacher_was_settled, status)
  VALUES (v_led.id, v_led.payment_id, v_led.order_id, v_led.student_id, v_led.subject_id, v_led.teacher_id,
          v_led.gateway_id, v_led.provider_payment_id, 'gateway', v_led.gross_amount, v_led.currency,
          v_led.teacher_share, v_led.platform_share, v_led.gateway_fee, false, 'pending')
  RETURNING id INTO v_refund;
  PERFORM public.finalize_refund(v_refund, 'RF-MC-2');
END $$;

-- In production the write path appends the event at refund time; here the backfill
-- plays that role, and it is idempotent, so it is re-run after every change.
SELECT public.backfill_financial_events(
  (now() AT TIME ZONE 'Africa/Cairo')::DATE - 1,
  (now() AT TIME ZONE 'Africa/Cairo')::DATE
) AS backfill_result_2 \gset

DO $$
DECLARE v_diffs INT; v_total BIGINT; v_teachers BIGINT; v_platform BIGINT;
BEGIN
  SELECT count(*), COALESCE(SUM(ABS(diff_cents)), 0) INTO v_diffs, v_total
  FROM public.financial_events_shadow_read(
    (now() AT TIME ZONE 'Africa/Cairo')::DATE - 1,
    (now() AT TIME ZONE 'Africa/Cairo')::DATE)
  WHERE diff_cents <> 0;
  IF v_diffs <> 0 OR v_total <> 0 THEN
    RAISE EXCEPTION 'FAIL shadow read after refunding both courses: % rows, % cents', v_diffs, v_total;
  END IF;

  SELECT COALESCE(SUM((metadata->>'teacher_share_cents')::BIGINT) FILTER (WHERE event_type = 'payment.succeeded'), 0)
       - COALESCE(SUM((metadata->>'teacher_share_cents')::BIGINT) FILTER (WHERE event_type = 'refund.succeeded'), 0),
         COALESCE(SUM((metadata->>'platform_share_cents')::BIGINT) FILTER (WHERE event_type = 'payment.succeeded'), 0)
       - COALESCE(SUM((metadata->>'platform_share_cents')::BIGINT) FILTER (WHERE event_type = 'refund.succeeded'), 0)
  INTO v_teachers, v_platform
  FROM public.financial_events;

  IF v_teachers <> 0 OR v_platform <> 0 THEN
    RAISE EXCEPTION 'FAIL after refunding both courses teacher=% platform=% (expected 0 / 0)', v_teachers, v_platform;
  END IF;
  RAISE NOTICE 'PASS both courses refunded: teacher 0, platform 0, shadow read still at zero';
END $$;

-- -------------------------------------------------------------
-- 7. The same webhook delivered twice more, and a failure in the middle
-- -------------------------------------------------------------
DO $$
DECLARE
  o RECORD; v_res JSONB; v_pay INT; v_led INT; v_refund_events INT; i INT;
BEGIN
  FOR i IN 1..2 LOOP
    FOR o IN SELECT id, grand_total FROM public.orders
             WHERE checkout_session_id = '66666666-6666-6666-6666-666666666666'
    LOOP
      v_res := public.activate_subscription_after_payment(
        o.id, 'TX-MC:' || o.id, o.grand_total, 'EGP', 'paid',
        jsonb_build_object('source', 'webhook', 'replay', i));
    END LOOP;
  END LOOP;

  SELECT count(*) INTO v_pay FROM public.payments;
  SELECT count(*) INTO v_led FROM public.financial_ledger;
  IF v_pay <> 2 OR v_led <> 2 THEN
    RAISE EXCEPTION 'FAIL replay created rows: payments=%, ledger=%', v_pay, v_led;
  END IF;

  -- A failure after the work of one order is done, before the loop finished.
  BEGIN
    FOR o IN SELECT id, grand_total FROM public.orders
             WHERE checkout_session_id = '66666666-6666-6666-6666-666666666666' ORDER BY grand_total DESC
    LOOP
      PERFORM public.activate_subscription_after_payment(
        o.id, 'TX-MC:' || o.id, o.grand_total, 'EGP', 'paid', '{}'::jsonb);
      RAISE EXCEPTION 'synthetic failure between two orders of one session';
    END LOOP;
  EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE 'PASS synthetic mid-session failure caught: %', SQLERRM;
  END;

  SELECT count(*) INTO v_pay FROM public.payments;
  SELECT count(*) INTO v_led FROM public.financial_ledger;
  SELECT count(*) INTO v_refund_events FROM public.financial_events WHERE event_type = 'refund.succeeded';
  IF v_pay <> 2 OR v_led <> 2 OR v_refund_events <> 2 THEN
    RAISE EXCEPTION 'FAIL after replay and failure: payments=%, ledger=%, refund events=%', v_pay, v_led, v_refund_events;
  END IF;
  RAISE NOTICE 'PASS replay and mid-session failure changed nothing twice';
END $$;

-- -------------------------------------------------------------
-- 8. Final picture, for the record
-- -------------------------------------------------------------
SELECT
  (SELECT count(*) FROM public.orders WHERE status = 'paid') AS orders_paid,
  (SELECT count(*) FROM public.payments) AS payments,
  (SELECT count(*) FROM public.financial_ledger WHERE status = 'refunded') AS ledger_refunded,
  (SELECT COALESCE(SUM(amount), 0) FROM public.refunds WHERE status = 'completed') AS refunded_egp,
  (SELECT count(*) FROM public.financial_events) AS events,
  (SELECT count(*) FROM public.financial_events_shadow_read(
     (now() AT TIME ZONE 'Africa/Cairo')::DATE - 1,
     (now() AT TIME ZONE 'Africa/Cairo')::DATE) WHERE diff_cents <> 0) AS shadow_diffs;

COMMIT;

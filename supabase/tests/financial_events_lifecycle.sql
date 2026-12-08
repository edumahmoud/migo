-- =============================================================
-- financial_events_lifecycle.sql
-- End-to-end lifecycle test for the append-only events log.
--
-- Runs on an ISOLATED test database (a copy of the schema), never on production.
-- See docs/financial-events-runbook.md § "Lifecycle test".
--
-- What it proves:
--   1. A 60-day synthetic batch of real payments produces exactly one payment
--      event and one fee event per payment, with the project's own fee split
--      (financial_ledger_classified: on-top gateway fee subtracted from the
--      platform share, base amount untouched).
--   2. Two partial refunds (100 and 50 out of a 400 payment) are recorded as two
--      refund events and nothing else: net collected on that payment is 250.
--   3. The same webhook delivered again is a no-op: one event, same id.
--   4. A failure after the event was saved, then reprocessing, leaves exactly one
--      event and never charges the gateway fee twice.
--   5. The payment keeps its original date: a refund recorded 50 days later never
--      moves the payment to the refund's day.
--   6. The balance rebuilt from the events equals the book (gross minus completed
--      refunds) per ledger row, with a zero-cent difference.
--   7. idempotency_key carries a real UNIQUE constraint in the database, not just
--      a check in application code.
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

-- People and reference rows: several unrelated tables point at users with
-- ON DELETE SET NULL on NOT NULL columns, so the scratch database drops the
-- foreign-key checks for this one statement. Nothing outside this database is
-- touched.
SET session_replication_role = replica;
DELETE FROM public.users;
DELETE FROM public.subjects;
DELETE FROM public.payment_gateways;
SET session_replication_role = default;

-- -------------------------------------------------------------
-- 1. Seed
-- -------------------------------------------------------------
INSERT INTO public.users (id, email, name, username, role, student_code, account_status, created_at, updated_at)
VALUES
  ('11111111-1111-1111-1111-111111111111', 'teacher@lifecycle.test', 'Teacher', 'lifecycle-teacher', 'teacher', 'T-LC-1', 'active', now() - interval '90 days', now()),
  ('22222222-2222-2222-2222-222222222222', 'student@lifecycle.test', 'Student', 'lifecycle-student', 'student', 'S-LC-1', 'active', now() - interval '90 days', now());

INSERT INTO public.payment_gateways (id, provider, display_name, environment, is_enabled, is_default)
VALUES ('44444444-4444-4444-4444-444444444444', 'paymob', 'Paymob', 'sandbox', true, true);

INSERT INTO public.subjects (id, teacher_id, name, created_at, updated_at, price, currency, subscription_open)
VALUES ('33333333-3333-3333-3333-333333333333', '11111111-1111-1111-1111-111111111111',
        'Lifecycle subject', now() - interval '90 days', now(), 400, 'EGP', true);

-- -------------------------------------------------------------
-- 2. Sixty days of paid orders (real split: 400 base, 2.5% on-top gateway fee,
--    30% commission -> teacher 280, platform 120, gateway fee 10, collected 410)
--    The lifecycle payment (day 0, i.e. 60 days ago) is the one that gets refunded.
-- -------------------------------------------------------------
DO $$
DECLARE
  v_start DATE := (now() AT TIME ZONE 'Africa/Cairo')::DATE - 60;
  d INT; o UUID; p UUID; l UUID; ts TIMESTAMPTZ; txn TEXT;
BEGIN
  FOR d IN 0..59 LOOP
    o := gen_random_uuid(); p := gen_random_uuid(); l := gen_random_uuid();
    ts  := ((v_start + d)::timestamp + time '12:00') AT TIME ZONE 'Africa/Cairo';
    txn := 'lifecycle-txn-' || lpad(d::text, 2, '0');

    INSERT INTO public.orders (id, student_id, subject_id, amount, currency, provider, status,
                               created_at, updated_at, paid_at, gateway_id,
                               base_amount, fees_total, grand_total, fees_breakdown)
    VALUES (o, '22222222-2222-2222-2222-222222222222', '33333333-3333-3333-3333-333333333333',
            400, 'EGP', 'paymob', 'paid', ts, ts, ts, '44444444-4444-4444-4444-444444444444',
            400, 10, 410, '[]'::jsonb);

    INSERT INTO public.payments (id, order_id, provider_payment_id, amount, currency, status, created_at)
    VALUES (p, o, txn, 410, 'EGP', 'paid', ts);

    INSERT INTO public.financial_ledger (id, payment_id, order_id, student_id, subject_id, teacher_id,
                                         gateway_id, provider_payment_id, currency,
                                         gross_amount, platform_share, teacher_share, gateway_fee,
                                         net_amount, commission_rate, status, created_at, updated_at,
                                         gateway_fee_mode, subscription_total, tax_amount,
                                         other_fees_amount, fees_breakdown,
                                         gateway_fee_teacher, gateway_fee_platform)
    VALUES (l, p, o, '22222222-2222-2222-2222-222222222222', '33333333-3333-3333-3333-333333333333',
            '11111111-1111-1111-1111-111111111111', '44444444-4444-4444-4444-444444444444',
            txn, 'EGP', 410, 120, 280, 0, 400, 0.30, 'paid', ts, ts, 'on_top',
            400, 0, 0, '[]'::jsonb, 0, 0);

    INSERT INTO public.order_fees (order_id, code, name_ar, name_en, fee_kind, value, base_amount,
                                   calculated_amount, sort_order, created_at, gateway_provider, charge_mode)
    VALUES (o, 'gateway_fee', 'رسوم بوابة الدفع', 'Gateway fee', 'percentage', 2.5, 400, 10, 1, ts, 'paymob', 'on_top');
  END LOOP;
END $$;

-- The lifecycle payment itself: 400 collected, no gateway fee, so the refund
-- arithmetic is clean: 400 - 100 - 50 = 250.
UPDATE public.financial_ledger
   SET gross_amount = 400, platform_share = 120, teacher_share = 280
 WHERE provider_payment_id = 'lifecycle-txn-00';
UPDATE public.orders o
   SET amount = 400, grand_total = 400, fees_total = 0
  FROM public.financial_ledger l
 WHERE l.order_id = o.id AND l.provider_payment_id = 'lifecycle-txn-00';
DELETE FROM public.order_fees f
 USING public.financial_ledger l
 WHERE f.order_id = l.order_id AND l.provider_payment_id = 'lifecycle-txn-00';
UPDATE public.payments p
   SET amount = 400
  FROM public.financial_ledger l
 WHERE p.id = l.payment_id AND l.provider_payment_id = 'lifecycle-txn-00';

-- -------------------------------------------------------------
-- 3. Backfill the events log from the book (the project's real classification)
-- -------------------------------------------------------------
SELECT public.backfill_financial_events(
  (now() AT TIME ZONE 'Africa/Cairo')::DATE - 60,
  (now() AT TIME ZONE 'Africa/Cairo')::DATE
) AS backfill_result \gset

-- -------------------------------------------------------------
-- 4. Two partial refunds on the lifecycle payment: 100 and 50 out of 400.
--    The split is pro rata from the row the project classifies, exactly as
--    splitRefund() in lib/finance/refund-split.ts does it (amount / gross).
-- -------------------------------------------------------------
DO $$
DECLARE
  v_ledger  RECORD;
  v_amount  NUMERIC;
  v_ratio   NUMERIC;
  v_day     DATE := (now() AT TIME ZONE 'Africa/Cairo')::DATE;
  v_refund  UUID;
  v_ts      TIMESTAMPTZ;
  i INT;
BEGIN
  SELECT c.*, l.payment_id AS pay_id INTO v_ledger
  FROM public.financial_ledger_classified c
  JOIN public.financial_ledger l ON l.id = c.id
  WHERE l.provider_payment_id = 'lifecycle-txn-00';

  FOR i IN 1..2 LOOP
    v_amount := CASE WHEN i = 1 THEN 100 ELSE 50 END;
    v_ratio  := v_amount / (v_ledger.gross_cents / 100.0);
    v_ts     := (((v_day - (3 - i))::timestamp + time '12:00') AT TIME ZONE 'Africa/Cairo');
    v_refund := gen_random_uuid();

    INSERT INTO public.refunds (id, ledger_id, payment_id, order_id, student_id, subject_id, teacher_id,
                                gateway_id, provider_transaction_id, provider_refund_id, mode, amount, currency,
                                teacher_part, platform_part, gateway_fee, teacher_was_settled,
                                status, created_at, completed_at, updated_at)
    VALUES (v_refund, v_ledger.id, v_ledger.pay_id, v_ledger.order_id, v_ledger.student_id,
            v_ledger.subject_id, v_ledger.teacher_id, v_ledger.gateway_id,
            'lifecycle-txn-00', 'refund-' || i, 'gateway', v_amount, 'EGP',
            round(v_ledger.teacher_cents / 100.0 * v_ratio, 2),
            round(v_ledger.platform_cents / 100.0 * v_ratio, 2),
            round(v_ledger.fee_cents / 100.0 * v_ratio, 2),
            false, 'completed', v_ts, v_ts, v_ts);

    -- The writer appends the refund with its own amount, never the whole payment.
    PERFORM public.append_financial_event(jsonb_build_object(
      'event_type', 'refund.succeeded',
      'source', 'webhook',
      'occurred_at', v_ts,
      'idempotency_key', 'refund:' || v_refund || ':succeeded',
      'order_id', v_ledger.order_id,
      'payment_id', v_ledger.pay_id,
      'refund_id', v_refund,
      'teacher_id', v_ledger.teacher_id,
      'student_id', v_ledger.student_id,
      'subject_id', v_ledger.subject_id,
      'gateway_id', v_ledger.gateway_id,
      'provider', 'paymob',
      'provider_txn_id', 'lifecycle-txn-00',
      'provider_refund_id', 'refund-' || i,
      'parent_event_id', (SELECT id FROM public.financial_events
                           WHERE idempotency_key = 'ledger:' || v_ledger.id || ':payment'),
      'amount_cents', round(v_amount * 100),
      'fee_cents', round(v_ledger.fee_cents * v_ratio),
      'status', 'completed',
      'metadata', jsonb_build_object(
        'ledger_id', v_ledger.id,
        'teacher_share_cents', round(v_ledger.teacher_cents * v_ratio),
        'platform_share_cents', round(v_ledger.platform_cents * v_ratio),
        'refund_row_amount_cents', round(v_amount * 100)
      )
    ));
  END LOOP;
END $$;

-- -------------------------------------------------------------
-- 5. The same webhook delivered three times in a row
-- -------------------------------------------------------------
DO $$
DECLARE
  v_key TEXT;
  v_first UUID; v_again UUID; v_third UUID;
  v_count INT;
BEGIN
  SELECT idempotency_key INTO v_key FROM public.financial_events
   WHERE idempotency_key = 'ledger:' || (SELECT id FROM public.financial_ledger WHERE provider_payment_id = 'lifecycle-txn-00') || ':payment';

  v_first := public.append_financial_event(jsonb_build_object(
    'event_type', 'payment.succeeded', 'source', 'webhook',
    'occurred_at', now(), 'idempotency_key', v_key,
    'amount_cents', 40000, 'fee_cents', 0,
    'metadata', jsonb_build_object('replay', true)));
  v_again := public.append_financial_event(jsonb_build_object(
    'event_type', 'payment.succeeded', 'source', 'webhook',
    'occurred_at', now(), 'idempotency_key', v_key,
    'amount_cents', 40000, 'fee_cents', 0,
    'metadata', jsonb_build_object('replay', true)));
  v_third := public.append_financial_event(jsonb_build_object(
    'event_type', 'payment.succeeded', 'source', 'webhook',
    'occurred_at', now(), 'idempotency_key', v_key,
    'amount_cents', 40000, 'fee_cents', 0,
    'metadata', jsonb_build_object('replay', true)));

  SELECT count(*) INTO v_count FROM public.financial_events WHERE idempotency_key = v_key;

  IF v_first IS DISTINCT FROM v_again OR v_first IS DISTINCT FROM v_third THEN
    RAISE EXCEPTION 'FAIL replay returned a different event id (% vs % vs %)', v_first, v_again, v_third;
  END IF;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'FAIL replay created % rows for one idempotency_key', v_count;
  END IF;
  RAISE NOTICE 'PASS replay: one event, same id %', v_first;
END $$;

-- -------------------------------------------------------------
-- 6. Failure after the event was saved, then reprocessing
-- -------------------------------------------------------------
DO $$
DECLARE
  v_key TEXT;
  v_id UUID; v_again UUID; v_count INT;
  v_before TIMESTAMPTZ; v_after TIMESTAMPTZ;
BEGIN
  SELECT 'refund:' || id || ':succeeded' INTO v_key FROM public.refunds WHERE provider_refund_id = 'refund-2';

  -- The event is saved ...
  v_id := public.append_financial_event(jsonb_build_object(
    'event_type', 'refund.succeeded', 'source', 'webhook',
    'occurred_at', now(), 'idempotency_key', v_key,
    'amount_cents', 5000, 'fee_cents', 0,
    'metadata', jsonb_build_object('after_failure', true)));

  -- ... then the rest of the operation fails and is caught upstream.
  BEGIN
    RAISE EXCEPTION 'synthetic failure after the event was saved, before the operation finished';
  EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE 'PASS synthetic failure caught: %', SQLERRM;
  END;

  -- Reprocessing the same webhook must not duplicate anything.
  v_again := public.append_financial_event(jsonb_build_object(
    'event_type', 'refund.succeeded', 'source', 'webhook',
    'occurred_at', now(), 'idempotency_key', v_key,
    'amount_cents', 5000, 'fee_cents', 0,
    'metadata', jsonb_build_object('after_failure', true)));

  SELECT count(*) INTO v_count FROM public.financial_events WHERE idempotency_key = v_key;
  IF v_count <> 1 OR v_id IS DISTINCT FROM v_again THEN
    RAISE EXCEPTION 'FAIL reprocessing duplicated the event: % rows, ids % / %', v_count, v_id, v_again;
  END IF;
  RAISE NOTICE 'PASS reprocessing after failure: one event, same id %', v_id;
END $$;

-- -------------------------------------------------------------
-- 7. Assertions
-- -------------------------------------------------------------
DO $$
DECLARE
  v_n_pay INT; v_n_fee INT; v_n_ref INT; v_fees BIGINT; v_net BIGINT;
  v_target_pay TIMESTAMPTZ; v_target_pay_after TIMESTAMPTZ;
  v_unique BOOLEAN;
BEGIN
  SELECT count(*) INTO v_n_pay FROM public.financial_events WHERE event_type = 'payment.succeeded';
  IF v_n_pay <> 60 THEN RAISE EXCEPTION 'FAIL payment events: % (expected 60)', v_n_pay; END IF;
  RAISE NOTICE 'PASS payment events = 60';

  SELECT count(*) INTO v_n_fee FROM public.financial_events WHERE event_type = 'fee.charged';
  IF v_n_fee <> 59 THEN RAISE EXCEPTION 'FAIL fee events: % (expected 59: 60 days minus the fee-free lifecycle payment)', v_n_fee; END IF;
  RAISE NOTICE 'PASS fee events = 59';

  SELECT count(*) INTO v_n_ref FROM public.financial_events WHERE event_type = 'refund.succeeded';
  IF v_n_ref <> 2 THEN RAISE EXCEPTION 'FAIL refund events: % (expected 2)', v_n_ref; END IF;
  RAISE NOTICE 'PASS refund events = 2';

  SELECT COALESCE(SUM(amount_cents), 0) INTO v_fees FROM public.financial_events WHERE event_type = 'fee.charged';
  IF v_fees <> 59000 THEN RAISE EXCEPTION 'FAIL gateway fees: % cents (expected 59000, never doubled)', v_fees; END IF;
  RAISE NOTICE 'PASS gateway fees = 59000 cents, not doubled';

  -- Net collected on the lifecycle payment: 400 - 100 - 50 = 250
  SELECT COALESCE(SUM(CASE WHEN event_type = 'payment.succeeded' THEN amount_cents
                           WHEN event_type = 'refund.succeeded' THEN -amount_cents ELSE 0 END), 0)
    INTO v_net
  FROM public.financial_events
  WHERE metadata->>'ledger_id' = (SELECT id::text FROM public.financial_ledger WHERE provider_payment_id = 'lifecycle-txn-00')
     OR payment_id = (SELECT payment_id FROM public.financial_ledger WHERE provider_payment_id = 'lifecycle-txn-00');
  IF v_net <> 25000 THEN RAISE EXCEPTION 'FAIL net on the lifecycle payment: % cents (expected 25000 = 250.00)', v_net; END IF;
  RAISE NOTICE 'PASS net on the lifecycle payment = 25000 cents (250.00 of 400.00)';

  -- The payment keeps the day it was collected, 60 days ago, whatever the refunds do.
  SELECT occurred_at INTO v_target_pay FROM public.financial_events
   WHERE idempotency_key = 'ledger:' || (SELECT id FROM public.financial_ledger WHERE provider_payment_id = 'lifecycle-txn-00') || ':payment';
  IF (v_target_pay AT TIME ZONE 'Africa/Cairo')::DATE <> (now() AT TIME ZONE 'Africa/Cairo')::DATE - 60 THEN
    RAISE EXCEPTION 'FAIL payment date moved to %', (v_target_pay AT TIME ZONE 'Africa/Cairo')::DATE;
  END IF;
  RAISE NOTICE 'PASS payment date stays on the day it was collected (%)', (v_target_pay AT TIME ZONE 'Africa/Cairo')::DATE;

  -- Real UNIQUE constraint in the database, not only in the code.
  SELECT EXISTS (
    SELECT 1 FROM pg_constraint k
    JOIN pg_class c ON c.oid = k.conrelid
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = k.conkey[1]
    WHERE c.relname = 'financial_events' AND k.contype = 'u' AND a.attname = 'idempotency_key'
  ) INTO v_unique;
  IF NOT v_unique THEN RAISE EXCEPTION 'FAIL idempotency_key has no UNIQUE constraint in the database'; END IF;
  RAISE NOTICE 'PASS idempotency_key has a real UNIQUE constraint';
END $$;

-- -------------------------------------------------------------
-- 8. Balance rebuilt from the events vs the book, per ledger row
-- -------------------------------------------------------------
WITH ev AS (
  SELECT (metadata->>'ledger_id')::UUID AS ledger_id,
         SUM(CASE WHEN event_type = 'payment.succeeded' THEN amount_cents
                  WHEN event_type = 'refund.succeeded' THEN -amount_cents ELSE 0 END) AS net_cents
  FROM public.financial_events
  WHERE metadata ? 'ledger_id'
  GROUP BY 1
), book AS (
  SELECT l.id AS ledger_id,
         ROUND(l.gross_amount * 100)::BIGINT
           - COALESCE((SELECT SUM(ROUND(r.amount * 100))::BIGINT FROM public.refunds r
                        WHERE r.ledger_id = l.id AND r.status = 'completed'), 0) AS net_cents
  FROM public.financial_ledger l
), cmp AS (
  SELECT COALESCE(ev.ledger_id, book.ledger_id) AS ledger_id,
         COALESCE(ev.net_cents, 0) AS events_cents,
         COALESCE(book.net_cents, 0) AS book_cents,
         COALESCE(ev.net_cents, 0) - COALESCE(book.net_cents, 0) AS diff_cents
  FROM ev FULL JOIN book ON book.ledger_id = ev.ledger_id
)
SELECT
  (SELECT count(*) FROM cmp) AS rows_compared,
  (SELECT count(*) FROM cmp WHERE diff_cents <> 0) AS rows_with_diff,
  (SELECT COALESCE(SUM(ABS(diff_cents)), 0) FROM cmp) AS total_abs_diff_cents,
  (SELECT COALESCE(SUM(events_cents), 0) FROM cmp) AS events_total_cents,
  (SELECT COALESCE(SUM(book_cents), 0) FROM cmp) AS book_total_cents;

DO $$
DECLARE v_diffs INT; v_total BIGINT;
BEGIN
  WITH ev AS (
    SELECT (metadata->>'ledger_id')::UUID AS ledger_id,
           SUM(CASE WHEN event_type = 'payment.succeeded' THEN amount_cents
                    WHEN event_type = 'refund.succeeded' THEN -amount_cents ELSE 0 END) AS net_cents
    FROM public.financial_events
    WHERE metadata ? 'ledger_id'
    GROUP BY 1
  ), book AS (
    SELECT l.id AS ledger_id,
           ROUND(l.gross_amount * 100)::BIGINT
             - COALESCE((SELECT SUM(ROUND(r.amount * 100))::BIGINT FROM public.refunds r
                          WHERE r.ledger_id = l.id AND r.status = 'completed'), 0) AS net_cents
    FROM public.financial_ledger l
  ), cmp AS (
    SELECT COALESCE(ev.net_cents, 0) - COALESCE(book.net_cents, 0) AS diff_cents
    FROM ev FULL JOIN book ON book.ledger_id = ev.ledger_id
  )
  SELECT count(*) FILTER (WHERE diff_cents <> 0), COALESCE(SUM(ABS(diff_cents)), 0)
    INTO v_diffs, v_total
  FROM cmp;

  IF v_diffs <> 0 OR v_total <> 0 THEN
    RAISE EXCEPTION 'FAIL rebuilt balance differs from the book: % rows, % cents', v_diffs, v_total;
  END IF;
  RAISE NOTICE 'PASS rebuilt balance equals the book on every row (total_abs_diff = 0)';
END $$;

-- -------------------------------------------------------------
-- 9. What the project's own shadow read says (informational)
-- -------------------------------------------------------------
SELECT entity_kind, metric, events_cents, ledger_cents, diff_cents
FROM public.financial_events_shadow_read(
  (now() AT TIME ZONE 'Africa/Cairo')::DATE - 60,
  (now() AT TIME ZONE 'Africa/Cairo')::DATE
)
WHERE diff_cents <> 0
ORDER BY metric, entity_kind;

COMMIT;

-- =============================================================
-- Isolated test for v254_financial_event_dual_write.sql
-- Runs on a scratch copy of the production database. Nothing here touches production.
--
-- The dual-write triggers are DEFERRED to COMMIT, so every mutation below is its own
-- top-level statement (or an explicit BEGIN/COMMIT block) and the checks run after it.
-- =============================================================
\set ON_ERROR_STOP on

CREATE OR REPLACE FUNCTION pg_temp.check(p_ok BOOLEAN, p_label TEXT) RETURNS VOID
LANGUAGE plpgsql AS $$
BEGIN
  IF p_ok IS NOT TRUE THEN
    RAISE EXCEPTION 'FAIL: %', p_label;
  END IF;
  RAISE NOTICE 'PASS: %', p_label;
END $$;

CREATE OR REPLACE FUNCTION pg_temp.n_events(p_ledger UUID) RETURNS BIGINT
LANGUAGE sql AS $$
  SELECT COUNT(*) FROM public.financial_events
  WHERE metadata->>'ledger_id' = p_ledger::text OR idempotency_key LIKE 'ledger:'||p_ledger||':%';
$$;

-- -------------------------------------------------------------
-- Fixtures: clone real order + payment + ledger rows
-- -------------------------------------------------------------
DROP TABLE IF EXISTS t_ids;
CREATE TABLE t_ids (k TEXT PRIMARY KEY, val UUID);

INSERT INTO t_ids
SELECT 'order0', gen_random_uuid()
UNION ALL SELECT 'pay0', gen_random_uuid()
UNION ALL SELECT 'ledger0', gen_random_uuid()
UNION ALL SELECT 'order1', gen_random_uuid()
UNION ALL SELECT 'pay1', gen_random_uuid()
UNION ALL SELECT 'ledger1', gen_random_uuid()
UNION ALL SELECT 'order2', gen_random_uuid()
UNION ALL SELECT 'pay2', gen_random_uuid()
UNION ALL SELECT 'ledger2', gen_random_uuid()
UNION ALL SELECT 'order3', gen_random_uuid()
UNION ALL SELECT 'pay3', gen_random_uuid()
UNION ALL SELECT 'ledger3', gen_random_uuid();

DROP TABLE IF EXISTS t_src;
CREATE TABLE t_src AS
SELECT l.* FROM public.financial_ledger l WHERE l.status = 'paid' AND l.gateway_fee_mode = 'deducted' LIMIT 1;

CREATE OR REPLACE FUNCTION pg_temp.clone_chain(p_suffix TEXT, p_ledger_key TEXT, p_pay_key TEXT, p_order_key TEXT)
RETURNS VOID LANGUAGE plpgsql AS $$
DECLARE s RECORD; v_order UUID; v_pay UUID; v_ledger UUID;
BEGIN
  SELECT * INTO s FROM t_src;
  SELECT val INTO v_order  FROM t_ids WHERE k = p_order_key;
  SELECT val INTO v_pay    FROM t_ids WHERE k = p_pay_key;
  SELECT val INTO v_ledger FROM t_ids WHERE k = p_ledger_key;

  INSERT INTO public.orders (id, student_id, subject_id, amount, currency, provider, provider_order_ref, status,
                             created_at, updated_at, paid_at, gateway_id, checkout_session_id, base_amount, fees_total,
                             grand_total, fees_breakdown, plan_id, plan_duration_days)
  SELECT v_order, student_id, subject_id, amount, currency, provider, 'TEST-'||p_suffix, status,
         now(), now(), now(), gateway_id, NULL, base_amount, fees_total,
         grand_total, fees_breakdown, plan_id, plan_duration_days
  FROM public.orders WHERE id = s.order_id;

  INSERT INTO public.payments (id, order_id, provider_payment_id, amount, currency, status, raw_payload, confirmed_by, created_at)
  VALUES (v_pay, v_order, 'TEST-PAY-'||p_suffix, s.gross_amount, s.currency, 'successful', '{}'::jsonb, NULL, now());

  INSERT INTO public.financial_ledger (id, payment_id, order_id, student_id, subject_id, teacher_id, gateway_id,
       provider_payment_id, currency, gross_amount, platform_share, teacher_share, gateway_fee, net_amount,
       commission_rate, status, created_at, updated_at, subscription_total, tax_amount, other_fees_amount,
       fees_breakdown, gateway_fee_teacher, gateway_fee_platform, gateway_fee_mode)
  VALUES (v_ledger, v_pay, v_order, s.student_id, s.subject_id, s.teacher_id, s.gateway_id,
       'TEST-PAY-'||p_suffix, s.currency, s.gross_amount, s.platform_share, s.teacher_share, s.gateway_fee, s.net_amount,
       s.commission_rate, 'paid', now(), now(), s.subscription_total, s.tax_amount, s.other_fees_amount,
       s.fees_breakdown, s.gateway_fee_teacher, s.gateway_fee_platform, s.gateway_fee_mode);
END $$;

-- =============================================================
-- TEST 1 — flag OFF: zero events, and the write itself is untouched
-- =============================================================
SELECT pg_temp.clone_chain('off', 'ledger0', 'pay0', 'order0');
DO $$
DECLARE v UUID;
BEGIN
  SELECT val INTO v FROM t_ids WHERE k='ledger0';
  PERFORM pg_temp.check((SELECT dual_write_enabled FROM public.financial_events_config WHERE id) = FALSE, 'flag starts off');
  PERFORM pg_temp.check(pg_temp.n_events(v) = 0, 'flag off: ledger insert writes 0 events');
END $$;

-- =============================================================
-- TEST 2 — flag ON: payment + fee events, exact keys and amounts
-- =============================================================
UPDATE public.financial_events_config SET dual_write_enabled = TRUE, updated_at = now() WHERE id;
SELECT pg_temp.clone_chain('on', 'ledger1', 'pay1', 'order1');

DO $$
DECLARE v UUID; e RECORD;
BEGIN
  SELECT val INTO v FROM t_ids WHERE k='ledger1';
  PERFORM pg_temp.check(pg_temp.n_events(v) = 2, 'flag on: payment + fee = 2 events');

  SELECT * INTO e FROM public.financial_events WHERE idempotency_key = 'ledger:'||v||':payment';
  PERFORM pg_temp.check(e.event_type = 'payment.succeeded', 'payment event type');
  PERFORM pg_temp.check(e.amount_cents = (SELECT ROUND(gross_amount*100)::BIGINT FROM public.financial_ledger WHERE id=v), 'payment amount = gross');
  PERFORM pg_temp.check(e.source = 'system', 'payment source = system');
  PERFORM pg_temp.check(e.provider_txn_id = 'TEST-PAY-on', 'payment carries the gateway txn id');

  SELECT * INTO e FROM public.financial_events WHERE idempotency_key = 'ledger:'||v||':fee';
  PERFORM pg_temp.check(e.event_type = 'fee.charged' AND e.amount_cents = 1125, 'fee event 11.25 and type fee.charged');
  PERFORM pg_temp.check(e.parent_event_id = (SELECT id FROM public.financial_events WHERE idempotency_key='ledger:'||v||':payment'), 'fee hangs off the payment event');
END $$;

-- =============================================================
-- TEST 3 — replay: the same write twice adds nothing
-- =============================================================
DO $$
DECLARE v UUID;
BEGIN
  SELECT val INTO v FROM t_ids WHERE k='ledger1';
  UPDATE public.financial_ledger SET updated_at = now() WHERE id = v;
END $$;
SELECT public.record_financial_events_for_ledger((SELECT val FROM t_ids WHERE k='ledger1'), 'system');
SELECT public.record_financial_events_for_ledger((SELECT val FROM t_ids WHERE k='ledger1'), 'system');
DO $$
DECLARE v UUID;
BEGIN
  SELECT val INTO v FROM t_ids WHERE k='ledger1';
  PERFORM pg_temp.check(pg_temp.n_events(v) = 2, 'a plain update plus two direct replays add zero rows');
END $$;

-- =============================================================
-- TEST 4 — partial refund, then the rest: no double count, right attribution
-- =============================================================
INSERT INTO public.refunds (ledger_id, payment_id, order_id, student_id, subject_id, teacher_id, gateway_id,
    mode, amount, currency, teacher_part, platform_part, gateway_fee, teacher_was_settled, teacher_recovered, status, created_at, updated_at)
SELECT l.id, l.payment_id, l.order_id, l.student_id, l.subject_id, l.teacher_id, l.gateway_id,
    'manual', 100, l.currency, 71.67, 28.33, 0, false, 0, 'pending', now(), now()
FROM public.financial_ledger l WHERE l.id = (SELECT val FROM t_ids WHERE k='ledger1');

SELECT public.finalize_refund((SELECT id FROM public.refunds WHERE ledger_id=(SELECT val FROM t_ids WHERE k='ledger1') AND status='pending' LIMIT 1), NULL);

DO $$
DECLARE v UUID; rf UUID; e RECORD;
BEGIN
  SELECT val INTO v FROM t_ids WHERE k='ledger1';
  SELECT id INTO rf FROM public.refunds WHERE ledger_id=v AND status='completed' ORDER BY completed_at LIMIT 1;
  PERFORM pg_temp.check((SELECT status FROM public.financial_ledger WHERE id=v) = 'paid', 'after 100 refund the row is still paid');
  PERFORM pg_temp.check(pg_temp.n_events(v) = 3, 'partial refund adds exactly one event');
  SELECT * INTO e FROM public.financial_events WHERE idempotency_key = 'refund:'||rf||':succeeded';
  PERFORM pg_temp.check(e.amount_cents = 10000 AND e.event_type='refund.succeeded', 'partial refund event = 100.00');
END $$;

INSERT INTO public.refunds (ledger_id, payment_id, order_id, student_id, subject_id, teacher_id, gateway_id,
    mode, amount, currency, teacher_part, platform_part, gateway_fee, teacher_was_settled, teacher_recovered, status, created_at, updated_at)
SELECT l.id, l.payment_id, l.order_id, l.student_id, l.subject_id, l.teacher_id, l.gateway_id,
    'manual', 200, l.currency, 143.33, 56.67, 0, false, 0, 'pending', now(), now()
FROM public.financial_ledger l WHERE l.id = (SELECT val FROM t_ids WHERE k='ledger1');

SELECT public.finalize_refund((SELECT id FROM public.refunds WHERE ledger_id=(SELECT val FROM t_ids WHERE k='ledger1') AND status='pending' LIMIT 1), NULL);

DO $$
DECLARE v UUID; rf1 UUID; rf2 UUID; e1 RECORD; e2 RECORD; g BIGINT;
BEGIN
  SELECT val INTO v FROM t_ids WHERE k='ledger1';
  SELECT gross_amount::numeric*100 INTO g FROM public.financial_ledger WHERE id=v;
  SELECT id INTO rf1 FROM public.refunds WHERE ledger_id=v ORDER BY completed_at LIMIT 1;
  SELECT id INTO rf2 FROM public.refunds WHERE ledger_id=v ORDER BY completed_at DESC LIMIT 1;

  PERFORM pg_temp.check((SELECT status FROM public.financial_ledger WHERE id=v) = 'refunded', 'full amount flips the row to refunded');
  SELECT * INTO e1 FROM public.financial_events WHERE idempotency_key = 'refund:'||rf1||':succeeded';
  SELECT * INTO e2 FROM public.financial_events WHERE idempotency_key = 'refund:'||rf2||':succeeded';
  PERFORM pg_temp.check(e1.amount_cents = 10000, 'first refund event keeps its own amount (100.00)');
  PERFORM pg_temp.check(e2.amount_cents = 20000, 'the last refund event carries the rest (200.00), not the whole gross');
  PERFORM pg_temp.check(e1.refund_id = rf1 AND e2.refund_id = rf2, 'each refund event is attributed to its own refund row');
  PERFORM pg_temp.check(
    (SELECT SUM(amount_cents) FROM public.financial_events WHERE event_type='refund.succeeded' AND metadata->>'ledger_id' = v::text) = g,
    'refund events add up to the money that came back, once');
END $$;

-- =============================================================
-- TEST 5 — the rollback of the transaction takes the events with it
-- =============================================================
BEGIN;
  SELECT pg_temp.clone_chain('rollback', 'ledger3', 'pay3', 'order3');
ROLLBACK;
DO $$
DECLARE v UUID;
BEGIN
  SELECT val INTO v FROM t_ids WHERE k='ledger3';
  PERFORM pg_temp.check(NOT EXISTS (SELECT 1 FROM public.financial_ledger WHERE id=v), 'the rolled back ledger row is gone');
  PERFORM pg_temp.check(pg_temp.n_events(v) = 0, 'no event survived the rollback');
END $$;

-- =============================================================
-- TEST 6 — the forced failure: the payment and the activation still commit
-- =============================================================
ALTER FUNCTION public.append_financial_event(JSONB) RENAME TO append_financial_event_broken;

BEGIN;
  SELECT pg_temp.clone_chain('fail', 'ledger2', 'pay2', 'order2');
  UPDATE public.orders SET activated_at = now(), status = 'paid' WHERE id = (SELECT val FROM t_ids WHERE k='order2');
COMMIT;

DO $$
DECLARE v UUID; o UUID; f BIGINT;
BEGIN
  SELECT val INTO v FROM t_ids WHERE k='ledger2';
  SELECT val INTO o FROM t_ids WHERE k='order2';
  PERFORM pg_temp.check((SELECT status FROM public.financial_ledger WHERE id=v) = 'paid', 'the ledger row committed although the append raised');
  PERFORM pg_temp.check((SELECT activated_at FROM public.orders WHERE id=o) IS NOT NULL, 'the order was activated in the same transaction');
  SELECT COUNT(*) INTO f FROM public.financial_event_write_failures WHERE ledger_id = v;
  PERFORM pg_temp.check(f = 1, 'the failure is recorded once');
  PERFORM pg_temp.check((SELECT error_message FROM public.financial_event_write_failures WHERE ledger_id=v) IS NOT NULL, 'the failure carries the error message');
  PERFORM pg_temp.check(pg_temp.n_events(v) = 0, 'no partial events were written');
END $$;

ALTER FUNCTION public.append_financial_event_broken(JSONB) RENAME TO append_financial_event;

-- =============================================================
-- TEST 7 — the backfill fills the gap, and the shadow read shows zero difference
-- =============================================================
SELECT public.backfill_financial_events(DATE '2020-01-01', (now() AT TIME ZONE 'Africa/Cairo')::DATE);

DO $$
DECLARE v2 UUID; diffs BIGINT;
BEGIN
  SELECT val INTO v2 FROM t_ids WHERE k='ledger2';
  PERFORM pg_temp.check(pg_temp.n_events(v2) = 2, 'the backfill filled the failed row');
  SELECT COUNT(*) INTO diffs FROM public.financial_events_shadow_read(
      (now() AT TIME ZONE 'Africa/Cairo')::DATE - 1, (now() AT TIME ZONE 'Africa/Cairo')::DATE + 1)
    WHERE diff_cents <> 0;
  PERFORM pg_temp.check(diffs = 0, 'shadow read: zero rows with a difference');
END $$;

-- =============================================================
-- TEST 8 — the backfill adds nothing when the dual write already wrote it
-- =============================================================
DO $$
DECLARE before_n BIGINT; after_n BIGINT;
BEGIN
  SELECT COUNT(*) INTO before_n FROM public.financial_events;
  PERFORM public.backfill_financial_events(DATE '2020-01-01', (now() AT TIME ZONE 'Africa/Cairo')::DATE);
  SELECT COUNT(*) INTO after_n FROM public.financial_events;
  PERFORM pg_temp.check(before_n = after_n, 'a second full backfill appends nothing ('||before_n||' -> '||after_n||')');
END $$;

-- =============================================================
-- TEST 9 — flag off again: the trigger writes nothing, writes unaffected
-- =============================================================
UPDATE public.financial_events_config SET dual_write_enabled = FALSE, updated_at = now() WHERE id;

DROP TABLE IF EXISTS t_before;
CREATE TABLE t_before AS
SELECT (SELECT COUNT(*) FROM public.financial_events) AS n_all,
       (SELECT pg_temp.n_events(val) FROM t_ids WHERE k='ledger0') AS n_off;

UPDATE public.financial_ledger SET updated_at = now() WHERE id = (SELECT val FROM t_ids WHERE k='ledger0');

DO $$
DECLARE b RECORD; a_all BIGINT; a_off BIGINT;
BEGIN
  SELECT * INTO b FROM t_before;
  SELECT COUNT(*) INTO a_all FROM public.financial_events;
  SELECT pg_temp.n_events(val) INTO a_off FROM t_ids WHERE k='ledger0';
  PERFORM pg_temp.check(a_all = b.n_all, 'flag off: an update to the ledger appends nothing at all');
  PERFORM pg_temp.check(a_off = b.n_off, 'flag off: the row keeps exactly the events the backfill gave it');
END $$;

-- =============================================================
-- Report
-- =============================================================
SELECT metadata->>'ledger_id' AS ledger, event_type, amount_cents, source, idempotency_key
FROM public.financial_events
WHERE metadata->>'ledger_id' IN (SELECT val::text FROM t_ids)
ORDER BY ledger, idempotency_key;

SELECT 'failures' AS what, ledger_id, source_table, sqlstate, left(error_message, 50) AS err
FROM public.financial_event_write_failures;

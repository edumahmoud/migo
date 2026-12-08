-- =============================================================
-- v250_financial_events_partial_refunds.sql
-- AttenDo — a partial refund has to count, in the events log and in the book.
--
-- Before this: a partial refund left its ledger row `paid` (the money came back, the
-- row is not reversed), and both sides ignored it — the events log because the backfill
-- only looked at rows whose status flipped to `refunded`, the book because
-- lib/finance/statement.ts counted a refund only when the whole row was reversed.
-- A 400 payment with 100 + 50 returned read as 400 collected and 0 refunded.
--
-- What this changes (no table change, no write path change, dual write still off):
--   1. financial_ledger_classified gains each row's completed refunds:
--      refunded_cents, refunded_teacher_cents, refunded_platform_cents, refunded_fee_cents.
--   2. backfill_financial_events appends one refund.succeeded event per completed
--      partial refund, carrying the split it was executed with.
--   3. financial_events_shadow_read subtracts that refunded part on the book side too.
--
-- A fully reversed row keeps exactly the treatment it had.
--
-- Rollback: supabase/migrations/v250_financial_events_partial_refunds_rollback.sql
-- =============================================================

-- -------------------------------------------------------------
-- 1. The classified view: what came back on each row
-- -------------------------------------------------------------
CREATE OR REPLACE VIEW public.financial_ledger_classified AS
WITH gw AS (
  SELECT DISTINCT provider FROM public.payment_gateways WHERE provider IS NOT NULL
), fee_sum AS (
  SELECT f.order_id,
         SUM(ROUND(f.calculated_amount * 100))::BIGINT AS fee_cents
  FROM public.order_fees f
  WHERE f.gateway_provider IS NOT NULL
     OR f.code IN (SELECT provider FROM gw)
  GROUP BY f.order_id
), refund_sum AS (
  SELECT r.ledger_id,
         SUM(ROUND(r.amount * 100))::BIGINT AS refunded_cents,
         SUM(ROUND(COALESCE(r.teacher_part, 0) * 100))::BIGINT AS refunded_teacher_cents,
         SUM(ROUND(COALESCE(r.platform_part, r.amount - COALESCE(r.teacher_part, 0)) * 100))::BIGINT AS refunded_platform_cents,
         SUM(ROUND(COALESCE(r.gateway_fee, 0) * 100))::BIGINT AS refunded_fee_cents
  FROM public.refunds r
  WHERE r.status = 'completed'
  GROUP BY r.ledger_id
), orders_base AS (
  SELECT o.id, ROUND(COALESCE(o.base_amount, 0) * 100)::BIGINT AS base_cents, (o.base_amount IS NULL) AS base_null
  FROM public.orders o
)
SELECT
  l.id,
  l.order_id,
  l.student_id,
  l.subject_id,
  l.teacher_id,
  l.gateway_id,
  l.status AS ledger_status,
  l.created_at,
  (l.created_at AT TIME ZONE 'Africa/Cairo')::DATE AS cairo_day,
  ROUND(l.gross_amount * 100)::BIGINT AS gross_cents,
  ROUND(l.teacher_share * 100)::BIGINT AS teacher_cents,
  ROUND(l.platform_share * 100)::BIGINT AS platform_share_raw_cents,
  CASE
    WHEN l.status IN ('refunded', 'reversed') THEN 'refund'
    WHEN l.status = 'pending' THEN 'pending'
    WHEN l.status = 'failed' THEN 'failed'
    ELSE 'paid'
  END AS kind,
  CASE
    WHEN l.gateway_fee_mode = 'deducted' THEN ROUND(l.gateway_fee * 100)::BIGINT
    ELSE COALESCE(fs.fee_cents, 0)
  END AS fee_cents,
  CASE
    WHEN l.gateway_fee_mode = 'deducted' THEN 'deducted'
    WHEN fs.fee_cents IS NOT NULL AND fs.fee_cents > 0 THEN 'on_top'
    ELSE 'none'
  END AS fee_mode,
  (fs.fee_cents IS NULL AND l.gateway_fee_mode IS DISTINCT FROM 'deducted') AS no_gateway_data,
  (ROUND(l.platform_share * 100)
    - CASE
        WHEN l.gateway_fee_mode = 'deducted' THEN 0
        WHEN fs.fee_cents IS NOT NULL AND fs.fee_cents > 0 THEN fs.fee_cents
        ELSE 0
      END)::BIGINT AS platform_cents,
  CASE
    WHEN ob.base_null THEN (ROUND(l.gross_amount * 100)
      - CASE
          WHEN l.gateway_fee_mode = 'deducted' THEN 0
          WHEN fs.fee_cents IS NOT NULL AND fs.fee_cents > 0 THEN fs.fee_cents
          ELSE 0
        END)::BIGINT
    ELSE COALESCE(ob.base_cents, ROUND(l.gross_amount * 100)::BIGINT)
  END AS base_cents,
  COALESCE(rs.refunded_cents, 0)::BIGINT AS refunded_cents,
  COALESCE(rs.refunded_teacher_cents, 0)::BIGINT AS refunded_teacher_cents,
  COALESCE(rs.refunded_platform_cents, 0)::BIGINT AS refunded_platform_cents,
  COALESCE(rs.refunded_fee_cents, 0)::BIGINT AS refunded_fee_cents
FROM public.financial_ledger l
LEFT JOIN fee_sum fs ON fs.order_id = l.order_id
LEFT JOIN orders_base ob ON ob.id = l.order_id
LEFT JOIN refund_sum rs ON rs.ledger_id = l.id;


COMMENT ON VIEW public.financial_ledger_classified IS
  'Read-only per-row classification of financial_ledger, mirroring classifyRow() in lib/finance/statement.ts. refunded_* columns are the completed refunds of the row (a partial refund leaves the row paid). Used by the shadow read only; no app route reads it.';

REVOKE ALL ON public.financial_ledger_classified FROM anon;
REVOKE ALL ON public.financial_ledger_classified FROM authenticated;
GRANT SELECT ON public.financial_ledger_classified TO service_role;

-- -------------------------------------------------------------
-- 2. Backfill: one event per completed partial refund
-- -------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.backfill_financial_events(p_from DATE DEFAULT NULL, p_to DATE DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_from DATE := COALESCE(p_from, DATE '2020-01-01');
  v_to   DATE := COALESCE(p_to, (now() AT TIME ZONE 'Africa/Cairo')::DATE);
  r      RECORD;
  v_pay_event UUID;
  v_n_pay INT := 0;
  v_n_fee INT := 0;
  v_n_ref INT := 0;
  v_n_pending INT := 0;
  v_n_payout INT := 0;
  v_n_debit INT := 0;
  v_n_expense INT := 0;
  v_refund RECORD;
  v_pr     RECORD;
BEGIN
  -- ── ledger rows: payments, fees, refunds ──
  FOR r IN
    SELECT c.*, l.updated_at,
           g.provider AS gateway_provider,
           p.provider_payment_id
    FROM public.financial_ledger_classified c
    JOIN public.financial_ledger l ON l.id = c.id
    LEFT JOIN public.payment_gateways g ON g.id = c.gateway_id
    LEFT JOIN public.payments p ON p.id = l.payment_id
    WHERE c.cairo_day BETWEEN v_from AND v_to
    ORDER BY c.created_at
  LOOP
    IF r.kind IN ('paid', 'refund') THEN
      v_pay_event := public.append_financial_event(jsonb_build_object(
        'event_type', 'payment.succeeded',
        'source', 'import',
        'occurred_at', r.created_at,
        'idempotency_key', 'ledger:' || r.id || ':payment',
        'order_id', r.order_id,
        'teacher_id', r.teacher_id,
        'student_id', r.student_id,
        'subject_id', r.subject_id,
        'gateway_id', r.gateway_id,
        'provider', r.gateway_provider,
        'provider_txn_id', r.provider_payment_id,
        'amount_cents', r.gross_cents,
        'fee_cents', r.fee_cents,
        'status', r.ledger_status,
        'note', 'backfill from financial_ledger',
        'metadata', jsonb_build_object(
          'ledger_id', r.id,
          'ledger_status', r.ledger_status,
          'teacher_share_cents', r.teacher_cents,
          'platform_share_cents', r.platform_cents,
          'platform_share_raw_cents', r.platform_share_raw_cents,
          'base_cents', r.base_cents,
          'fee_mode', r.fee_mode,
          'no_gateway_data', r.no_gateway_data
        )
      ));
      v_n_pay := v_n_pay + 1;

      IF r.fee_cents > 0 THEN
        PERFORM public.append_financial_event(jsonb_build_object(
          'event_type', 'fee.charged',
          'source', 'import',
          'occurred_at', r.created_at,
          'idempotency_key', 'ledger:' || r.id || ':fee',
          'order_id', r.order_id,
          'gateway_id', r.gateway_id,
          'provider', r.gateway_provider,
          'provider_txn_id', r.provider_payment_id,
          'parent_event_id', v_pay_event,
          'amount_cents', r.fee_cents,
          'fee_cents', 0,
          'status', 'charged',
          'note', 'backfill: gateway fee snapshot of the order',
          'metadata', jsonb_build_object('ledger_id', r.id, 'fee_mode', r.fee_mode)
        ));
        v_n_fee := v_n_fee + 1;
      END IF;

      IF r.kind = 'paid' AND r.refunded_cents > 0 THEN
        -- Partial refunds: the row stays `paid` and the money that came back lives in
        -- public.refunds. One event per completed refund, with the split it ran with.
        -- The gateway fee is not returned, so it is not a cost of this event.
        FOR v_pr IN
          SELECT rf.id, rf.amount, rf.teacher_part, rf.platform_part, rf.completed_at
          FROM public.refunds rf
          WHERE rf.ledger_id = r.id AND rf.status = 'completed'
          ORDER BY rf.completed_at
        LOOP
          PERFORM public.append_financial_event(jsonb_build_object(
            'event_type', 'refund.succeeded',
            'source', 'import',
            'occurred_at', COALESCE(v_pr.completed_at, r.updated_at, r.created_at),
            'idempotency_key', 'refund:' || v_pr.id || ':succeeded',
            'order_id', r.order_id,
            'refund_id', v_pr.id,
            'teacher_id', r.teacher_id,
            'student_id', r.student_id,
            'subject_id', r.subject_id,
            'gateway_id', r.gateway_id,
            'provider', r.gateway_provider,
            'provider_txn_id', r.provider_payment_id,
            'parent_event_id', v_pay_event,
            'amount_cents', ROUND(v_pr.amount * 100),
            'fee_cents', 0,
            'status', 'completed',
            'note', 'backfill: partial refund from public.refunds',
            'metadata', jsonb_build_object(
              'ledger_id', r.id,
              'teacher_share_cents', ROUND(COALESCE(v_pr.teacher_part, 0) * 100),
              'platform_share_cents', ROUND(COALESCE(v_pr.platform_part, v_pr.amount - COALESCE(v_pr.teacher_part, 0)) * 100),
              'refund_row_amount_cents', ROUND(v_pr.amount * 100),
              'fee_mode', r.fee_mode
            )
          ));
          v_n_ref := v_n_ref + 1;
        END LOOP;
      END IF;

      IF r.kind = 'refund' THEN
        -- The current model reverses a whole payment. A refund row's own amount is kept in
        -- metadata so a partial refund (not supported yet) would be visible, not silently lost.
        SELECT rf.id, rf.amount, rf.provider_refund_id, rf.completed_at
          INTO v_refund
        FROM public.refunds rf
        WHERE rf.ledger_id = r.id AND rf.status = 'completed'
        ORDER BY rf.completed_at DESC NULLS LAST
        LIMIT 1;

        PERFORM public.append_financial_event(jsonb_build_object(
          'event_type', 'refund.succeeded',
          'source', 'import',
          'occurred_at', COALESCE(v_refund.completed_at, r.updated_at, r.created_at),
          'idempotency_key', 'ledger:' || r.id || ':refund',
          'order_id', r.order_id,
          'refund_id', v_refund.id,
          'teacher_id', r.teacher_id,
          'student_id', r.student_id,
          'subject_id', r.subject_id,
          'gateway_id', r.gateway_id,
          'provider', r.gateway_provider,
          'provider_txn_id', r.provider_payment_id,
          'provider_refund_id', v_refund.provider_refund_id,
          'parent_event_id', v_pay_event,
          'amount_cents', r.gross_cents,
          'fee_cents', r.fee_cents,
          'status', 'completed',
          'note', 'backfill from financial_ledger status=' || r.ledger_status,
          'metadata', jsonb_build_object(
            'ledger_id', r.id,
            'teacher_share_cents', r.teacher_cents,
            'platform_share_cents', r.platform_cents,
            'platform_share_raw_cents', r.platform_share_raw_cents,
            'refund_row_amount_cents', CASE WHEN v_refund.id IS NULL THEN NULL ELSE ROUND(v_refund.amount * 100)::BIGINT END,
            'fee_mode', r.fee_mode
          )
        ));
        v_n_ref := v_n_ref + 1;
      END IF;
    ELSE
      PERFORM public.append_financial_event(jsonb_build_object(
        'event_type', CASE WHEN r.kind = 'pending' THEN 'payment.pending' ELSE 'payment.failed' END,
        'source', 'import',
        'occurred_at', r.created_at,
        'idempotency_key', 'ledger:' || r.id || ':payment',
        'order_id', r.order_id,
        'teacher_id', r.teacher_id,
        'student_id', r.student_id,
        'subject_id', r.subject_id,
        'gateway_id', r.gateway_id,
        'provider', r.gateway_provider,
        'provider_txn_id', r.provider_payment_id,
        'amount_cents', r.gross_cents,
        'status', r.ledger_status,
        'note', 'backfill from financial_ledger',
        'metadata', jsonb_build_object('ledger_id', r.id, 'ledger_status', r.ledger_status)
      ));
      v_n_pending := v_n_pending + 1;
    END IF;
  END LOOP;

  -- ── payouts that actually left the account ──
  FOR r IN
    SELECT tp.id, tp.teacher_id, tp.amount, tp.currency, tp.created_at, tp.executed_at,
           tp.provider_reference, tp.internal_reference
    FROM public.teacher_payouts tp
    WHERE tp.status = 'completed'
      AND (COALESCE(tp.executed_at, tp.created_at) AT TIME ZONE 'Africa/Cairo')::DATE BETWEEN v_from AND v_to
  LOOP
    PERFORM public.append_financial_event(jsonb_build_object(
      'event_type', 'payout.paid',
      'source', 'import',
      'occurred_at', COALESCE(r.executed_at, r.created_at),
      'idempotency_key', 'payout:' || r.id || ':paid',
      'payout_id', r.id,
      'teacher_id', r.teacher_id,
      'provider_txn_id', r.provider_reference,
      'amount_cents', ROUND(r.amount * 100)::BIGINT,
      'currency', r.currency,
      'status', 'completed',
      'note', 'backfill from teacher_payouts: ' || COALESCE(r.internal_reference, ''),
      'metadata', jsonb_build_object('payout_id', r.id, 'internal_reference', r.internal_reference)
    ));
    v_n_payout := v_n_payout + 1;
  END LOOP;

  -- ── teacher debits: opened and (what was) settled ──
  FOR r IN
    SELECT td.id, td.teacher_id, td.refund_id, td.currency, td.amount, td.applied_amount,
           td.status, td.reason, td.created_at, td.updated_at
    FROM public.teacher_debits td
    WHERE (td.created_at AT TIME ZONE 'Africa/Cairo')::DATE BETWEEN v_from AND v_to
  LOOP
    PERFORM public.append_financial_event(jsonb_build_object(
      'event_type', 'debit.opened',
      'source', 'import',
      'occurred_at', r.created_at,
      'idempotency_key', 'debit:' || r.id || ':opened',
      'refund_id', r.refund_id,
      'teacher_id', r.teacher_id,
      'amount_cents', ROUND(r.amount * 100)::BIGINT,
      'currency', r.currency,
      'status', r.status,
      'note', COALESCE(r.reason, 'backfill from teacher_debits'),
      'metadata', jsonb_build_object('debit_id', r.id, 'debit_status', r.status)
    ));
    v_n_debit := v_n_debit + 1;

    IF r.applied_amount > 0 THEN
      PERFORM public.append_financial_event(jsonb_build_object(
        'event_type', 'debit.settled',
        'source', 'import',
        'occurred_at', r.updated_at,
        'idempotency_key', 'debit:' || r.id || ':settled',
        'refund_id', r.refund_id,
        'teacher_id', r.teacher_id,
        'amount_cents', ROUND(r.applied_amount * 100)::BIGINT,
        'currency', r.currency,
        'status', 'applied',
        'note', 'backfill from teacher_debits.applied_amount',
        'metadata', jsonb_build_object('debit_id', r.id)
      ));
      v_n_debit := v_n_debit + 1;
    END IF;
  END LOOP;

  -- ── platform expenses: one event per occurrence in the period ──
  FOR r IN SELECT * FROM public.platform_expense_occurrences(v_from, v_to) LOOP
    PERFORM public.append_financial_event(jsonb_build_object(
      'event_type', 'expense.recorded',
      'source', 'import',
      'occurred_at', (r.occurred_on::TIMESTAMP + TIME '12:00') AT TIME ZONE 'Africa/Cairo',
      'idempotency_key', 'expense:' || r.expense_id || ':' || r.occurred_on,
      'amount_cents', r.amount_cents,
      'status', 'recorded',
      'note', r.title,
      'metadata', jsonb_build_object('expense_id', r.expense_id, 'category', r.category, 'occurrence_date', r.occurred_on)
    ));
    v_n_expense := v_n_expense + 1;
  END LOOP;

  RETURN jsonb_build_object(
    'from', v_from, 'to', v_to,
    'payments', v_n_pay, 'fees', v_n_fee, 'refunds', v_n_ref,
    'pending_or_failed', v_n_pending, 'payouts', v_n_payout,
    'debits', v_n_debit, 'expenses', v_n_expense,
    'total_events', (SELECT COUNT(*) FROM public.financial_events)
  );
END $$;

COMMENT ON FUNCTION public.backfill_financial_events(DATE, DATE) IS
  'Writes historical financial events from the current tables. Idempotent (keys derived from source rows). Never touches the source tables.';

REVOKE ALL ON FUNCTION public.backfill_financial_events(DATE, DATE) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.backfill_financial_events(DATE, DATE) FROM anon;
REVOKE ALL ON FUNCTION public.backfill_financial_events(DATE, DATE) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.backfill_financial_events(DATE, DATE) TO service_role;

-- -------------------------------------------------------------
-- 3. Shadow read
--    Side A = the events log. Side B = today's book, classified exactly like the
--    dashboard (financial_ledger_classified). Same period, same day basis:
--    a refund belongs to the day its payment was collected, which is how
--    lib/finance/statement.ts buckets a refunded row.
-- -------------------------------------------------------------;


COMMENT ON FUNCTION public.backfill_financial_events(DATE, DATE) IS
  'Backfill from the book. Idempotent by idempotency_key. Each completed partial refund becomes its own refund.succeeded event.';

-- -------------------------------------------------------------
-- 3. Shadow read: compare the refunded part of a row that is still paid
-- -------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.financial_events_shadow_read(p_from DATE, p_to DATE)
RETURNS TABLE (
  entity_kind TEXT,
  entity_id TEXT,
  metric TEXT,
  events_cents BIGINT,
  ledger_cents BIGINT,
  diff_cents BIGINT
)
LANGUAGE sql
STABLE
AS $$
WITH
-- ── side B: today's book ──
book AS (
  SELECT * FROM public.financial_ledger_classified WHERE cairo_day BETWEEN p_from AND p_to
),
-- ── side A: events, bucketed on the same day ──
ev AS (
  SELECT * FROM public.financial_events
),
ev_pay AS (
  SELECT * FROM ev
  WHERE event_type = 'payment.succeeded'
    AND (occurred_at AT TIME ZONE 'Africa/Cairo')::DATE BETWEEN p_from AND p_to
),
ev_ref AS (
  SELECT r.*,
         COALESCE((p.occurred_at AT TIME ZONE 'Africa/Cairo')::DATE,
                  (r.occurred_at AT TIME ZONE 'Africa/Cairo')::DATE) AS day
  FROM ev r
  LEFT JOIN ev p ON p.id = r.parent_event_id
  WHERE r.event_type = 'refund.succeeded'
),
ev_ref_p AS (SELECT * FROM ev_ref WHERE day BETWEEN p_from AND p_to),
ev_fee AS (
  SELECT f.* FROM ev f
  JOIN ev_pay p ON p.id = f.parent_event_id
  WHERE f.event_type = 'fee.charged'
),
ev_exp AS (
  SELECT * FROM ev
  WHERE event_type = 'expense.recorded'
    AND (occurred_at AT TIME ZONE 'Africa/Cairo')::DATE BETWEEN p_from AND p_to
),
ev_payout AS (
  SELECT * FROM ev
  WHERE event_type = 'payout.paid'
    AND (occurred_at AT TIME ZONE 'Africa/Cairo')::DATE BETWEEN p_from AND p_to
),
ev_debit_open AS (
  SELECT * FROM ev
  WHERE event_type = 'debit.opened'
    AND (occurred_at AT TIME ZONE 'Africa/Cairo')::DATE BETWEEN p_from AND p_to
),
ev_debit_settled AS (
  SELECT * FROM ev
  WHERE event_type = 'debit.settled'
    AND (occurred_at AT TIME ZONE 'Africa/Cairo')::DATE BETWEEN p_from AND p_to
),
book_exp AS (
  SELECT * FROM public.platform_expense_occurrences(p_from, p_to)
),
-- ── aggregates: totals ──
a_total AS (
  SELECT 'gross' AS metric, COALESCE(SUM(amount_cents), 0) AS c FROM ev_pay
  UNION ALL SELECT 'refunds', COALESCE(SUM(amount_cents), 0) FROM ev_ref_p
  UNION ALL SELECT 'fees', COALESCE(SUM(amount_cents), 0) FROM ev_fee
  UNION ALL SELECT 'refund_fees', COALESCE(SUM(fee_cents), 0) FROM ev_ref_p
  UNION ALL SELECT 'teachers',
    COALESCE((SELECT SUM((metadata->>'teacher_share_cents')::BIGINT) FROM ev_pay), 0)
    - COALESCE((SELECT SUM((metadata->>'teacher_share_cents')::BIGINT) FROM ev_ref_p), 0)
  UNION ALL SELECT 'platform_gross',
    COALESCE((SELECT SUM((metadata->>'platform_share_cents')::BIGINT) FROM ev_pay), 0)
    - COALESCE((SELECT SUM((metadata->>'platform_share_cents')::BIGINT) FROM ev_ref_p), 0)
  UNION ALL SELECT 'expenses', COALESCE(SUM(amount_cents), 0) FROM ev_exp
),
b_total AS (
  SELECT 'gross' AS metric, COALESCE(SUM(gross_cents), 0) AS c FROM book WHERE kind IN ('paid', 'refund')
  UNION ALL SELECT 'refunds', COALESCE(SUM(refunded_cents), 0) FROM book
  UNION ALL SELECT 'fees', COALESCE(SUM(fee_cents), 0) FROM book WHERE kind IN ('paid', 'refund')
  UNION ALL SELECT 'refund_fees', COALESCE(SUM(fee_cents), 0) FROM book WHERE kind = 'refund'
  UNION ALL SELECT 'teachers',
    COALESCE(SUM(teacher_cents) FILTER (WHERE kind = 'paid'), 0)
    - COALESCE(SUM(refunded_teacher_cents) FILTER (WHERE kind = 'paid'), 0) FROM book
  UNION ALL SELECT 'platform_gross',
    COALESCE(SUM(platform_cents) FILTER (WHERE kind = 'paid'), 0)
    - COALESCE(SUM(refunded_platform_cents) FILTER (WHERE kind = 'paid'), 0) FROM book
  UNION ALL SELECT 'expenses', COALESCE(SUM(amount_cents), 0) FROM book_exp
),
a_total_all AS (
  SELECT metric, c FROM a_total
  UNION ALL SELECT 'net_profit',
    (SELECT c FROM a_total WHERE metric = 'platform_gross')
    - (SELECT c FROM a_total WHERE metric = 'refund_fees')
    - (SELECT c FROM a_total WHERE metric = 'expenses')
),
b_total_all AS (
  SELECT metric, c FROM b_total
  UNION ALL SELECT 'net_profit',
    (SELECT c FROM b_total WHERE metric = 'platform_gross')
    - (SELECT c FROM b_total WHERE metric = 'refund_fees')
    - (SELECT c FROM b_total WHERE metric = 'expenses')
),
-- ── aggregates: per teacher ──
a_teacher AS (
  SELECT teacher_id::TEXT AS k, metric, c FROM (
    SELECT teacher_id, 'teacher_share_net' AS metric, COALESCE(SUM(c), 0) AS c
    FROM (
      SELECT teacher_id, (metadata->>'teacher_share_cents')::BIGINT AS c FROM ev_pay
      UNION ALL
      SELECT teacher_id, -(metadata->>'teacher_share_cents')::BIGINT FROM ev_ref_p
    ) shares
    GROUP BY teacher_id
    UNION ALL
    SELECT teacher_id, 'teacher_share_refunded', COALESCE(SUM((metadata->>'teacher_share_cents')::BIGINT), 0)
    FROM ev_ref_p GROUP BY teacher_id
    UNION ALL
    SELECT teacher_id, 'payouts_paid', COALESCE(SUM(amount_cents), 0)
    FROM ev_payout GROUP BY teacher_id
    UNION ALL
    SELECT teacher_id, 'debits_opened', COALESCE(SUM(amount_cents), 0)
    FROM ev_debit_open GROUP BY teacher_id
    UNION ALL
    SELECT teacher_id, 'debits_settled', COALESCE(SUM(amount_cents), 0)
    FROM ev_debit_settled GROUP BY teacher_id
  ) x WHERE teacher_id IS NOT NULL
),
b_teacher AS (
  SELECT teacher_id::TEXT AS k, metric, c FROM (
    SELECT teacher_id, 'teacher_share_net' AS metric,
           COALESCE(SUM(teacher_cents), 0) - COALESCE(SUM(refunded_teacher_cents), 0) AS c
    FROM book WHERE kind = 'paid' GROUP BY teacher_id
    UNION ALL
    SELECT teacher_id, 'teacher_share_refunded', COALESCE(SUM(refunded_teacher_cents), 0)
    FROM book GROUP BY teacher_id
    UNION ALL
    SELECT teacher_id, 'payouts_paid', COALESCE(SUM(ROUND(amount * 100)), 0)
    FROM public.teacher_payouts
    WHERE status = 'completed'
      AND (COALESCE(executed_at, created_at) AT TIME ZONE 'Africa/Cairo')::DATE BETWEEN p_from AND p_to
    GROUP BY teacher_id
    UNION ALL
    SELECT teacher_id, 'debits_opened', COALESCE(SUM(ROUND(amount * 100)), 0)
    FROM public.teacher_debits
    WHERE (created_at AT TIME ZONE 'Africa/Cairo')::DATE BETWEEN p_from AND p_to
    GROUP BY teacher_id
    UNION ALL
    SELECT teacher_id, 'debits_settled', COALESCE(SUM(ROUND(applied_amount * 100)), 0)
    FROM public.teacher_debits
    WHERE (created_at AT TIME ZONE 'Africa/Cairo')::DATE BETWEEN p_from AND p_to
      AND applied_amount > 0
    GROUP BY teacher_id
  ) x WHERE teacher_id IS NOT NULL
),
-- ── aggregates: per student ──
a_student AS (
  SELECT student_id::TEXT AS k, metric, c FROM (
    SELECT student_id, 'gross' AS metric, COALESCE(SUM(amount_cents), 0) AS c
    FROM ev_pay GROUP BY student_id
    UNION ALL
    SELECT student_id, 'refunds', COALESCE(SUM(amount_cents), 0)
    FROM ev_ref_p GROUP BY student_id
  ) x WHERE student_id IS NOT NULL
),
b_student AS (
  SELECT student_id::TEXT AS k, metric, c FROM (
    SELECT student_id, 'gross' AS metric, COALESCE(SUM(gross_cents), 0) AS c
    FROM book WHERE kind IN ('paid', 'refund') GROUP BY student_id
    UNION ALL
    SELECT student_id, 'refunds', COALESCE(SUM(refunded_cents), 0)
    FROM book GROUP BY student_id
  ) x WHERE student_id IS NOT NULL
),
-- ── aggregates: per order ──
a_order AS (
  SELECT order_id::TEXT AS k, metric, c FROM (
    SELECT order_id, 'gross' AS metric, COALESCE(SUM(amount_cents), 0) AS c
    FROM ev_pay GROUP BY order_id
    UNION ALL
    SELECT order_id, 'fees', COALESCE(SUM(amount_cents), 0)
    FROM ev_fee GROUP BY order_id
    UNION ALL
    SELECT order_id, 'teacher_share', COALESCE(SUM(c), 0)
    FROM (
      SELECT order_id, (metadata->>'teacher_share_cents')::BIGINT AS c FROM ev_pay
      UNION ALL
      SELECT order_id, -(metadata->>'teacher_share_cents')::BIGINT FROM ev_ref_p
    ) ts GROUP BY order_id
    UNION ALL
    SELECT order_id, 'platform_share', COALESCE(SUM(c), 0)
    FROM (
      SELECT order_id, (metadata->>'platform_share_cents')::BIGINT AS c FROM ev_pay
      UNION ALL
      SELECT order_id, -(metadata->>'platform_share_cents')::BIGINT FROM ev_ref_p
    ) ps GROUP BY order_id
  ) x WHERE order_id IS NOT NULL
),
b_order AS (
  SELECT order_id::TEXT AS k, metric, c FROM (
    SELECT order_id, 'gross' AS metric, COALESCE(SUM(gross_cents), 0) AS c
    FROM book WHERE kind IN ('paid', 'refund') GROUP BY order_id
    UNION ALL
    SELECT order_id, 'fees', COALESCE(SUM(fee_cents), 0)
    FROM book WHERE kind IN ('paid', 'refund') GROUP BY order_id
    UNION ALL
    SELECT order_id, 'teacher_share',
           COALESCE(SUM(teacher_cents), 0) - COALESCE(SUM(refunded_teacher_cents), 0)
    FROM book WHERE kind = 'paid' GROUP BY order_id
    UNION ALL
    SELECT order_id, 'platform_share',
           COALESCE(SUM(platform_cents), 0) - COALESCE(SUM(refunded_platform_cents), 0)
    FROM book WHERE kind = 'paid' GROUP BY order_id
  ) x WHERE order_id IS NOT NULL
),
-- ── aggregates: per payment (ledger row) ──
a_payment AS (
  SELECT k, metric, c FROM (
    SELECT metadata->>'ledger_id' AS k, 'amount' AS metric, amount_cents AS c FROM ev_pay
    UNION ALL
    SELECT metadata->>'ledger_id', 'fee', fee_cents FROM ev_pay
  ) x WHERE k IS NOT NULL
),
b_payment AS (
  SELECT id::TEXT AS k, metric, c FROM (
    SELECT id, 'amount' AS metric, gross_cents AS c FROM book WHERE kind IN ('paid', 'refund')
    UNION ALL
    SELECT id, 'fee', fee_cents FROM book WHERE kind IN ('paid', 'refund')
  ) x
),
-- ── aggregates: per refund ──
a_refund AS (
  SELECT refund_id::TEXT AS k, 'amount' AS metric,
         COALESCE(SUM((metadata->>'refund_row_amount_cents')::BIGINT), 0) AS c
  FROM ev_ref_p WHERE refund_id IS NOT NULL GROUP BY refund_id
),
b_refund AS (
  SELECT rf.id::TEXT AS k, 'amount' AS metric, ROUND(rf.amount * 100)::BIGINT AS c
  FROM public.refunds rf
  WHERE rf.status = 'completed'
    AND (COALESCE(rf.completed_at, rf.created_at) AT TIME ZONE 'Africa/Cairo')::DATE BETWEEN p_from AND p_to
),
-- ── aggregates: per day ──
a_day AS (
  SELECT k, metric, c FROM (
    SELECT (occurred_at AT TIME ZONE 'Africa/Cairo')::DATE::TEXT AS k, 'gross' AS metric, SUM(amount_cents) AS c
    FROM ev_pay GROUP BY 1
    UNION ALL
    SELECT day::TEXT, 'refunds', SUM(amount_cents) FROM ev_ref_p GROUP BY 1
    UNION ALL
    SELECT (p.occurred_at AT TIME ZONE 'Africa/Cairo')::DATE::TEXT, 'fees', SUM(f.amount_cents)
    FROM ev_fee f JOIN ev_pay p ON p.id = f.parent_event_id GROUP BY 1
    UNION ALL
    SELECT k, 'teachers', SUM(c) FROM (
      SELECT (occurred_at AT TIME ZONE 'Africa/Cairo')::DATE::TEXT AS k, (metadata->>'teacher_share_cents')::BIGINT AS c FROM ev_pay
      UNION ALL
      SELECT day::TEXT, -(metadata->>'teacher_share_cents')::BIGINT FROM ev_ref_p
    ) ts GROUP BY 1
    UNION ALL
    SELECT k, 'platform', SUM(c) FROM (
      SELECT (occurred_at AT TIME ZONE 'Africa/Cairo')::DATE::TEXT AS k, (metadata->>'platform_share_cents')::BIGINT AS c FROM ev_pay
      UNION ALL
      SELECT day::TEXT, -(metadata->>'platform_share_cents')::BIGINT FROM ev_ref_p
    ) ps GROUP BY 1
    UNION ALL
    SELECT day::TEXT, 'refund_fees', SUM(fee_cents) FROM ev_ref_p GROUP BY 1
    UNION ALL
    SELECT (occurred_at AT TIME ZONE 'Africa/Cairo')::DATE::TEXT, 'expenses', SUM(amount_cents) FROM ev_exp GROUP BY 1
  ) x WHERE k IS NOT NULL
),
b_day AS (
  SELECT k, metric, c FROM (
    SELECT cairo_day::TEXT AS k, 'gross' AS metric, SUM(gross_cents) AS c
    FROM book WHERE kind IN ('paid', 'refund') GROUP BY 1
    UNION ALL
    SELECT cairo_day::TEXT, 'refunds', SUM(refunded_cents) FROM book GROUP BY 1
    UNION ALL
    SELECT cairo_day::TEXT, 'fees', SUM(fee_cents) FROM book WHERE kind IN ('paid', 'refund') GROUP BY 1
    UNION ALL
    SELECT cairo_day::TEXT, 'teachers',
           SUM(teacher_cents) - SUM(refunded_teacher_cents) FROM book WHERE kind = 'paid' GROUP BY 1
    UNION ALL
    SELECT cairo_day::TEXT, 'platform',
           SUM(platform_cents) - SUM(refunded_platform_cents) FROM book WHERE kind = 'paid' GROUP BY 1
    UNION ALL
    SELECT cairo_day::TEXT, 'refund_fees', SUM(fee_cents) FROM book WHERE kind = 'refund' GROUP BY 1
    UNION ALL
    SELECT occurred_on::TEXT, 'expenses', SUM(amount_cents) FROM book_exp GROUP BY 1
  ) x WHERE k IS NOT NULL
),
-- ── aggregates: per payout / per debit (identity checks: the log must carry every row) ──
a_payout AS (
  SELECT payout_id::TEXT AS k, 'amount' AS metric, SUM(amount_cents) AS c
  FROM ev_payout WHERE payout_id IS NOT NULL GROUP BY payout_id
),
b_payout AS (
  SELECT id::TEXT AS k, 'amount' AS metric, ROUND(amount * 100)::BIGINT AS c
  FROM public.teacher_payouts
  WHERE status = 'completed'
    AND (COALESCE(executed_at, created_at) AT TIME ZONE 'Africa/Cairo')::DATE BETWEEN p_from AND p_to
),
a_debit AS (
  SELECT k, metric, c FROM (
    SELECT metadata->>'debit_id' AS k, 'opened' AS metric, SUM(amount_cents) AS c
    FROM ev_debit_open GROUP BY 1
    UNION ALL
    SELECT metadata->>'debit_id', 'settled', SUM(amount_cents)
    FROM ev_debit_settled GROUP BY 1
  ) x WHERE k IS NOT NULL
),
b_debit AS (
  SELECT id::TEXT AS k, metric, c FROM (
    SELECT id, 'opened' AS metric, ROUND(amount * 100)::BIGINT AS c
    FROM public.teacher_debits
    WHERE (created_at AT TIME ZONE 'Africa/Cairo')::DATE BETWEEN p_from AND p_to
    UNION ALL
    SELECT id, 'settled', ROUND(applied_amount * 100)::BIGINT
    FROM public.teacher_debits
    WHERE (created_at AT TIME ZONE 'Africa/Cairo')::DATE BETWEEN p_from AND p_to
      AND applied_amount > 0
  ) x
),
blocks AS (
  -- totals
  SELECT 'total'::TEXT AS entity_kind, 'all'::TEXT AS entity_id, a.metric,
         a.c AS events_cents, b.c AS ledger_cents
  FROM a_total_all a JOIN b_total_all b ON b.metric = a.metric
  -- per teacher
  UNION ALL
  SELECT 'teacher', COALESCE(a.k, b.k), COALESCE(a.metric, b.metric),
         COALESCE(a.c, 0), COALESCE(b.c, 0)
  FROM a_teacher a FULL JOIN b_teacher b ON b.k = a.k AND b.metric = a.metric
  -- per student
  UNION ALL
  SELECT 'student', COALESCE(a.k, b.k), COALESCE(a.metric, b.metric), COALESCE(a.c, 0), COALESCE(b.c, 0)
  FROM a_student a FULL JOIN b_student b ON b.k = a.k AND b.metric = a.metric
  -- per order
  UNION ALL
  SELECT 'order', COALESCE(a.k, b.k), COALESCE(a.metric, b.metric), COALESCE(a.c, 0), COALESCE(b.c, 0)
  FROM a_order a FULL JOIN b_order b ON b.k = a.k AND b.metric = a.metric
  -- per payment (ledger row)
  UNION ALL
  SELECT 'payment', COALESCE(a.k, b.k), COALESCE(a.metric, b.metric), COALESCE(a.c, 0), COALESCE(b.c, 0)
  FROM a_payment a FULL JOIN b_payment b ON b.k = a.k AND b.metric = a.metric
  -- per refund
  UNION ALL
  SELECT 'refund', COALESCE(a.k, b.k), 'amount', COALESCE(a.c, 0), COALESCE(b.c, 0)
  FROM a_refund a FULL JOIN b_refund b ON b.k = a.k
  -- per day
  UNION ALL
  SELECT 'day', COALESCE(a.k, b.k), COALESCE(a.metric, b.metric), COALESCE(a.c, 0), COALESCE(b.c, 0)
  FROM a_day a FULL JOIN b_day b ON b.k = a.k AND b.metric = a.metric
  -- per payout
  UNION ALL
  SELECT 'payout', COALESCE(a.k, b.k), 'amount', COALESCE(a.c, 0), COALESCE(b.c, 0)
  FROM a_payout a FULL JOIN b_payout b ON b.k = a.k
  -- per debit
  UNION ALL
  SELECT 'debit', COALESCE(a.k, b.k), COALESCE(a.metric, b.metric), COALESCE(a.c, 0), COALESCE(b.c, 0)
  FROM a_debit a FULL JOIN b_debit b ON b.k = a.k AND b.metric = a.metric
)
SELECT entity_kind, entity_id, metric, events_cents, ledger_cents,
       (events_cents - ledger_cents) AS diff_cents
FROM blocks
ORDER BY (CASE WHEN events_cents - ledger_cents <> 0 THEN 0 ELSE 1 END), entity_kind, entity_id, metric;
$$;

-- =============================================================
-- v254_financial_event_dual_write.sql
-- AttenDo — dual write into the append-only financial events log (v248/v249/v250).
--
-- Until now nothing wrote to financial_events at runtime: the log was filled by
-- backfill_financial_events(). This turns the write on for every real operation,
-- at the moment the book is written, without touching a single line of the app:
--
--   1. public.financial_events_config — one row; dual_write_enabled flips it.
--   2. public.financial_event_write_failures — every append that failed, with the
--      error, so a gap is visible instead of silent.
--   3. public.record_financial_events_for_ledger(ledger_id, source) — the ONE
--      place that builds the events of a ledger row. backfill_financial_events()
--      now calls it too, so the live path and the backfill cannot drift apart.
--   4. Two DEFERRED constraint triggers: on financial_ledger and on refunds. They
--      run at COMMIT, so they always see the final state of the transaction (a
--      refund that flips its ledger row is recorded once, with the right amounts).
--      Both are wrapped so that NOTHING they do can fail the write that fired
--      them: the payment and the refund always commit; a failed append is logged.
--
-- Events of one ledger row, and the key of each (a replay appends nothing):
--   ledger:<id>:payment        payment.succeeded | payment.pending | payment.failed
--   ledger:<id>:fee            fee.charged, only when the row carries a gateway fee
--   refund:<refund_id>:succeeded   one per completed refund
--   ledger:<id>:refund         only for a reversed row that has no refunds row at
--                              all (legacy manual reversals): the whole gross
--
-- A reversed row whose refunds are in public.refunds gets one event per refund, and
-- the last one carries the remainder, so the events of a row always add up to what
-- came back — never more, never twice.
--
-- Rollback: v254_financial_event_dual_write_rollback.sql
-- =============================================================

-- Preflight: the builder reads the classified view, which only carries the
-- refunded_* columns after v250. Fail loudly here instead of at the first payment.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'financial_ledger_classified'
      AND column_name = 'refunded_cents'
  ) THEN
    RAISE EXCEPTION 'v254 needs v250_financial_events_partial_refunds applied first (financial_ledger_classified.refunded_cents is missing)';
  END IF;
END $$;

-- -------------------------------------------------------------
-- 1. The switch
-- -------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.financial_events_config (
  id                 BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
  dual_write_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by         UUID,
  note               TEXT
);

INSERT INTO public.financial_events_config (id, dual_write_enabled, note)
VALUES (TRUE, FALSE, 'v254: dual write starts OFF; flip dual_write_enabled to turn it on')
ON CONFLICT (id) DO NOTHING;

COMMENT ON TABLE public.financial_events_config IS
  'One row. dual_write_enabled = whether the financial_ledger/refunds triggers append events at write time.';

ALTER TABLE public.financial_events_config ENABLE ROW LEVEL SECURITY;  -- no policy: service_role only, like financial_events

REVOKE ALL ON public.financial_events_config FROM PUBLIC, anon, authenticated;
GRANT SELECT, UPDATE ON public.financial_events_config TO service_role;

-- -------------------------------------------------------------
-- 2. Where a failed append lands
-- -------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.financial_event_write_failures (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  occurred_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  source_table  TEXT NOT NULL,
  ledger_id     UUID,
  refund_id     UUID,
  sqlstate      TEXT,
  error_message TEXT,
  details       JSONB NOT NULL DEFAULT '{}'::JSONB
);

CREATE INDEX IF NOT EXISTS idx_financial_event_write_failures_time
  ON public.financial_event_write_failures (occurred_at DESC);

COMMENT ON TABLE public.financial_event_write_failures IS
  'A dual write that failed while the payment/refund still committed. Reviewed daily: any row here is a gap the backfill fills, never a lost payment.';

ALTER TABLE public.financial_event_write_failures ENABLE ROW LEVEL SECURITY;  -- no policy: service_role only

REVOKE ALL ON public.financial_event_write_failures FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.financial_event_write_failures TO service_role;

-- -------------------------------------------------------------
-- 3. Failure recorder — can never raise
-- -------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.log_financial_event_failure(
  p_source_table TEXT,
  p_ledger_id UUID,
  p_refund_id UUID,
  p_sqlstate TEXT,
  p_message TEXT,
  p_details JSONB DEFAULT '{}'::JSONB
) RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.financial_event_write_failures
    (source_table, ledger_id, refund_id, sqlstate, error_message, details)
  VALUES (p_source_table, p_ledger_id, p_refund_id, p_sqlstate,
          left(coalesce(p_message, ''), 2000), coalesce(p_details, '{}'::JSONB));
EXCEPTION WHEN OTHERS THEN
  NULL;  -- if even this fails, stay silent: the caller's write must not fail
END $$;

COMMENT ON FUNCTION public.log_financial_event_failure(TEXT, UUID, UUID, TEXT, TEXT, JSONB) IS
  'Records a failed dual write. Swallows its own errors so the triggering write always succeeds.';

REVOKE ALL ON FUNCTION public.log_financial_event_failure(TEXT, UUID, UUID, TEXT, TEXT, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.log_financial_event_failure(TEXT, UUID, UUID, TEXT, TEXT, JSONB) TO service_role;

-- -------------------------------------------------------------
-- 4. The builder: every event of one ledger row
-- -------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.record_financial_events_for_ledger(
  p_ledger_id UUID,
  p_source TEXT DEFAULT 'system'
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_source    TEXT := COALESCE(NULLIF(BTRIM(p_source), ''), 'system');
  v_import    BOOLEAN := COALESCE(NULLIF(BTRIM(p_source), ''), 'system') = 'import';
  v_note      TEXT := CASE WHEN COALESCE(NULLIF(BTRIM(p_source), ''), 'system') = 'import'
                           THEN 'backfill from financial_ledger'
                           ELSE 'dual write at ledger write time' END;
  v_note_fee  TEXT := CASE WHEN COALESCE(NULLIF(BTRIM(p_source), ''), 'system') = 'import'
                           THEN 'backfill: gateway fee snapshot of the order'
                           ELSE 'dual write: gateway fee snapshot of the order' END;
  v_note_ref  TEXT := CASE WHEN COALESCE(NULLIF(BTRIM(p_source), ''), 'system') = 'import'
                           THEN 'backfill: refund from public.refunds'
                           ELSE 'dual write: refund from public.refunds' END;
  r           RECORD;
  v_pay_event UUID;
  v_pr        RECORD;
  v_amount    BIGINT;
  v_teacher   BIGINT;
  v_platform  BIGINT;
  v_fee       BIGINT;
  v_any_refund BOOLEAN := FALSE;
  v_n_pay INT := 0;
  v_n_fee INT := 0;
  v_n_ref INT := 0;
BEGIN
  SELECT c.*, l.updated_at,
         g.provider AS gateway_provider,
         p.provider_payment_id
    INTO r
  FROM public.financial_ledger_classified c
  JOIN public.financial_ledger l ON l.id = c.id
  LEFT JOIN public.payment_gateways g ON g.id = c.gateway_id
  LEFT JOIN public.payments p ON p.id = l.payment_id
  WHERE c.id = p_ledger_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('skipped', 'ledger row not found', 'ledger_id', p_ledger_id);
  END IF;

  IF r.kind IN ('paid', 'refund') THEN
    v_pay_event := public.append_financial_event(jsonb_build_object(
      'event_type', 'payment.succeeded',
      'source', v_source,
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
      'note', v_note,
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
        'source', v_source,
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
        'note', v_note_fee,
        'metadata', jsonb_build_object('ledger_id', r.id, 'fee_mode', r.fee_mode)
      ));
      v_n_fee := v_n_fee + 1;
    END IF;

    -- Refunds: one event per completed refund row. On a row that is still paid,
    -- each event carries its own refund amount. On a reversed row the last event
    -- carries what is left of the gross, so the row's refund events add up to the
    -- money that came back even when a partial refund was followed by the rest.
    -- The gateway fee is not returned by the gateway, so it is not a cost here.
    FOR v_pr IN
      SELECT rf.id, rf.amount, rf.teacher_part, rf.platform_part, rf.completed_at,
             rf.provider_refund_id,
             ROW_NUMBER() OVER w AS rn,
             COUNT(*)     OVER () AS n,
             COALESCE(SUM(ROUND(rf.amount * 100)) OVER (
               w ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0)::BIGINT AS prev_amount,
             COALESCE(SUM(ROUND(COALESCE(rf.teacher_part, 0) * 100)) OVER (
               w ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0)::BIGINT AS prev_teacher,
             COALESCE(SUM(ROUND(COALESCE(rf.platform_part, rf.amount - COALESCE(rf.teacher_part, 0)) * 100)) OVER (
               w ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0)::BIGINT AS prev_platform
      FROM public.refunds rf
      WHERE rf.ledger_id = r.id AND rf.status = 'completed'
      WINDOW w AS (ORDER BY rf.completed_at NULLS FIRST, rf.id)
      ORDER BY rf.completed_at NULLS FIRST, rf.id
    LOOP
      v_any_refund := TRUE;
      IF r.kind = 'refund' AND v_pr.rn = v_pr.n THEN
        -- the row is reversed: the last event carries what is left of the row, so the
        -- row's refund events add up to the row itself (amount, teacher, platform, fee)
        v_amount   := GREATEST(r.gross_cents - v_pr.prev_amount, 0);
        v_teacher  := GREATEST(r.teacher_cents - v_pr.prev_teacher, 0);
        v_platform := GREATEST(r.platform_cents - v_pr.prev_platform, 0);
        v_fee      := r.fee_cents;
      ELSE
        v_amount   := ROUND(v_pr.amount * 100);
        v_teacher  := ROUND(COALESCE(v_pr.teacher_part, 0) * 100);
        v_platform := ROUND(COALESCE(v_pr.platform_part, v_pr.amount - COALESCE(v_pr.teacher_part, 0)) * 100);
        v_fee      := 0;
      END IF;

      PERFORM public.append_financial_event(jsonb_build_object(
        'event_type', 'refund.succeeded',
        'source', v_source,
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
        'provider_refund_id', v_pr.provider_refund_id,
        'parent_event_id', v_pay_event,
        'amount_cents', v_amount,
        'fee_cents', v_fee,
        'status', 'completed',
        'note', v_note_ref,
        'metadata', jsonb_build_object(
          'ledger_id', r.id,
          'teacher_share_cents', v_teacher,
          'platform_share_cents', v_platform,
          'refund_row_amount_cents', ROUND(v_pr.amount * 100)::BIGINT,
          'fee_mode', r.fee_mode
        )
      ));
      v_n_ref := v_n_ref + 1;
    END LOOP;

    -- A reversed row with no refunds row at all (a manual reversal done before the
    -- refunds table was used): the whole gross, under the row's own key.
    IF r.kind = 'refund' AND NOT v_any_refund THEN
      PERFORM public.append_financial_event(jsonb_build_object(
        'event_type', 'refund.succeeded',
        'source', v_source,
        'occurred_at', COALESCE(r.updated_at, r.created_at),
        'idempotency_key', 'ledger:' || r.id || ':refund',
        'order_id', r.order_id,
        'teacher_id', r.teacher_id,
        'student_id', r.student_id,
        'subject_id', r.subject_id,
        'gateway_id', r.gateway_id,
        'provider', r.gateway_provider,
        'provider_txn_id', r.provider_payment_id,
        'parent_event_id', v_pay_event,
        'amount_cents', r.gross_cents,
        'fee_cents', r.fee_cents,
        'status', 'completed',
        'note', (CASE WHEN v_import THEN 'backfill from financial_ledger status='
                      ELSE 'dual write: ledger reversed, status=' END) || r.ledger_status,
        'metadata', jsonb_build_object(
          'ledger_id', r.id,
          'teacher_share_cents', r.teacher_cents,
          'platform_share_cents', r.platform_cents,
          'platform_share_raw_cents', r.platform_share_raw_cents,
          'fee_mode', r.fee_mode
        )
      ));
      v_n_ref := v_n_ref + 1;
    END IF;
  ELSE
    PERFORM public.append_financial_event(jsonb_build_object(
      'event_type', CASE WHEN r.kind = 'pending' THEN 'payment.pending' ELSE 'payment.failed' END,
      'source', v_source,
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
      'note', v_note,
      'metadata', jsonb_build_object(
        'ledger_id', r.id,
        'ledger_status', r.ledger_status,
        'teacher_share_cents', r.teacher_cents,
        'platform_share_cents', r.platform_cents,
        'base_cents', r.base_cents,
        'fee_mode', r.fee_mode
      )
    ));
    v_n_pay := v_n_pay + 1;
  END IF;

  RETURN jsonb_build_object(
    'ledger_id', p_ledger_id,
    'kind', r.kind,
    'payment_events', v_n_pay,
    'fee_events', v_n_fee,
    'refund_events', v_n_ref
  );
END $$;

COMMENT ON FUNCTION public.record_financial_events_for_ledger(UUID, TEXT) IS
  'Builds every financial event of one ledger row. Idempotent by key: a replay appends nothing. Used by the dual write and by backfill_financial_events.';

REVOKE ALL ON FUNCTION public.record_financial_events_for_ledger(UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_financial_events_for_ledger(UUID, TEXT) TO service_role;

-- -------------------------------------------------------------
-- 5. Backfill: same builder for ledger rows, so the two paths cannot drift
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
  v_res  JSONB;
  v_n_pay INT := 0;
  v_n_fee INT := 0;
  v_n_ref INT := 0;
  v_n_pending INT := 0;
  v_n_payout INT := 0;
  v_n_debit INT := 0;
  v_n_expense INT := 0;
BEGIN
  -- ── ledger rows: payments, fees, refunds (one implementation, shared with the live path) ──
  FOR r IN
    SELECT c.id, c.kind
    FROM public.financial_ledger_classified c
    WHERE c.cairo_day BETWEEN v_from AND v_to
  LOOP
    v_res := public.record_financial_events_for_ledger(r.id, 'import');
    v_n_pay := v_n_pay + COALESCE((v_res->>'payment_events')::INT, 0);
    v_n_fee := v_n_fee + COALESCE((v_res->>'fee_events')::INT, 0);
    v_n_ref := v_n_ref + COALESCE((v_res->>'refund_events')::INT, 0);
    IF r.kind IN ('pending', 'failed') THEN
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
  'Writes historical financial events from the current tables, through record_financial_events_for_ledger so the live path and the backfill stay identical. Idempotent (keys derived from source rows). Never touches the source tables.';

REVOKE ALL ON FUNCTION public.backfill_financial_events(DATE, DATE) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.backfill_financial_events(DATE, DATE) TO service_role;

-- -------------------------------------------------------------
-- 6. Trigger: financial_ledger written (payment, activation, status change)
--    Deferred to COMMIT so the builder sees the transaction's final state.
-- -------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.financial_ledger_dual_write()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_on BOOLEAN;
BEGIN
  BEGIN
    SELECT dual_write_enabled INTO v_on FROM public.financial_events_config WHERE id;
  EXCEPTION WHEN OTHERS THEN
    v_on := FALSE;  -- no config, no dual write, and never an error
  END;

  IF NOT COALESCE(v_on, FALSE) THEN
    RETURN NULL;
  END IF;

  BEGIN
    PERFORM public.record_financial_events_for_ledger(NEW.id, 'system');
  EXCEPTION WHEN OTHERS THEN
    PERFORM public.log_financial_event_failure(
      'financial_ledger', NEW.id, NULL, SQLSTATE, SQLERRM,
      jsonb_build_object('op', TG_OP, 'status', NEW.status)
    );
  END;

  RETURN NULL;
END $$;

COMMENT ON FUNCTION public.financial_ledger_dual_write() IS
  'Deferred AFTER trigger on financial_ledger. Appends the row''s events when dual write is on; a failure is logged and never reaches the caller.';

DROP TRIGGER IF EXISTS financial_ledger_dual_write ON public.financial_ledger;
CREATE CONSTRAINT TRIGGER financial_ledger_dual_write
  AFTER INSERT OR UPDATE ON public.financial_ledger
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public.financial_ledger_dual_write();

-- -------------------------------------------------------------
-- 7. Trigger: a refund becomes completed
-- -------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.refunds_dual_write()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_on BOOLEAN;
BEGIN
  IF NEW.status <> 'completed' THEN
    RETURN NULL;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.status = 'completed' THEN
    RETURN NULL;  -- already recorded when it first completed
  END IF;

  BEGIN
    SELECT dual_write_enabled INTO v_on FROM public.financial_events_config WHERE id;
  EXCEPTION WHEN OTHERS THEN
    v_on := FALSE;
  END;

  IF NOT COALESCE(v_on, FALSE) THEN
    RETURN NULL;
  END IF;

  BEGIN
    PERFORM public.record_financial_events_for_ledger(NEW.ledger_id, 'system');
  EXCEPTION WHEN OTHERS THEN
    PERFORM public.log_financial_event_failure(
      'refunds', NEW.ledger_id, NEW.id, SQLSTATE, SQLERRM,
      jsonb_build_object('op', TG_OP, 'amount', NEW.amount)
    );
  END;

  RETURN NULL;
END $$;

COMMENT ON FUNCTION public.refunds_dual_write() IS
  'Deferred AFTER trigger on refunds. Appends the refund event when a refund completes; a failure is logged and never reaches the caller.';

DROP TRIGGER IF EXISTS refunds_dual_write ON public.refunds;
CREATE CONSTRAINT TRIGGER refunds_dual_write
  AFTER INSERT OR UPDATE ON public.refunds
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public.refunds_dual_write();

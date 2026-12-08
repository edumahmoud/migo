-- =============================================================
-- v248_financial_events.sql
-- AttenDo — append-only financial events log (docs/financial-events-spec.md §4)
--
-- What this adds:
--   1. public.financial_events — one row per money event, never updated, never deleted.
--   2. public.append_financial_event(jsonb) — the only way in (SECURITY DEFINER).
--   3. Hard append-only enforcement at the database level: UPDATE / DELETE / TRUNCATE
--      raise, and INSERT / UPDATE / DELETE are revoked from every role, including
--      service_role. Reads stay open to service_role only.
--
-- What this does NOT change: no write path. The payment webhook, the refund path and
-- the payout path keep writing to the tables they write to today. Nothing in the app
-- reads this table yet (the shadow read compares it with the current ledger).
--
-- Rollback: supabase/migrations/v248_financial_events_rollback.sql
-- =============================================================

-- -------------------------------------------------------------
-- 1. The table
-- -------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.financial_events (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_type         TEXT NOT NULL CHECK (event_type IN (
                       'payment.succeeded', 'payment.failed', 'payment.pending',
                       'refund.requested', 'refund.succeeded', 'refund.failed',
                       'fee.charged',
                       'payout.created', 'payout.paid', 'payout.failed',
                       'debit.opened', 'debit.settled',
                       'expense.recorded',
                       'adjustment.recorded',
                       'settlement.imported'
                     )),
  source             TEXT NOT NULL DEFAULT 'system' CHECK (source IN ('gateway','webhook','manual','import','system')),
  -- occurred_at: when it happened at the gateway / by the human. recorded_at: when it reached us.
  -- The gap between the two is what exposes a late or missing webhook.
  occurred_at        TIMESTAMPTZ NOT NULL,
  recorded_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  idempotency_key    TEXT NOT NULL UNIQUE,
  schema_version     SMALLINT NOT NULL DEFAULT 1,

  -- Origin ids (nullable depending on the event type)
  order_id           UUID,
  payment_id         UUID,
  refund_id          UUID,
  payout_id          UUID,
  teacher_id         UUID,
  student_id         UUID,
  subject_id         UUID,
  gateway_id         UUID,
  provider           TEXT,
  provider_txn_id    TEXT,
  provider_refund_id TEXT,
  parent_event_id    UUID REFERENCES public.financial_events(id),

  -- Money. Always positive; the direction comes from the event type.
  amount_cents       BIGINT NOT NULL CHECK (amount_cents >= 0),
  fee_cents          BIGINT NOT NULL DEFAULT 0 CHECK (fee_cents >= 0),
  currency           CHAR(3) NOT NULL DEFAULT 'EGP',

  -- Details
  status             TEXT,
  note               TEXT,
  payload_ref        UUID,
  metadata           JSONB NOT NULL DEFAULT '{}'::JSONB
);

COMMENT ON TABLE public.financial_events IS
  'Append-only money events. The truth is the events; every figure is a sum of events. No UPDATE, no DELETE.';
COMMENT ON COLUMN public.financial_events.metadata IS
  'Per-event detail. For payment/refund events the money split lives here: teacher_share_cents, platform_share_cents (platform share net of an on-top gateway fee), platform_share_raw_cents, fee_mode, base_cents, ledger_id.';
COMMENT ON COLUMN public.financial_events.amount_cents IS
  'Positive amount in piastres. A refund is its own event, never a negative payment.';
COMMENT ON COLUMN public.financial_events.parent_event_id IS
  'For a reversing event: the event it reverses (a refund points at its payment). The original event is never modified.';

CREATE INDEX IF NOT EXISTS idx_financial_events_occurred ON public.financial_events(occurred_at);
CREATE INDEX IF NOT EXISTS idx_financial_events_teacher ON public.financial_events(teacher_id, occurred_at);
CREATE INDEX IF NOT EXISTS idx_financial_events_order ON public.financial_events(order_id);
CREATE INDEX IF NOT EXISTS idx_financial_events_type_occurred ON public.financial_events(event_type, occurred_at);
CREATE INDEX IF NOT EXISTS idx_financial_events_parent ON public.financial_events(parent_event_id);

-- -------------------------------------------------------------
-- 2. Append-only, enforced by the database
-- -------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.financial_events_reject_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'financial_events is append-only: % is not allowed (add a new event instead)', TG_OP
    USING ERRCODE = 'restrict_violation';
END $$;

DROP TRIGGER IF EXISTS financial_events_no_update ON public.financial_events;
CREATE TRIGGER financial_events_no_update
  BEFORE UPDATE ON public.financial_events
  FOR EACH ROW EXECUTE FUNCTION public.financial_events_reject_mutation();

DROP TRIGGER IF EXISTS financial_events_no_delete ON public.financial_events;
CREATE TRIGGER financial_events_no_delete
  BEFORE DELETE ON public.financial_events
  FOR EACH ROW EXECUTE FUNCTION public.financial_events_reject_mutation();

DROP TRIGGER IF EXISTS financial_events_no_truncate ON public.financial_events;
CREATE TRIGGER financial_events_no_truncate
  BEFORE TRUNCATE ON public.financial_events
  FOR EACH STATEMENT EXECUTE FUNCTION public.financial_events_reject_mutation();

ALTER TABLE public.financial_events ENABLE ROW LEVEL SECURITY;
-- No policies: clients never touch this table. The service role bypasses RLS for reads,
-- and writes go through the function below only.

REVOKE ALL ON public.financial_events FROM PUBLIC;
REVOKE ALL ON public.financial_events FROM anon;
REVOKE ALL ON public.financial_events FROM authenticated;
-- Even the service role cannot change history: it can read and it can call the append function.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.financial_events FROM service_role;
GRANT SELECT ON public.financial_events TO service_role;

-- -------------------------------------------------------------
-- 3. The only way in
-- -------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.append_financial_event(p_event JSONB)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_key TEXT := NULLIF(BTRIM(COALESCE(p_event->>'idempotency_key', '')), '');
  v_id  UUID;
BEGIN
  IF v_key IS NULL THEN
    RAISE EXCEPTION 'append_financial_event: idempotency_key is required';
  END IF;
  IF NULLIF(BTRIM(COALESCE(p_event->>'event_type', '')), '') IS NULL THEN
    RAISE EXCEPTION 'append_financial_event: event_type is required';
  END IF;

  INSERT INTO public.financial_events (
    event_type, source, occurred_at, idempotency_key, schema_version,
    order_id, payment_id, refund_id, payout_id,
    teacher_id, student_id, subject_id, gateway_id,
    provider, provider_txn_id, provider_refund_id, parent_event_id,
    amount_cents, fee_cents, currency,
    status, note, payload_ref, metadata
  ) VALUES (
    p_event->>'event_type',
    COALESCE(NULLIF(p_event->>'source', ''), 'system'),
    COALESCE((p_event->>'occurred_at')::TIMESTAMPTZ, now()),
    v_key,
    COALESCE((p_event->>'schema_version')::SMALLINT, 1),
    NULLIF(p_event->>'order_id', '')::UUID,
    NULLIF(p_event->>'payment_id', '')::UUID,
    NULLIF(p_event->>'refund_id', '')::UUID,
    NULLIF(p_event->>'payout_id', '')::UUID,
    NULLIF(p_event->>'teacher_id', '')::UUID,
    NULLIF(p_event->>'student_id', '')::UUID,
    NULLIF(p_event->>'subject_id', '')::UUID,
    NULLIF(p_event->>'gateway_id', '')::UUID,
    NULLIF(p_event->>'provider', ''),
    NULLIF(p_event->>'provider_txn_id', ''),
    NULLIF(p_event->>'provider_refund_id', ''),
    NULLIF(p_event->>'parent_event_id', '')::UUID,
    COALESCE((p_event->>'amount_cents')::BIGINT, 0),
    COALESCE((p_event->>'fee_cents')::BIGINT, 0),
    COALESCE(NULLIF(p_event->>'currency', ''), 'EGP'),
    NULLIF(p_event->>'status', ''),
    NULLIF(p_event->>'note', ''),
    NULLIF(p_event->>'payload_ref', '')::UUID,
    COALESCE(p_event->'metadata', '{}'::JSONB)
  )
  ON CONFLICT (idempotency_key) DO NOTHING
  RETURNING id INTO v_id;

  -- Already recorded: return the existing id so a replay is a no-op, not an error.
  IF v_id IS NULL THEN
    SELECT id INTO v_id FROM public.financial_events WHERE idempotency_key = v_key;
  END IF;
  RETURN v_id;
END $$;

COMMENT ON FUNCTION public.append_financial_event(JSONB) IS
  'The only write path into financial_events. Idempotent by idempotency_key: a replay returns the existing event id.';

REVOKE ALL ON FUNCTION public.append_financial_event(JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.append_financial_event(JSONB) FROM anon;
REVOKE ALL ON FUNCTION public.append_financial_event(JSONB) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.append_financial_event(JSONB) TO service_role;

-- -------------------------------------------------------------
-- 4. Read-only classification of the current ledger
--    One row per ledger row with the same per-order figures the dashboard
--    computes in lib/finance/statement.ts (classifyRow), so the shadow read
--    can compare the events log against today's book row by row.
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
  END AS base_cents
FROM public.financial_ledger l
LEFT JOIN fee_sum fs ON fs.order_id = l.order_id
LEFT JOIN orders_base ob ON ob.id = l.order_id;

COMMENT ON VIEW public.financial_ledger_classified IS
  'Read-only per-row classification of financial_ledger, mirroring classifyRow() in lib/finance/statement.ts. Used by the shadow read only; no app route reads it.';

REVOKE ALL ON public.financial_ledger_classified FROM anon;
REVOKE ALL ON public.financial_ledger_classified FROM authenticated;
GRANT SELECT ON public.financial_ledger_classified TO service_role;

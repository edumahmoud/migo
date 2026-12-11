-- v266: payment hardening — one attempt record per try, the gateway's own session
-- id kept where it belongs, and Kashier's card fee actually recorded.
--
-- Three separate problems share this migration because they all come from the
-- same gap: an order carried one mutable set of payment columns, so a second
-- attempt overwrote the first one's only trace.

-- ── 1. The gateway's session id, kept as its own thing ──────────────────────
-- Kashier hands back a session id when the session is created. Reading the
-- session back needs that id, not the merchant order id, so it gets a column.
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS provider_session_id text;

-- ── 2. Every attempt, kept even after it is superseded ──────────────────────
-- Clearing an order's reference used to erase the only pointer to a session
-- that may still be payable at the gateway, and the reconciler could no longer
-- find the order. Attempts now live in their own rows and are never deleted.
CREATE TABLE IF NOT EXISTS public.order_payment_attempts (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id                uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  provider                text,
  provider_order_ref      text,
  provider_session_id     text,
  checkout_url            text,
  payment_method          text,
  -- 'active' while it is the attempt the order points at, 'superseded' once a
  -- newer attempt replaced it, 'closed' when the student dropped it.
  state                   text NOT NULL DEFAULT 'active'
                            CHECK (state IN ('active','superseded','closed')),
  created_at              timestamptz NOT NULL DEFAULT now(),
  superseded_at           timestamptz
);

CREATE INDEX IF NOT EXISTS idx_order_payment_attempts_order
  ON public.order_payment_attempts(order_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_order_payment_attempts_state
  ON public.order_payment_attempts(state, created_at DESC);

ALTER TABLE public.order_payment_attempts ENABLE ROW LEVEL SECURITY;
-- No policies: only the service role (server routes) reads or writes attempts.

COMMENT ON TABLE public.order_payment_attempts IS
  'One row per gateway payment attempt. Append-only: superseded and closed attempts stay for reconciliation.';

-- ── 3. Kashier's card fee: 2.75% + 3 EGP, deducted from the paid price ──────
-- fee_catalog holds one row per gateway, and a percentage row carries its flat
-- part in fixed_value (v208), so the two parts belong to one row here.
-- charge_mode = 'deducted' means the student is not charged it on top; the
-- ledger takes it out of the total. Teacher share stays 0 like Paymob's row.
INSERT INTO public.fee_catalog
  (code, name_ar, name_en, description, fee_kind, value, fixed_value,
   is_active, gateway_provider, charge_mode, teacher_share_percent, sort_order)
VALUES
  ('kashier', 'رسوم كاشير', 'Kashier fee',
   'عمولة كاشير على الدفع بالكارت: 2.75% + 3 جنيه — تخصم من المبلغ المحصّل',
   'percentage', 2.75, 3, true, 'kashier', 'deducted', 0, 90)
ON CONFLICT (code) DO NOTHING;

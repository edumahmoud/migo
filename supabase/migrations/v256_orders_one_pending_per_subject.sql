-- v256: at most one PENDING order per (student, subject).
--
-- Why: /api/student/orders reuses a pending order it can read, but two
-- requests that arrive together both pass that read and both insert, leaving a
-- student with two payable orders for the same course — one tap, two payments.
-- The read cannot settle that race; a unique index can.
--
-- Scope: only status='pending'. Paid, failed and cancelled orders are untouched,
-- so history, receipts and retry-after-failure keep working.
--
-- The route maps this refusal to "use the existing pending order"
-- (src/lib/orders/pending-dedupe.ts), never to a 500.
--
-- Rollback: v256_orders_one_pending_per_subject_rollback.sql

CREATE UNIQUE INDEX IF NOT EXISTS orders_one_pending_per_subject
  ON public.orders (student_id, subject_id)
  WHERE status = 'pending';

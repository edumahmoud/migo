-- v242: backfill the debit for the already-settled share of a refund.
--
-- v241 shipped the "refunded" state. Until now a refund only booked a debit for
-- the gateway fee the teacher bears; when the teacher's share had ALREADY been
-- settled, that money was paid out and nothing recorded that it has to come
-- back. The refund notice promised a deduction that never existed.
--
-- recordRefundDebit now books the settled share as a debit too. This backfills
-- the refunds that were already completed with a settled share and no debit.
-- Idempotent: teacher_debits.refund_id is UNIQUE, so a second run inserts nothing.
--
-- Rollback: v242_backfill_settled_share_debit_rollback.sql

INSERT INTO public.teacher_debits (teacher_id, refund_id, currency, amount, reason)
SELECT f.teacher_id, f.id, COALESCE(f.currency, 'EGP'), f.teacher_part, 'settled_share_on_refund'
FROM public.refunds f
WHERE f.status = 'completed'
  AND f.teacher_was_settled = true
  AND f.teacher_part > 0
  AND f.teacher_id IS NOT NULL
ON CONFLICT (refund_id) DO NOTHING;

-- Rollback for v242: remove the backfilled settled-share debits.
DELETE FROM public.teacher_debits
WHERE reason = 'settled_share_on_refund'
  AND refund_id IN (
    SELECT id FROM public.refunds WHERE status = 'completed' AND teacher_was_settled = true
  )
  AND applied_amount = 0;

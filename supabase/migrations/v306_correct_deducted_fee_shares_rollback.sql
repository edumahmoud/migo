-- Rollback for v306: put the two platform shares back the way they were stored.
--
-- The WHERE clause only matches rows already corrected (shares now add up to gross - fee),
-- so it cannot add the fee back twice.

BEGIN;

UPDATE public.financial_ledger l
SET platform_share = ROUND(l.platform_share + l.gateway_fee_platform, 2),
    updated_at = now()
WHERE l.id IN (
        '24464f95-1308-4dab-8c55-facd1d124e74',  -- TX-5565791862
        '84d07e7f-2f8b-490a-b88d-119535e17a67'   -- TX-5565791858
      )
  AND l.gateway_fee_mode = 'deducted'
  AND l.gateway_fee = 5.70
  AND l.gateway_fee_platform = 5.70
  AND l.gateway_fee_teacher = 0
  AND ROUND(l.teacher_share + l.platform_share + l.gateway_fee, 2) = ROUND(l.gross_amount, 2);

COMMIT;

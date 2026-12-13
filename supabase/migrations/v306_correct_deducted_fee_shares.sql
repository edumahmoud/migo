-- v306 - one-time correction: the two December 2026 rows whose shares still contain the posted fee.
--
-- PREPARED, NOT APPLIED. Nothing here runs until someone applies it.
--
-- Both Kashier fees were posted by apply_actual_gateway_fee before v305, which left
-- platform_share gross of the fee the platform bears. Subtracting it makes the stored row
-- satisfy teacher_share + platform_share + gateway_fee = gross_amount, which is the shape
-- every reader (statement, receipt, revenue screens) documents.
--
--   TX-5565791862 (order 6117be64-652d-47ce-b1c5-c4a2764cf250): platform_share 247.50 -> 241.80
--   TX-5565791858 (order 245a143c-8a3a-4c49-ac38-d280c4a3a402): platform_share 160.00 -> 154.30
--
-- teacher_share and net_amount do not move: both fees are borne by the platform
-- (gateway_fee_teacher = 0). No gross amount, fee figure or evidence row changes, and no
-- screen changes: the statement and the receipt already take such a fee out when they read
-- the row.
--
-- The WHERE clause only matches rows still in the old shape, so a second run changes nothing.

BEGIN;

UPDATE public.financial_ledger l
SET platform_share = ROUND(l.platform_share - l.gateway_fee_platform, 2),
    updated_at = now()
WHERE l.id IN (
        '24464f95-1308-4dab-8c55-facd1d124e74',  -- TX-5565791862
        '84d07e7f-2f8b-490a-b88d-119535e17a67'   -- TX-5565791858
      )
  AND l.gateway_fee_mode = 'deducted'
  AND l.gateway_fee = 5.70
  AND l.gateway_fee_platform = 5.70
  AND l.gateway_fee_teacher = 0
  AND ROUND(l.teacher_share + l.platform_share, 2) = ROUND(l.gross_amount, 2);

COMMIT;

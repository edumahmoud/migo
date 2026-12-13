-- Rollback for v309: drop the provider order id column.

BEGIN;

ALTER TABLE public.financial_ledger DROP COLUMN IF EXISTS gateway_order_id;

COMMIT;

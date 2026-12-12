-- Rollback for v301. Drops the function first, then the column.
-- Safe to run at any time: nothing depends on either except the drain route,
-- which must be reverted before this if it has shipped.
BEGIN;

DROP FUNCTION IF EXISTS public.apply_actual_gateway_fee(uuid, numeric, text, text);

ALTER TABLE public.orders
  DROP COLUMN IF EXISTS gateway_transaction_ref;

COMMIT;

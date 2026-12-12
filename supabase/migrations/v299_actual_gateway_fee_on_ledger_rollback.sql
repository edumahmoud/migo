-- Rollback for v299 — restore the eight-argument function and drop the column.
--
-- The inverse patch runs on the live function body, the same way the migration
-- forward does, so the body production already had is what comes back.

do $x$ declare d text; n text; begin
  d := pg_get_functiondef('public.activate_subscription_after_payment(uuid,text,numeric,text,text,jsonb,uuid,integer,numeric,text)'::regprocedure);
  n := replace(d, ', p_actual_gateway_fee numeric DEFAULT NULL, p_actual_fee_source text DEFAULT NULL)', ')');
  n := replace(n, 'IF p_actual_gateway_fee IS NOT NULL AND p_actual_fee_source IN (''kashier_trx'', ''paymob_inquiry'') AND p_actual_gateway_fee >= 0 AND p_actual_gateway_fee <= COALESCE(v_order.grand_total, v_order.amount) THEN v_gw_total := ROUND(p_actual_gateway_fee, 2); END IF; IF v_gw_total > 0 THEN', 'IF v_gw_total > 0 THEN');
  n := replace(n, 'gateway_fee_mode, gateway_fee_source', 'gateway_fee_mode');
  n := replace(n, ' END, CASE WHEN p_actual_gateway_fee IS NOT NULL THEN p_actual_fee_source WHEN v_gw_total > 0 THEN ''configured'' ELSE NULL END', ' END');
  if n = d then raise exception 'v299 rollback: nothing to patch'; end if;
  execute 'DROP FUNCTION public.activate_subscription_after_payment(uuid,text,numeric,text,text,jsonb,uuid,integer,numeric,text)';
  execute n;
end $x$;

alter table public.financial_ledger drop constraint if exists financial_ledger_gateway_fee_source_check;
alter table public.financial_ledger drop column if exists gateway_fee_source;

-- Rollback for v300 — take the queue insert back out of the function and drop
-- the queue tables.
--
-- The inverse patch runs on the live body, the same way the migration forward
-- does, so what comes back is exactly what v299 left.

do $x$ declare d text; n text; begin
  d := pg_get_functiondef('public.activate_subscription_after_payment(uuid,text,numeric,text,text,jsonb,uuid,integer,numeric,text)'::regprocedure);
  n := replace(d,
    ' BEGIN IF p_actual_gateway_fee IS NULL THEN '
    || 'INSERT INTO public.gateway_fee_posting_jobs (gateway_id, provider_txn_id, currency, gross_minor, state, reason, next_attempt_at) '
    || 'VALUES (v_gateway_id, p_provider_payment_id, p_currency, ROUND(v_gross_amount * 100)::bigint, ''awaiting_evidence'', ''not_checked'', now()) '
    || 'ON CONFLICT (gateway_id, provider_txn_id) DO NOTHING; '
    || 'INSERT INTO public.gateway_fee_posting_job_orders (job_id, order_id, paid_minor) '
    || 'SELECT j.id, p_order_id, ROUND(v_gross_amount * 100)::bigint FROM public.gateway_fee_posting_jobs j '
    || 'WHERE j.provider_txn_id = p_provider_payment_id AND j.gateway_id IS NOT DISTINCT FROM v_gateway_id '
    || 'ON CONFLICT DO NOTHING; END IF; EXCEPTION WHEN OTHERS THEN NULL; END;', '');
  if n = d then raise exception 'v300 rollback: nothing to patch'; end if;
  execute 'DROP FUNCTION public.activate_subscription_after_payment(uuid,text,numeric,text,text,jsonb,uuid,integer,numeric,text)';
  execute n;
end $x$;

DROP TABLE IF EXISTS public.gateway_fee_posting_job_orders;
DROP TABLE IF EXISTS public.gateway_fee_posting_jobs;

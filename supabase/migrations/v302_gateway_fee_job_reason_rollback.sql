-- Rollback for v302: the single function loses p_fee_reason and goes back to
-- writing 'not_checked' on the queue insert.
--
-- Safe to run at any time: a caller that still sends p_fee_reason fails with
-- "function not found", so run it only after the app is back on the old build.

do $x$
declare
  d text;
  n text;
  w text;
  sig constant text := 'public.activate_subscription_after_payment(uuid,text,numeric,text,text,jsonb,uuid,integer,numeric,text)';
  new_sig constant text := 'public.activate_subscription_after_payment(uuid,text,numeric,text,text,jsonb,uuid,integer,numeric,text,text)';
begin
  if to_regprocedure(new_sig) is null then
    raise exception 'v302 rollback: the 11-argument function is not there';
  end if;

  d := pg_get_functiondef(new_sig::regprocedure);

  n := replace(d, ', p_fee_reason text DEFAULT NULL::text)', ')');
  if n = d then
    raise exception 'v302 rollback: signature not matched';
  end if;

  w := replace(n,
    '''awaiting_evidence'', CASE WHEN p_fee_reason IN (''provider_unavailable'', ''fee_components_missing'', ''provider_not_wired'') THEN p_fee_reason ELSE ''not_checked'' END, now())',
    '''awaiting_evidence'', ''not_checked'', now())');
  if w = n then
    raise exception 'v302 rollback: reason expression not matched';
  end if;

  execute 'drop function ' || new_sig;
  execute w;
end $x$;

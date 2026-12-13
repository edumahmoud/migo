-- v302 - the queue job is created with the reason the lookup failed.
--
-- APPLY THIS BEFORE DEPLOYING THE MATCHING APP CHANGE. The app starts sending
-- p_fee_reason; a function without that argument would reject the call.
--
-- v300 wrote the queue row inside activate_subscription_after_payment with the
-- reason hardcoded to 'not_checked'. The app already knew the real reason before
-- calling the function (the provider answered 401, or carried no fee fields, or is
-- not wired), but recorded it with an UPDATE filtered on reason = 'not_checked'.
-- That UPDATE ran before the row existed - the row is inserted by this function,
-- later in the same request - so it matched nothing. The queue therefore said
-- 'not_checked' with 0 attempts while the runtime log held the whole story.
--
-- The reason is now an argument of the activation function, so the row is inserted
-- with it in the same statement, inside the same transaction. There is no second
-- write and no window in which it can be lost.
--
-- The argument carries DEFAULT NULL, because a parameter after one with a default
-- must have one too (the function already defaults p_confirmed_by, p_period_days
-- and the two fee arguments). A caller that does not pass it - an older deploy, or
-- a paid path that never had a reason - resolves to this same function and gets
-- 'not_checked' through the CASE below. There is no second overload, so nothing
-- can be ambiguous.
--
-- The reason is whitelisted inside the insert, so a value outside the table's check
-- constraint can never fail the insert and, through it, the activation.

do $x$
declare
  d text;
  n text;
  w text;
  sig constant text := 'public.activate_subscription_after_payment(uuid,text,numeric,text,text,jsonb,uuid,integer,numeric,text)';
  new_sig constant text := 'public.activate_subscription_after_payment(uuid,text,numeric,text,text,jsonb,uuid,integer,numeric,text,text)';
begin
  if to_regprocedure(new_sig) is not null then
    raise exception 'v302: already applied';
  end if;

  d := pg_get_functiondef(sig::regprocedure);

  -- 1. the new argument, defaulted so every existing call keeps resolving
  n := replace(d,
    'p_actual_fee_source text DEFAULT NULL::text)',
    'p_actual_fee_source text DEFAULT NULL::text, p_fee_reason text DEFAULT NULL::text)');
  if n = d then
    raise exception 'v302: signature not matched in the live definition';
  end if;

  -- 2. the reason on the queue insert, whitelisted against the check constraint
  w := replace(n,
    '''awaiting_evidence'', ''not_checked'', now())',
    '''awaiting_evidence'', CASE WHEN p_fee_reason IN (''provider_unavailable'', ''fee_components_missing'', ''provider_not_wired'') THEN p_fee_reason ELSE ''not_checked'' END, now())');
  if w = n then
    raise exception 'v302: queue insert not matched in the live definition';
  end if;
  if position('gateway_fee_posting_jobs' in w) = 0 then
    raise exception 'v302: the definition does not carry the v300 queue insert';
  end if;

  execute 'drop function ' || sig;
  execute w;
end $x$;

comment on function public.activate_subscription_after_payment(uuid,text,numeric,text,text,jsonb,uuid,integer,numeric,text,text) is
  'v302: p_fee_reason names why the gateway fee could not be established, and is written on the queue job in the same statement that creates it.';

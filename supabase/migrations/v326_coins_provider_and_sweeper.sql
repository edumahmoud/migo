-- v326 — provider-verified credit, one transaction per order, and no stranded holds.
--
-- Three rules this adds:
--   1. A provider transaction can credit exactly one coin order. If the same gateway transaction
--      arrives for a second order, the credit is refused instead of paying twice.
--   2. A hold that nobody settled (a function that died mid-job) is released by a sweeper, so the
--      user's coins never disappear because a request was interrupted.
--   3. The sweeper is idempotent: running it twice releases nothing twice.

begin;

create index if not exists coin_orders_txn_lookup on public.coin_orders (provider_txn_id) where provider_txn_id is not null;

create or replace function public.coin_credit_from_payment(p_coin_order_id uuid, p_provider_txn_id text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order public.coin_orders;
  v_balance bigint;
  v_ref text;
  v_other uuid;
begin
  select * into v_order from public.coin_orders where id = p_coin_order_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'order_not_found');
  end if;

  if v_order.status = 'credited' then
    select balance into v_balance from public.coin_accounts where user_id = v_order.user_id;
    return jsonb_build_object('ok', true, 'credited', false, 'balance', coalesce(v_balance, 0));
  end if;

  if v_order.status not in ('pending','awaiting_confirmation','paid') then
    return jsonb_build_object('ok', false, 'error', 'order_not_payable', 'status', v_order.status);
  end if;

  -- One provider transaction, one order.
  if p_provider_txn_id is not null then
    select id into v_other
      from public.coin_orders
     where provider_txn_id = p_provider_txn_id and id <> v_order.id
     limit 1;
    if v_other is not null then
      return jsonb_build_object('ok', false, 'error', 'transaction_already_used', 'order', v_other);
    end if;
  end if;

  v_ref := 'coin_order:' || v_order.id::text;

  insert into public.coin_ledger (user_id, delta, reason, coin_order_id, ref_key, note)
  values (v_order.user_id, v_order.coins, 'purchase', v_order.id, v_ref, coalesce(p_provider_txn_id, v_order.provider_txn_id))
  on conflict (reason, ref_key) do nothing;

  if not found then
    update public.coin_orders
       set status = 'credited', credited_at = coalesce(credited_at, now()), updated_at = now()
     where id = v_order.id;
    select balance into v_balance from public.coin_accounts where user_id = v_order.user_id;
    return jsonb_build_object('ok', true, 'credited', false, 'balance', coalesce(v_balance, 0));
  end if;

  insert into public.coin_accounts (user_id, balance, updated_at)
  values (v_order.user_id, v_order.coins, now())
  on conflict (user_id) do update set balance = public.coin_accounts.balance + excluded.balance, updated_at = now()
  returning balance into v_balance;

  update public.coin_orders
     set status = 'credited',
         paid_at = coalesce(paid_at, now()),
         credited_at = now(),
         provider_txn_id = coalesce(p_provider_txn_id, provider_txn_id),
         updated_at = now()
   where id = v_order.id;

  return jsonb_build_object('ok', true, 'credited', true, 'balance', v_balance);
end $$;

/**
 * Release holds older than p_older_than_seconds that were never settled — the job died, the
 * request was interrupted, or the process was killed mid-flight. Returns the number released.
 */
create or replace function public.coin_expire_holds(p_older_than_seconds integer default 900)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.coin_reservations;
  v_released integer := 0;
begin
  for v_row in
    select * from public.coin_reservations
     where status = 'held'
       and created_at < now() - make_interval(secs => greatest(60, p_older_than_seconds))
     for update skip locked
  loop
    update public.coin_accounts
       set balance = balance + v_row.amount, updated_at = now()
     where user_id = v_row.user_id;

    update public.coin_reservations
       set status = 'released', released_at = now()
     where id = v_row.id;

    v_released := v_released + 1;
  end loop;

  return jsonb_build_object('ok', true, 'released', v_released);
end $$;

revoke all on function public.coin_expire_holds(integer) from public;
grant execute on function public.coin_expire_holds(integer) to service_role;

commit;

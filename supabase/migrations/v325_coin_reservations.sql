-- v325 — hold, settle and release, so a balance cannot be spent twice by two requests at once.
--
-- v324 charged after the work with a pre-check before it. Two requests arriving together could
-- both pass the pre-check and both charge, leaving the balance negative or a free job. A hold
-- fixes that: the money leaves the balance atomically at the moment the work starts, and it is
-- either settled (kept) or released (given back) exactly once.
--
-- The guard is a single conditional UPDATE: `where balance >= amount`. Postgres serialises it
-- per row, so of two concurrent holds only the ones that fit succeed, whatever the read order.

begin;

create table if not exists public.coin_reservations (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references public.users(id) on delete cascade,
  amount      bigint not null check (amount > 0),
  ref_key     text not null,
  status      text not null default 'held' check (status in ('held','settled','released')),
  note        text,
  created_at  timestamptz not null default now(),
  settled_at  timestamptz,
  released_at timestamptz
);

create unique index if not exists coin_reservations_ref_uniq on public.coin_reservations (ref_key);
create index if not exists coin_reservations_user_idx on public.coin_reservations (user_id, created_at desc);

alter table public.coin_reservations enable row level security;
revoke all on public.coin_reservations from public, anon, authenticated;
grant select, insert, update on public.coin_reservations to service_role;

/**
 * Hold coins for one job. Idempotent on p_ref_key: the same reference returns the same hold,
 * never a second debit. Returns {ok, status, balance} or {ok:false, error:'insufficient_balance'}.
 */
create or replace function public.coin_reserve(p_user_id uuid, p_amount bigint, p_ref_key text, p_note text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_res public.coin_reservations;
  v_balance bigint;
begin
  if p_amount is null or p_amount <= 0 then
    return jsonb_build_object('ok', false, 'error', 'bad_amount');
  end if;

  select * into v_res from public.coin_reservations where ref_key = p_ref_key;
  if found then
    select balance into v_balance from public.coin_accounts where user_id = p_user_id;
    return jsonb_build_object('ok', true, 'status', v_res.status, 'replayed', true, 'balance', coalesce(v_balance, 0));
  end if;

  insert into public.coin_reservations (user_id, amount, ref_key, note)
  values (p_user_id, p_amount, p_ref_key, p_note)
  on conflict (ref_key) do nothing;
  if not found then
    select * into v_res from public.coin_reservations where ref_key = p_ref_key;
    select balance into v_balance from public.coin_accounts where user_id = p_user_id;
    return jsonb_build_object('ok', true, 'status', v_res.status, 'replayed', true, 'balance', coalesce(v_balance, 0));
  end if;

  update public.coin_accounts
     set balance = balance - p_amount, updated_at = now()
   where user_id = p_user_id and balance >= p_amount
   returning balance into v_balance;

  if not found then
    delete from public.coin_reservations where ref_key = p_ref_key;
    select balance into v_balance from public.coin_accounts where user_id = p_user_id;
    return jsonb_build_object('ok', false, 'error', 'insufficient_balance', 'balance', coalesce(v_balance, 0));
  end if;

  return jsonb_build_object('ok', true, 'status', 'held', 'balance', v_balance);
end $$;

/** Keep the held coins: writes the one ledger row for this job. Idempotent. */
create or replace function public.coin_settle(p_ref_key text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_res public.coin_reservations;
  v_balance bigint;
begin
  select * into v_res from public.coin_reservations where ref_key = p_ref_key for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'reservation_not_found');
  end if;
  if v_res.status = 'settled' then
    select balance into v_balance from public.coin_accounts where user_id = v_res.user_id;
    return jsonb_build_object('ok', true, 'settled', false, 'balance', coalesce(v_balance, 0));
  end if;
  if v_res.status = 'released' then
    return jsonb_build_object('ok', false, 'error', 'already_released');
  end if;

  insert into public.coin_ledger (user_id, delta, reason, ref_key, note)
  values (v_res.user_id, -v_res.amount, 'spend', p_ref_key, v_res.note)
  on conflict (reason, ref_key) do nothing;

  update public.coin_reservations
     set status = 'settled', settled_at = now()
   where id = v_res.id;

  select balance into v_balance from public.coin_accounts where user_id = v_res.user_id;
  return jsonb_build_object('ok', true, 'settled', true, 'balance', coalesce(v_balance, 0));
end $$;

/** Give the held coins back — a failed job must not cost the user anything. Idempotent. */
create or replace function public.coin_release(p_ref_key text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_res public.coin_reservations;
  v_balance bigint;
begin
  select * into v_res from public.coin_reservations where ref_key = p_ref_key for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'reservation_not_found');
  end if;
  if v_res.status <> 'held' then
    select balance into v_balance from public.coin_accounts where user_id = v_res.user_id;
    return jsonb_build_object('ok', true, 'released', false, 'status', v_res.status, 'balance', coalesce(v_balance, 0));
  end if;

  update public.coin_accounts
     set balance = balance + v_res.amount, updated_at = now()
   where user_id = v_res.user_id
   returning balance into v_balance;

  update public.coin_reservations
     set status = 'released', released_at = now()
   where id = v_res.id;

  return jsonb_build_object('ok', true, 'released', true, 'balance', v_balance);
end $$;

/** One-shot charge: hold and settle together, for a job that is already done. */
create or replace function public.coin_spend(p_user_id uuid, p_amount bigint, p_ref_key text, p_note text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_hold jsonb;
begin
  v_hold := public.coin_reserve(p_user_id, p_amount, p_ref_key, p_note);
  if (v_hold->>'ok')::boolean is not true then
    return v_hold;
  end if;
  return public.coin_settle(p_ref_key);
end $$;

revoke all on function public.coin_reserve(uuid, bigint, text, text) from public;
revoke all on function public.coin_settle(text) from public;
revoke all on function public.coin_release(text) from public;
grant execute on function public.coin_reserve(uuid, bigint, text, text) to service_role;
grant execute on function public.coin_settle(text) to service_role;
grant execute on function public.coin_release(text) to service_role;

commit;

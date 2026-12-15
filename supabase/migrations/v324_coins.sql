-- v324 — Coins: a separate money rail for AI usage, deliberately disconnected from course revenue.
--
-- Nothing here references orders, financial_ledger, refunds or the subscription activation RPC.
-- A coin top-up must never create an enrolment, a teacher share, a payout line or a revenue figure:
-- that is why the coin tables carry their own order row, their own ledger and their own statuses.
--
-- Balance is a cache; coin_ledger is the record. Every balance change is one ledger row, written by
-- the two functions below, so a retried callback or a double click cannot credit or debit twice:
--   coin_credit_from_payment() — one credit per provider transaction (unique idempotency key)
--   coin_spend()               — one debit per usage reference, refused when the balance is short

begin;

create table if not exists public.coin_packages (
  id           uuid primary key default gen_random_uuid(),
  name         text not null,
  coins        bigint not null check (coins > 0),
  price_egp    numeric(10,2) not null check (price_egp > 0),
  currency     text not null default 'EGP',
  audience     text not null default 'both' check (audience in ('teacher','student','both')),
  is_active    boolean not null default false,
  sort_order   integer not null default 0,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

create table if not exists public.coin_accounts (
  user_id     uuid primary key references public.users(id) on delete cascade,
  balance     bigint not null default 0 check (balance >= 0),
  updated_at  timestamptz not null default now()
);

create table if not exists public.coin_orders (
  id                uuid primary key default gen_random_uuid(),
  user_id           uuid not null references public.users(id) on delete cascade,
  package_id        uuid references public.coin_packages(id) on delete set null,
  -- Price and coin amount are snapshotted: a later package edit must not rewrite an open order.
  coins             bigint not null check (coins > 0),
  price_egp         numeric(10,2) not null check (price_egp >= 0),
  currency          text not null default 'EGP',
  provider          text not null default 'sandbox',   -- sandbox | manual | paymob | kashier
  provider_order_ref text,
  provider_txn_id   text,
  gateway_id        uuid,
  status            text not null default 'pending'
                    check (status in ('pending','awaiting_confirmation','paid','credited','failed','cancelled','refunded')),
  checkout_url      text,
  note              text,
  created_by        uuid,                              -- admin id for manual/grant orders
  paid_at           timestamptz,
  credited_at       timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

create index if not exists coin_orders_user_idx on public.coin_orders (user_id, created_at desc);
create index if not exists coin_orders_pending_idx on public.coin_orders (status, created_at) where status in ('pending','awaiting_confirmation');
create unique index if not exists coin_orders_provider_txn_uniq on public.coin_orders (provider, provider_txn_id) where provider_txn_id is not null;

create table if not exists public.coin_ledger (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references public.users(id) on delete cascade,
  delta         bigint not null check (delta <> 0),
  reason        text not null check (reason in ('purchase','admin_grant','spend','refund','adjustment')),
  coin_order_id uuid references public.coin_orders(id) on delete set null,
  admin_id      uuid references public.users(id) on delete set null,
  -- The idempotency handle: a purchase keyed by its order, a spend keyed by the produced item.
  ref_key       text not null,
  note          text,
  created_at    timestamptz not null default now()
);

create unique index if not exists coin_ledger_ref_uniq on public.coin_ledger (reason, ref_key);
create index if not exists coin_ledger_user_idx on public.coin_ledger (user_id, created_at desc);

-- Only the service role touches these; no client ever reads them directly.
alter table public.coin_packages enable row level security;
alter table public.coin_accounts enable row level security;
alter table public.coin_orders   enable row level security;
alter table public.coin_ledger   enable row level security;
revoke all on public.coin_packages, public.coin_accounts, public.coin_orders, public.coin_ledger from public, anon, authenticated;
grant select, insert, update, delete on public.coin_packages to service_role;
grant select, insert, update on public.coin_accounts to service_role;
grant select, insert, update on public.coin_orders to service_role;
grant select, insert on public.coin_ledger to service_role;

/**
 * Credit a paid coin order exactly once.
 * Returns {ok, credited, balance} — credited=false means this provider transaction was already applied.
 */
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

  v_ref := 'coin_order:' || v_order.id::text;

  insert into public.coin_ledger (user_id, delta, reason, coin_order_id, ref_key, note)
  values (v_order.user_id, v_order.coins, 'purchase', v_order.id, v_ref, coalesce(p_provider_txn_id, v_order.provider_txn_id))
  on conflict (reason, ref_key) do nothing;

  if not found then
    -- The ledger already holds this purchase: the order row is behind, not the money.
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
 * Debit coins for one billable action. p_ref_key is the produced item (or the request) so a retry
 * of the same action cannot charge twice. Refused when the balance is short — the caller decides
 * what that means; course-exam grading never calls this at all.
 */
create or replace function public.coin_spend(p_user_id uuid, p_amount bigint, p_ref_key text, p_note text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_balance bigint;
begin
  if p_amount is null or p_amount <= 0 then
    return jsonb_build_object('ok', false, 'error', 'bad_amount');
  end if;

  insert into public.coin_ledger (user_id, delta, reason, ref_key, note)
  values (p_user_id, -p_amount, 'spend', p_ref_key, p_note)
  on conflict (reason, ref_key) do nothing;

  if not found then
    select balance into v_balance from public.coin_accounts where user_id = p_user_id;
    return jsonb_build_object('ok', true, 'charged', false, 'balance', coalesce(v_balance, 0));
  end if;

  update public.coin_accounts
     set balance = balance - p_amount, updated_at = now()
   where user_id = p_user_id and balance >= p_amount
   returning balance into v_balance;

  if not found then
    -- Not enough: remove the ledger row we just wrote so the attempt leaves no trace.
    delete from public.coin_ledger where reason = 'spend' and ref_key = p_ref_key;
    select balance into v_balance from public.coin_accounts where user_id = p_user_id;
    return jsonb_build_object('ok', false, 'error', 'insufficient_balance', 'balance', coalesce(v_balance, 0));
  end if;

  return jsonb_build_object('ok', true, 'charged', true, 'balance', v_balance);
end $$;

/** Admin adjustment / gift: one ledger row, always with a reason, never negative balance. */
create or replace function public.coin_admin_adjust(p_user_id uuid, p_delta bigint, p_admin_id uuid, p_note text, p_ref_key text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_balance bigint;
  v_reason text := case when p_delta > 0 then 'admin_grant' else 'adjustment' end;
begin
  if p_delta = 0 then
    return jsonb_build_object('ok', false, 'error', 'bad_amount');
  end if;
  if coalesce(length(trim(p_note)), 0) < 3 then
    return jsonb_build_object('ok', false, 'error', 'note_required');
  end if;

  insert into public.coin_ledger (user_id, delta, reason, admin_id, ref_key, note)
  values (p_user_id, p_delta, v_reason, p_admin_id, p_ref_key, p_note)
  on conflict (reason, ref_key) do nothing;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'duplicate');
  end if;

  insert into public.coin_accounts (user_id, balance, updated_at)
  values (p_user_id, greatest(p_delta, 0), now())
  on conflict (user_id) do update set balance = public.coin_accounts.balance + p_delta, updated_at = now()
  returning balance into v_balance;

  if v_balance < 0 then
    raise exception 'coin balance would go negative for %', p_user_id;
  end if;

  return jsonb_build_object('ok', true, 'balance', v_balance);
end $$;

revoke all on function public.coin_credit_from_payment(uuid, text) from public;
revoke all on function public.coin_spend(uuid, bigint, text, text) from public;
revoke all on function public.coin_admin_adjust(uuid, bigint, uuid, text, text) from public;
grant execute on function public.coin_credit_from_payment(uuid, text) to service_role;
grant execute on function public.coin_spend(uuid, bigint, text, text) to service_role;
grant execute on function public.coin_admin_adjust(uuid, bigint, uuid, text, text) to service_role;

-- Test-only packages, deliberately NOT activated: nothing is visible to a user until an admin
-- publishes one, and these prices are placeholders for sandbox work, not a commercial decision.
insert into public.coin_packages (name, coins, price_egp, audience, is_active, sort_order)
values ('تجربة ١٠٠', 100, 10.00, 'both', false, 10),
       ('تجربة ١٠٠٠', 1000, 100.00, 'both', false, 20)
on conflict do nothing;

commit;

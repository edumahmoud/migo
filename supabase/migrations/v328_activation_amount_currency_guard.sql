-- PAY-01: the activation RPC trusted the amount and currency it was handed.
--
-- activate_subscription_after_payment wrote p_amount and p_currency straight into
-- payments, into subject_students.monthly_price, and used the amount as the gross
-- basis for the teacher/platform split — without ever comparing them to the order
-- row it had already loaded. A caller passing the wrong amount therefore changed
-- the enrollment price and the ledger arithmetic.
--
-- The original body is kept intact and renamed, so rollback is one rename. The
-- guard in front of it only checks that the amount is one of the order's own money
-- fields and that the currency matches the order.

begin;

alter function public.activate_subscription_after_payment(
  uuid, text, numeric, text, text, jsonb, uuid, integer, numeric, text, text
) rename to activate_subscription_after_payment_unguarded;

-- Only the guarded wrapper may call it; the wrapper is SECURITY DEFINER and runs as
-- the owner, so it keeps working without a grant to anyone else.
revoke all on function public.activate_subscription_after_payment_unguarded(
  uuid, text, numeric, text, text, jsonb, uuid, integer, numeric, text, text
) from public, anon, authenticated, service_role;

create or replace function public.activate_subscription_after_payment(
  p_order_id uuid,
  p_provider_payment_id text,
  p_amount numeric,
  p_currency text,
  p_status text,
  p_raw_payload jsonb,
  p_confirmed_by uuid default null,
  p_period_days integer default 30,
  p_actual_gateway_fee numeric default null,
  p_actual_fee_source text default null,
  p_fee_reason text default null
) returns jsonb
language plpgsql
security definer
as $function$
declare
  v_order record;
begin
  select o.amount, o.base_amount, o.grand_total, o.currency
    into v_order
  from public.orders o
  where o.id = p_order_id;

  if not found then
    return jsonb_build_object('success', false, 'error', 'ORDER_NOT_FOUND');
  end if;

  if p_amount is null or p_currency is null or btrim(p_currency) = '' then
    return jsonb_build_object('success', false, 'error', 'AMOUNT_OR_CURRENCY_MISSING');
  end if;

  -- The order's own money fields are the only acceptable amounts: the gateway
  -- reports grand_total (base plus fees), a manual activation reports amount.
  if round(p_amount, 2) <> round(coalesce(v_order.amount, -1), 2)
     and round(p_amount, 2) <> round(coalesce(v_order.base_amount, -1), 2)
     and round(p_amount, 2) <> round(coalesce(v_order.grand_total, -1), 2) then
    return jsonb_build_object(
      'success', false,
      'error', 'AMOUNT_MISMATCH',
      'expected', jsonb_build_array(v_order.amount, v_order.base_amount, v_order.grand_total),
      'received', p_amount
    );
  end if;

  if upper(btrim(p_currency)) <> upper(btrim(coalesce(v_order.currency, ''))) then
    return jsonb_build_object(
      'success', false,
      'error', 'CURRENCY_MISMATCH',
      'expected', v_order.currency,
      'received', p_currency
    );
  end if;

  return public.activate_subscription_after_payment_unguarded(
    p_order_id, p_provider_payment_id, p_amount, p_currency, p_status,
    p_raw_payload, p_confirmed_by, p_period_days, p_actual_gateway_fee,
    p_actual_fee_source, p_fee_reason
  );
end;
$function$;

revoke all on function public.activate_subscription_after_payment(
  uuid, text, numeric, text, text, jsonb, uuid, integer, numeric, text, text
) from public, anon, authenticated;
grant execute on function public.activate_subscription_after_payment(
  uuid, text, numeric, text, text, jsonb, uuid, integer, numeric, text, text
) to service_role;

comment on function public.activate_subscription_after_payment(
  uuid, text, numeric, text, text, jsonb, uuid, integer, numeric, text, text
) is 'Guarded activation: the amount must match one of the order money fields and the currency must match the order, then the original body runs.';

commit;

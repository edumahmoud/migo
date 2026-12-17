-- Rollback for v328: drop the guard, put the original function back under its name.

begin;

drop function if exists public.activate_subscription_after_payment(
  uuid, text, numeric, text, text, jsonb, uuid, integer, numeric, text, text
);

alter function public.activate_subscription_after_payment_unguarded(
  uuid, text, numeric, text, text, jsonb, uuid, integer, numeric, text, text
) rename to activate_subscription_after_payment;

revoke all on function public.activate_subscription_after_payment(
  uuid, text, numeric, text, text, jsonb, uuid, integer, numeric, text, text
) from public, anon, authenticated;
grant execute on function public.activate_subscription_after_payment(
  uuid, text, numeric, text, text, jsonb, uuid, integer, numeric, text, text
) to service_role;

commit;

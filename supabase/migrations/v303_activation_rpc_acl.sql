-- v303 - close activate_subscription_after_payment to anon and authenticated.
--
-- APPLIED 2026-12-13 to project tuoxwggvafuuabugdduh.
--
-- The function's ACL was NULL, which in Postgres means the default: EXECUTE to
-- PUBLIC. Through PostgREST that exposes a SECURITY DEFINER function on the paid
-- path to anyone holding the anon key, or to any signed-in user, whether or not
-- the app ever calls it that way.
--
-- Every caller in the app is server-side and uses the service-role client
-- (src/lib/supabase-server.ts): payment/webhook, payment/redirect-confirm,
-- student/orders, student/orders/verify-after-redirect,
-- cron/reconcile-pending-orders, teacher/subscriptions/activate and
-- agent/subscriptions/activate. No browser-side code calls this RPC.
--
-- The grant to service_role is not optional: revoking from PUBLIC also removes
-- the EXECUTE that service_role inherited through PUBLIC.

revoke all on function public.activate_subscription_after_payment(uuid,text,numeric,text,text,jsonb,uuid,integer,numeric,text,text) from public, anon, authenticated;

grant execute on function public.activate_subscription_after_payment(uuid,text,numeric,text,text,jsonb,uuid,integer,numeric,text,text) to service_role;

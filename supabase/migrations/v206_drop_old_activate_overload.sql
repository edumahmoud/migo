-- v206: remove the legacy 7-argument overload of activate_subscription_after_payment.
-- v116 added an 8-argument version (p_period_days DEFAULT 30) without dropping the 7-argument one.
-- A call that passes only the 7 named arguments (webhook, redirect-confirm, verify-after-redirect,
-- reconcile cron) then fails with "Could not choose a best candidate function", so every gateway
-- payment fell into the code fallback (no real transaction id on receipts, ledger written by app code).
-- The 8-argument version is a superset: calls without p_period_days now resolve to it (default 30).
-- No data is touched. Same grants (service_role only) already exist on the 8-argument version.
DROP FUNCTION IF EXISTS public.activate_subscription_after_payment(uuid, text, numeric, text, text, jsonb, uuid);

-- v299 — post the gateway fee the provider actually charged.
--
-- APPLIED 2026-12-12 to project tuoxwggvafuuabugdduh (org meeza, "AttenDo") through
-- the Supabase SQL editor. Verified afterwards: 10 arguments on
-- activate_subscription_after_payment, gateway_fee_source present in the body and in
-- the ledger INSERT, and the CHECK constraint in place.
--
-- Why the patch is written this way: the live function is ahead of the migration
-- files (v269 paid-order guard, v270 order lock, plan_duration_days snapshot), so it
-- is patched from its own pg_get_functiondef output instead of being replaced by a
-- copy from the repository. Nothing that production added is lost.
--
-- What it does: activate_subscription_after_payment takes an optional actual fee and
-- its source. When both are supplied and sane (0 <= fee <= gross), that fee replaces
-- the configured order_fees snapshot, and the v209 split then divides it between
-- teacher and platform exactly as before. Without them every caller behaves as
-- today. An invalid fee is ignored rather than aborting the payment, so a student
-- who paid never loses access over a fee figure.
--
-- financial_ledger stays one row per payment, written once, with the fee it was
-- posted with; gateway_fee_source records where that fee came from.

alter table public.financial_ledger add column if not exists gateway_fee_source text;

do $x$ declare d text; n text; begin
  d := pg_get_functiondef('public.activate_subscription_after_payment(uuid,text,numeric,text,text,jsonb,uuid,integer)'::regprocedure);
  n := replace(d,'p_period_days integer DEFAULT 30)','p_period_days integer DEFAULT 30, p_actual_gateway_fee numeric DEFAULT NULL, p_actual_fee_source text DEFAULT NULL)');
  n := replace(n,'IF v_gw_total > 0 THEN','IF p_actual_gateway_fee IS NOT NULL AND p_actual_fee_source IN (''kashier_trx'', ''paymob_inquiry'') AND p_actual_gateway_fee >= 0 AND p_actual_gateway_fee <= COALESCE(v_order.grand_total, v_order.amount) THEN v_gw_total := ROUND(p_actual_gateway_fee, 2); END IF; IF v_gw_total > 0 THEN');
  n := replace(n,'gateway_fee_mode','gateway_fee_mode, gateway_fee_source');
  n := replace(n,'CASE WHEN v_gw_total > 0 THEN ''deducted'' ELSE NULL END','CASE WHEN v_gw_total > 0 THEN ''deducted'' ELSE NULL END, CASE WHEN p_actual_gateway_fee IS NOT NULL THEN p_actual_fee_source WHEN v_gw_total > 0 THEN ''configured'' ELSE NULL END');
  if n = d then raise exception 'v299: nothing to patch'; end if;
  execute 'DROP FUNCTION public.activate_subscription_after_payment(uuid,text,numeric,text,text,jsonb,uuid,integer)';
  execute n;
end $x$;

alter table public.financial_ledger drop constraint if exists financial_ledger_gateway_fee_source_check;
alter table public.financial_ledger add constraint financial_ledger_gateway_fee_source_check
  check (gateway_fee_source is null or gateway_fee_source in ('kashier_trx','paymob_inquiry','configured'));

comment on column public.financial_ledger.gateway_fee_source is
  'Where gateway_fee came from: kashier_trx or paymob_inquiry (the provider reported it), configured (our own snapshot), null when no fee applied.';

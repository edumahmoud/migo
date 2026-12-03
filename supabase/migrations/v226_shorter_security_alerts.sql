-- v226: shorter, simpler signup security alerts
--
-- Owner feedback on the v225 wording: the alerts were too long. All three
-- signup alerts now open with the same plain line, then one or two short
-- lines: what the system did automatically and whether the admin needs to
-- act. Only the account count is kept as a number.
--
-- Rollback: see v226_shorter_security_alerts_rollback.sql

CREATE OR REPLACE FUNCTION public.signup_burst_watch()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_recent integer;
BEGIN
  SELECT count(*) INTO v_recent FROM auth.users
  WHERE created_at > now() - interval '10 minutes';
  IF v_recent >= 40 THEN
    -- Engage (or extend) the global signup lock for 30 minutes.
    UPDATE public.signup_guard
    SET locked_until = greatest(coalesce(locked_until, now()), now() + interval '30 minutes'),
        lock_reason = 'signup_burst',
        updated_at = now()
    WHERE id = 1;
    PERFORM public.ops_alert_should_send(
      'signup_burst_lock',
      'security',
      'هناك محاولة تسجيل حسابات بطريقة غير شرعية (' || v_recent || ' حساب خلال 10 دقائق). أوقف النظام التسجيل تلقائياً لمدة 30 دقيقة. لا حاجة لأي إجراء منك، والقفل ينتهي تلقائياً.'
    );
  ELSIF v_recent >= 15 THEN
    -- Alert only at the lower threshold.
    PERFORM public.ops_alert_should_send(
      'signup_burst',
      'security',
      'هناك محاولة تسجيل حسابات بطريقة غير شرعية (' || v_recent || ' حساب خلال 10 دقائق). النظام يراقب فقط حالياً، وسيوقف التسجيل تلقائياً إذا زاد العدد. لا حاجة لأي إجراء منك الآن.'
    );
  END IF;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RETURN NEW;
END;
$$;

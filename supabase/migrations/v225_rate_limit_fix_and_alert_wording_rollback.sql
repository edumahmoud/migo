-- Rollback for v225_rate_limit_fix_and_alert_wording.sql
--
-- Restores the pre-v225 function bodies exactly as they were. Note: the
-- pre-v225 check_rate_limit was broken against the live rate_limits table
-- (it targeted columns that do not exist), so rolling back re-breaks the
-- distributed counter and returns the app to the in-memory fallback.

CREATE OR REPLACE FUNCTION public.check_rate_limit(
  p_key       text,
  p_max       integer,
  p_window_ms integer
)
RETURNS TABLE(allowed boolean, remaining integer, retry_after_ms integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_now    timestamptz := now();
  v_window interval    := make_interval(secs => p_window_ms / 1000.0);
  v_count  integer;
  v_reset  timestamptz;
BEGIN
  INSERT INTO public.rate_limits AS rl (key, count, reset_at)
  VALUES (p_key, 1, v_now + v_window)
  ON CONFLICT (key) DO UPDATE
    SET count    = CASE WHEN v_now > rl.reset_at THEN 1 ELSE rl.count + 1 END,
        reset_at = CASE WHEN v_now > rl.reset_at THEN v_now + v_window ELSE rl.reset_at END
  RETURNING count, reset_at INTO v_count, v_reset;

  allowed        := v_count <= p_max;
  remaining      := greatest(0, p_max - v_count);
  retry_after_ms := CASE
                      WHEN v_count <= p_max THEN 0
                      ELSE greatest(0, floor(extract(epoch from (v_reset - v_now)) * 1000))::integer
                    END;
  RETURN NEXT;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.check_rate_limit(text, integer, integer) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_rate_limit(text, integer, integer) TO service_role;

CREATE OR REPLACE FUNCTION public.cleanup_expired_rate_limits()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  DELETE FROM public.rate_limits WHERE window_start < now() - interval '15 minutes';
END;
$$;

REVOKE EXECUTE ON FUNCTION public.cleanup_expired_rate_limits() FROM public, anon, authenticated;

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
    UPDATE public.signup_guard
    SET locked_until = greatest(coalesce(locked_until, now()), now() + interval '30 minutes'),
        lock_reason = 'signup_burst',
        updated_at = now()
    WHERE id = 1;
    PERFORM public.ops_alert_should_send(
      'signup_burst_lock',
      'security',
      'هجوم إنشاء حسابات: ' || v_recent || ' حساب خلال 10 دقائق. تم إيقاف التسجيل مؤقتاً لمدة 30 دقيقة.'
    );
  ELSIF v_recent >= 15 THEN
    PERFORM public.ops_alert_should_send(
      'signup_burst',
      'security',
      'محاولات إنشاء حسابات متسارعة: ' || v_recent || ' حساب خلال 10 دقائق.'
    );
  END IF;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RETURN NEW;
END;
$$;

-- v225: fix the distributed rate limiter + clearer security alert wording
--
-- Two live problems found during the end-to-end security sweep:
--
-- 1) check_rate_limit() never worked against the live rate_limits table.
--    The live table (id, key, window_start, request_count, created_at,
--    updated_at) predates migration 20261121194500, whose
--    `create table if not exists` skipped it, so the function inserts into
--    columns (count, reset_at) that do not exist. Every call raised 42703,
--    checkRateLimitDistributed swallowed it and silently fell back to the
--    per-instance in-memory limiter — counters were never shared across
--    serverless instances and reset on every cold start. The table is
--    empty (nothing ever landed), so no data is touched: the function is
--    rewritten to the live table shape (one row per key+window_start).
--
-- 2) cleanup_expired_rate_limits() deletes every row older than 15
--    minutes, which would erase any hourly window mid-flight once the
--    counter works. Nothing schedules it today; fixed to 1 day so it is
--    safe if ever scheduled.
--
-- 3) The three signup security alerts (locked attempt, burst warning,
--    burst lock) said only "(هجوم محتمل)"-style fragments. They now say
--    what happened (with the count and window), what the system did
--    automatically, and what the admin should do.
--
-- Rollback: see v225_rate_limit_fix_and_alert_wording_rollback.sql

-- 1) check_rate_limit against the real table shape.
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
  v_ws     timestamptz;
  v_count  integer;
BEGIN
  -- Latest window row for this key, locked against concurrent increments.
  SELECT rl.window_start, rl.request_count
    INTO v_ws, v_count
  FROM public.rate_limits rl
  WHERE rl.key = p_key
  ORDER BY rl.window_start DESC
  LIMIT 1
  FOR UPDATE;

  IF v_ws IS NULL OR v_ws + v_window <= v_now THEN
    -- No active window: start a new one. The (key, window_start) unique
    -- index makes a same-instant race fall into the conflict branch.
    INSERT INTO public.rate_limits (key, window_start, request_count)
    VALUES (p_key, v_now, 1)
    ON CONFLICT (key, window_start) DO UPDATE
      SET request_count = public.rate_limits.request_count + 1,
          updated_at = now()
    RETURNING window_start, request_count INTO v_ws, v_count;
  ELSE
    UPDATE public.rate_limits
    SET request_count = request_count + 1,
        updated_at = now()
    WHERE key = p_key AND window_start = v_ws
    RETURNING request_count INTO v_count;
  END IF;

  allowed        := v_count <= p_max;
  remaining      := greatest(0, p_max - v_count);
  retry_after_ms := CASE
                      WHEN v_count <= p_max THEN 0
                      ELSE greatest(0, floor(extract(epoch from (v_ws + v_window - v_now)) * 1000))::integer
                    END;
  RETURN NEXT;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.check_rate_limit(text, integer, integer) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_rate_limit(text, integer, integer) TO service_role;

-- 2) Housekeeping keeps rows for a day instead of wiping windows mid-flight.
CREATE OR REPLACE FUNCTION public.cleanup_expired_rate_limits()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  DELETE FROM public.rate_limits WHERE window_start < now() - interval '1 day';
END;
$$;

REVOKE EXECUTE ON FUNCTION public.cleanup_expired_rate_limits() FROM public, anon, authenticated;

-- 3) Plain-language signup security alerts: what happened, what the system
--    did, what the admin should do.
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
      'رصد النظام ' || v_recent || ' حساباً جديداً خلال 10 دقائق (الحد: 40)، فأوقف تسجيل الحسابات الجديدة تلقائياً لمدة 30 دقيقة وستُرفض أي محاولة تسجيل خلالها. ينتهي القفل تلقائياً، ويمكن إلغاؤه قبل ذلك إذا كانت الزيادة متوقعة (مثل تسجيل جماعي لطلاب).'
    );
  ELSIF v_recent >= 15 THEN
    -- Alert only at the lower threshold.
    PERFORM public.ops_alert_should_send(
      'signup_burst',
      'security',
      'رصد النظام ' || v_recent || ' حساباً جديداً خلال 10 دقائق (حد التنبيه: 15). لم يتخذ النظام أي إجراء تلقائي بعد؛ إذا وصل العدد إلى 40 خلال 10 دقائق سيوقف التسجيل الجديد تلقائياً لمدة 30 دقيقة. راجع قائمة الحسابات الجديدة: إن كانت لطلاب حقيقيين فلا حاجة لأي إجراء.'
    );
  END IF;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RETURN NEW;
END;
$$;

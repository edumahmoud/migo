-- Rollback for v226_shorter_security_alerts.sql: restores the v225 texts.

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
      'رصد النظام ' || v_recent || ' حساباً جديداً خلال 10 دقائق (الحد: 40)، فأوقف تسجيل الحسابات الجديدة تلقائياً لمدة 30 دقيقة وستُرفض أي محاولة تسجيل خلالها. ينتهي القفل تلقائياً، ويمكن إلغاؤه قبل ذلك إذا كانت الزيادة متوقعة (مثل تسجيل جماعي لطلاب).'
    );
  ELSIF v_recent >= 15 THEN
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

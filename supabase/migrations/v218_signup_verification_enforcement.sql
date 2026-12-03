-- v218: signup verification enforcement
--
-- Why: accounts created by calling the Supabase Auth signup endpoint
-- directly (bypassing the app UI) received account_status='active'
-- because handle_new_user() only put UI signups (metadata
-- self_registered=true) into 'pending_verification'. Those accounts
-- could immediately create orders and pay without any phone/Telegram
-- verification.
--
-- Fix (defense in depth):
--   1. handle_new_user(): a student signup that is NOT self_registered
--      and NOT marked trusted_created (server-side agent/teacher
--      registration) now lands in 'pending_verification' and must verify
--      a phone number before requireEligibleStudent lets it buy/enroll.
--   2. Signup-burst watch: a trigger records an ops_alerts row when
--      >= 15 accounts are created within 10 minutes (the
--      /api/cron/signup-burst-check endpoint, called by the uptime
--      workflow, delivers the alert to the superadmin).
--
-- Rollback: see v218_signup_verification_enforcement_rollback.sql

-- 1) Harden handle_new_user (same body as v73/v134b, only the status
--    decision for non-self-registered students changes).
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER AS $$
DECLARE
  user_count integer;
  insert_role text;
  user_name text;
  is_self_registered boolean;
  is_trusted_created boolean;
  new_account_status text;
  user_phone text;
BEGIN
  user_name := COALESCE(NEW.raw_user_meta_data->>'name', split_part(NEW.email, '@', 1));
  is_self_registered := COALESCE((NEW.raw_user_meta_data->>'self_registered')::boolean, false);
  is_trusted_created := COALESCE((NEW.raw_user_meta_data->>'trusted_created')::boolean, false);
  user_phone := NEW.raw_user_meta_data->>'phone';

  SELECT COUNT(*) INTO user_count FROM public.users;

  IF user_count = 0 THEN
    insert_role := 'superadmin';
    new_account_status := 'active';
  ELSE
    insert_role := COALESCE(NEW.raw_user_meta_data->>'role', 'student');
    IF insert_role = 'student' THEN
      IF is_self_registered AND user_phone IS NOT NULL AND user_phone != '' THEN
        -- App UI signup with a phone number: verify it via Telegram first.
        new_account_status := 'pending_verification';
      ELSIF is_self_registered THEN
        new_account_status := 'pending';
      ELSIF is_trusted_created THEN
        -- Created server-side by a registration agent / teacher: trusted.
        new_account_status := 'active';
      ELSE
        -- v218: any other student signup (e.g. direct Auth API calls)
        -- must verify a phone number before buying or enrolling.
        new_account_status := 'pending_verification';
      END IF;
    ELSE
      new_account_status := 'active';
    END IF;
  END IF;

  BEGIN
    INSERT INTO public.users (id, email, name, role, account_status, phone)
    VALUES (NEW.id, NEW.email, user_name, insert_role, new_account_status, user_phone);
    RETURN NEW;
  EXCEPTION
    WHEN check_violation THEN
      IF insert_role = 'superadmin' THEN
        INSERT INTO public.users (id, email, name, role, account_status, phone)
        VALUES (NEW.id, NEW.email, user_name, 'admin', 'active', user_phone);
      ELSE
        INSERT INTO public.users (id, email, name, role, account_status, phone)
        VALUES (NEW.id, NEW.email, user_name, 'student',
                CASE WHEN new_account_status = 'pending_verification' THEN 'pending' ELSE new_account_status END,
                user_phone);
      END IF;
      RETURN NEW;
    WHEN unique_violation THEN
      RETURN NEW;
  END;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

-- 2) Signup-burst watch: record an ops alert on suspicious signup velocity.
--    Never blocks the signup itself.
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
  IF v_recent >= 15 THEN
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

DROP TRIGGER IF EXISTS trg_signup_burst_watch ON auth.users;
CREATE TRIGGER trg_signup_burst_watch
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.signup_burst_watch();

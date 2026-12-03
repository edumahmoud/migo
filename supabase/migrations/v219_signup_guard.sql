-- v219: server-side signup guard
--
-- Why: public direct signup through Supabase Auth allowed scripted
-- mass account creation. The app now routes signup exclusively through
-- POST /api/auth/register (server endpoint with per-IP limits, a
-- disposable-domain blocklist and a phone cap), and the dashboard email
-- provider toggle "Allow new users to sign up" is switched OFF. This
-- migration is the database half of the guard:
--
--   1. signup_guard: a single-row table holding an optional global
--      signup lock (circuit breaker). Readable/writable only by the
--      service role (RLS on, no policies for anon/authenticated).
--   2. signup_burst_watch(): keeps the v218 alert at >= 15 accounts in
--      10 minutes, and additionally ENGAGES a 30-minute lock at >= 40
--      accounts in 10 minutes (a classroom registering together must not
--      lock the platform; a scripted burst is far faster). The lock
--      extends an active one, expires on its own, and the superadmin can
--      clear it any time via /api/admin/signup-guard.
--   3. handle_new_user(): while the lock is engaged, any student signup
--      that is not trusted_created (server-side agent/teacher
--      registration) is rejected outright, so even a path that bypasses
--      the app endpoint cannot create accounts during an attack.
--      Also closes a bypass: a self_registered signup WITHOUT a phone
--      number previously landed in 'pending' (allowed to buy); it now
--      lands in 'pending_verification' like every other untrusted
--      signup.
--
-- Rollback: see v219_signup_guard_rollback.sql

-- 1) Signup guard (circuit breaker state).
CREATE TABLE IF NOT EXISTS public.signup_guard (
  id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  locked_until timestamptz,
  lock_reason text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.signup_guard (id) VALUES (1)
ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.signup_guard ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.signup_guard FROM anon, authenticated;
-- No policies: only the service role (RLS bypass) can read or write it.

-- 2) Burst watch now engages the lock in addition to alerting.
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
      'هجوم إنشاء حسابات: ' || v_recent || ' حساب خلال 10 دقائق. تم إيقاف التسجيل مؤقتاً لمدة 30 دقيقة.'
    );
  ELSIF v_recent >= 15 THEN
    -- v218 behavior, unchanged: alert only at the lower threshold.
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

-- 3) handle_new_user: honor the lock + close the no-phone bypass.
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
  v_locked_until timestamptz;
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
      -- Circuit breaker: while the signup lock is engaged, reject any
      -- student signup that did not come from a trusted server flow.
      IF NOT is_trusted_created THEN
        SELECT locked_until INTO v_locked_until FROM public.signup_guard WHERE id = 1;
        IF v_locked_until IS NOT NULL AND v_locked_until > now() THEN
          RAISE EXCEPTION 'signup_temporarily_locked' USING ERRCODE = 'P0001';
        END IF;
      END IF;
      IF is_trusted_created THEN
        -- Created server-side by a registration agent / teacher: trusted.
        new_account_status := 'active';
      ELSE
        -- Every untrusted student signup (app endpoint, direct Auth API,
        -- OAuth) must verify a phone number before buying or enrolling.
        -- v219: a self_registered signup without a phone no longer slips
        -- into 'pending' (which could buy without any verification).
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

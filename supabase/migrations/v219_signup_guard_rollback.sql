-- Rollback for v219_signup_guard.sql
-- Restores the v218 versions of handle_new_user() and
-- signup_burst_watch() and drops the signup_guard table.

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
        new_account_status := 'pending_verification';
      ELSIF is_self_registered THEN
        new_account_status := 'pending';
      ELSIF is_trusted_created THEN
        new_account_status := 'active';
      ELSE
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

DROP TABLE IF EXISTS public.signup_guard;

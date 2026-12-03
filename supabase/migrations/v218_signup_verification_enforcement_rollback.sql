-- Rollback for v218_signup_verification_enforcement.sql
-- Restores the v73/v134b handle_new_user behavior (non-self-registered
-- student signups become 'active') and removes the burst watch.

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER AS $$
DECLARE
  user_count integer;
  insert_role text;
  user_name text;
  is_self_registered boolean;
  new_account_status text;
  user_phone text;
BEGIN
  user_name := COALESCE(NEW.raw_user_meta_data->>'name', split_part(NEW.email, '@', 1));
  is_self_registered := COALESCE((NEW.raw_user_meta_data->>'self_registered')::boolean, false);
  user_phone := NEW.raw_user_meta_data->>'phone';

  SELECT COUNT(*) INTO user_count FROM public.users;

  IF user_count = 0 THEN
    insert_role := 'superadmin';
    new_account_status := 'active';
  ELSE
    insert_role := COALESCE(NEW.raw_user_meta_data->>'role', 'student');
    IF insert_role = 'student' AND is_self_registered AND user_phone IS NOT NULL AND user_phone != '' THEN
      new_account_status := 'pending_verification';
    ELSIF insert_role = 'student' AND is_self_registered THEN
      new_account_status := 'pending';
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

DROP TRIGGER IF EXISTS trg_signup_burst_watch ON auth.users;
DROP FUNCTION IF EXISTS public.signup_burst_watch();

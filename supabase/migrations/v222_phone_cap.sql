-- v222: one account per phone number (Mahmoud's decision, was: at most 2,
-- enforced route-side only since PR #300).
--
-- Adds the same gate at the database level: handle_new_user now rejects
-- ANY new auth user whose phone number is already attached to an existing
-- account, no matter which path created it (app endpoint, direct Auth API,
-- OAuth, or server-side agent/teacher creation). The app route's own
-- friendlier 409 check stays in place and fires first for normal signups.
--
-- Existing accounts that already share a number are NOT touched (checked:
-- none exist in production at migration time).
--
-- Rollback: see v222_phone_cap_rollback.sql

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

  -- v222: one account per phone number across ALL creation paths (app
  -- endpoint, direct Auth API, OAuth, server-side agent creation). Raising
  -- here rolls back the auth.users insert, so the signup fails cleanly.
  -- Phone formatting is normalized before comparing (spaces/dashes).
  IF user_phone IS NOT NULL
     AND regexp_replace(user_phone, '[\s-]', '', 'g') != ''
     AND EXISTS (
       SELECT 1 FROM public.users u
       WHERE regexp_replace(COALESCE(u.phone, ''), '[\s-]', '', 'g')
             = regexp_replace(user_phone, '[\s-]', '', 'g')
     ) THEN
    RAISE EXCEPTION 'phone_already_in_use' USING ERRCODE = 'P0001';
  END IF;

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

-- v227: a phone number is bound to an account only after its Telegram code
-- is verified (Mahmoud's request, 2026-12-03).
--
-- Before this migration:
--   1. handle_new_user copied the signup phone into public.users immediately
--      (unverified), reserving the number before any proof of ownership.
--   2. The "Users can update own profile" RLS policy covers ALL columns, so
--      any authenticated client could UPDATE public.users SET phone/=
--      phone_verified directly over PostgREST — no code, no server.
--
-- After:
--   1. Self-registered (untrusted) signups get phone = NULL in public.users;
--      the number waits in auth user_metadata + the otp_codes session row,
--      and verify-otp writes it only after the code matches. Trusted
--      server-created accounts (agents/teachers by admin) keep the old
--      behavior — an admin is the verifying party there.
--   2. A BEFORE INSERT OR UPDATE trigger rejects any direct client write to
--      the phone columns. Server routes use the service role and are
--      unaffected; Postgres column privileges cannot subtract from a
--      table-level UPDATE grant, so a trigger is the enforceable gate.
--
-- Rollback: see v227_phone_binding_hardening_rollback.sql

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
      IF NOT is_trusted_created THEN
        SELECT locked_until INTO v_locked_until FROM public.signup_guard WHERE id = 1;
        IF v_locked_until IS NOT NULL AND v_locked_until > now() THEN
          RAISE EXCEPTION 'signup_temporarily_locked' USING ERRCODE = 'P0001';
        END IF;
      END IF;
      IF is_trusted_created THEN
        new_account_status := 'active';
      ELSE
        new_account_status := 'pending_verification';
      END IF;
    ELSE
      new_account_status := 'active';
    END IF;
  END IF;

  -- v227: only trusted server-created accounts keep their phone on the
  -- profile. Self-registered accounts get NULL until verify-otp binds the
  -- number after the Telegram code is proven.
  IF NOT is_trusted_created THEN
    user_phone := NULL;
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

-- Columns used by the verified-binding path (verify-otp writes
-- phone_confirmed_at; the guard below watches both).
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS phone_confirmed_at timestamptz;
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS phone_change_token text;

-- Client-side writes to the phone columns are never legitimate: every write
-- goes through server routes using the service role. Reject the rest.
CREATE OR REPLACE FUNCTION public.users_phone_guard()
RETURNS TRIGGER AS $$
DECLARE
  req_role text := current_setting('role', true);
BEGIN
  IF req_role IN ('anon', 'authenticated') THEN
    IF TG_OP = 'INSERT' AND (
      NEW.phone IS NOT NULL OR
      COALESCE(NEW.phone_verified, false) <> false OR
      NEW.phone_confirmed_at IS NOT NULL OR
      NEW.phone_change_token IS NOT NULL
    ) THEN
      RAISE EXCEPTION 'phone_columns_are_server_managed' USING ERRCODE = 'P0001';
    END IF;
    IF TG_OP = 'UPDATE' AND (
      NEW.phone IS DISTINCT FROM OLD.phone OR
      NEW.phone_verified IS DISTINCT FROM OLD.phone_verified OR
      NEW.phone_confirmed_at IS DISTINCT FROM OLD.phone_confirmed_at OR
      NEW.phone_change_token IS DISTINCT FROM OLD.phone_change_token
    ) THEN
      RAISE EXCEPTION 'phone_columns_are_server_managed' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS users_phone_guard ON public.users;
CREATE TRIGGER users_phone_guard
  BEFORE INSERT OR UPDATE ON public.users
  FOR EACH ROW EXECUTE FUNCTION public.users_phone_guard();

-- ⚠ SUPERSEDED IN PART BY v273 — do not replay this file on a database that has v273.
--
-- Section 4 below (device_claim) counts a device_accounts row on every session check and,
-- in 'log' mode, moves device_registry.owner_id to the account that just signed in. Both
-- were fixed in v273_device_claim_check_only.sql.
--
-- IF YOU RUN THIS FILE AFTER v273, THE BUG COMES BACK, SILENTLY: device_accounts.uses
-- climbs on every session check until the v162 unusual_device rule (own_uses <= 1) can
-- never fire again, and device_owner_mismatch starts naming the real owner instead of the
-- second account. Nothing errors. Run v273_device_claim_check_only.sql again afterwards.
--
-- v272: a real session record per Supabase session, and one active session per account.
--
-- Why: nothing enforced anything. `user_sessions` was written by the client and
-- `validateSession()` returned true unconditionally (src/lib/session-tracker.ts),
-- so an account could be open on any number of devices at once and nobody — not
-- the student, not the admin — could see where it was open.
--
-- A Supabase access token already carries `session_id`, so a session can be named
-- without inventing anything: the server records that id, marks one row as the
-- active session, and can answer "is this request coming from the session the
-- account is currently open on?".
--
-- Nothing is enforced yet: session_policy.enforcement starts at 'log'. In that
-- mode the second session is recorded but never refused — the server only logs
-- what it *would* have done, so the rule can be watched on real traffic before it
-- starts locking anyone out.
--
-- Rollback: supabase/rollbacks/v272_session_identity_down.sql

-- ── 1. The session identity columns ─────────────────────────────────────────
ALTER TABLE public.user_sessions ADD COLUMN IF NOT EXISTS supabase_session_id text;
ALTER TABLE public.user_sessions ADD COLUMN IF NOT EXISTS device_id text;
ALTER TABLE public.user_sessions ADD COLUMN IF NOT EXISTS label text;
ALTER TABLE public.user_sessions ADD COLUMN IF NOT EXISTS user_agent text;
ALTER TABLE public.user_sessions ADD COLUMN IF NOT EXISTS revoked_at timestamptz;
ALTER TABLE public.user_sessions ADD COLUMN IF NOT EXISTS revoked_reason text;

-- One row per Supabase session, whoever writes it.
CREATE UNIQUE INDEX IF NOT EXISTS uq_user_sessions_supabase_session
  ON public.user_sessions(supabase_session_id)
  WHERE supabase_session_id IS NOT NULL;

-- Finding the account's current session is a single-row lookup.
CREATE INDEX IF NOT EXISTS idx_user_sessions_active_user
  ON public.user_sessions(user_id, last_activity DESC)
  WHERE is_active;

COMMENT ON COLUMN public.user_sessions.supabase_session_id IS
  'The `session_id` claim of the Supabase access token behind this row. NULL on rows written by the retired client tracker.';

-- ── 2. The policy row ───────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.session_policy (
  id                  boolean PRIMARY KEY DEFAULT true CHECK (id),
  -- 'off'     no checks at all
  -- 'log'     record the conflict and log it, never refuse (the default)
  -- 'enforce' refuse the second session
  enforcement         text NOT NULL DEFAULT 'log' CHECK (enforcement IN ('off','log','enforce')),
  max_active_sessions integer NOT NULL DEFAULT 1 CHECK (max_active_sessions BETWEEN 1 AND 10),
  -- An active session with no activity for this long is considered abandoned, and
  -- a new sign-in may take it over instead of being refused.
  stale_after_minutes integer NOT NULL DEFAULT 60 CHECK (stale_after_minutes BETWEEN 5 AND 10080),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  updated_by          uuid
);
INSERT INTO public.session_policy (id) VALUES (true) ON CONFLICT (id) DO NOTHING;
ALTER TABLE public.session_policy ENABLE ROW LEVEL SECURITY;
-- No policies: only the service role (server routes) reads or writes it.

-- ── 3. Register / touch / end ───────────────────────────────────────────────
-- Every function here fails open in the caller, never here: the caller treats a
-- database error as "no opinion" and lets the request through.
CREATE OR REPLACE FUNCTION public.session_register(
  p_user    uuid,
  p_session text,
  p_device  text DEFAULT NULL,
  p_label   text DEFAULT NULL,
  p_ua      text DEFAULT NULL,
  p_ip      text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_policy        session_policy;
  v_active_count  integer;
  v_active        user_sessions;
  v_same_device   boolean;
  v_stale         boolean;
  v_outcome       text;
BEGIN
  IF p_user IS NULL OR p_session IS NULL OR p_session = '' THEN
    RETURN jsonb_build_object('outcome', 'invalid');
  END IF;

  -- Two logins racing must not both become "the" session.
  PERFORM pg_advisory_xact_lock(hashtext('session_register:' || p_user::text));

  SELECT * INTO v_policy FROM session_policy WHERE id;

  -- This exact session already has a row: a refresh, a second tab, or the same
  -- device coming back. Nothing changes but the activity stamp.
  UPDATE user_sessions
     SET last_activity = now(),
         device_id     = coalesce(device_id, p_device),
         label         = coalesce(label, p_label),
         user_agent    = coalesce(user_agent, p_ua)
   WHERE supabase_session_id = p_session
     AND user_id = p_user
   RETURNING * INTO v_active;
  IF FOUND THEN
    IF v_active.is_active AND v_active.revoked_at IS NULL THEN
      RETURN jsonb_build_object(
        'outcome', 'same',
        'session_id', v_active.supabase_session_id,
        'device_id', v_active.device_id,
        'is_active', true
      );
    END IF;

    -- A session that was ended (sign-out, or the student ended it from the devices
    -- screen) must not come back to life because its token is still inside its
    -- lifetime. That is a different answer from "this is the session".
    --
    -- A conflict marker is not an ending: it records that this device was the
    -- second one while the account was open elsewhere. Once the other device signs
    -- out, this device must be able to become the active one on its next request —
    -- otherwise it stays shut out for ever and only a fresh sign-in helps. The
    -- marker is dropped and the session is evaluated like a new one below.
    IF coalesce(v_active.revoked_reason, '') <> 'conflict-log-only' THEN
      RETURN jsonb_build_object(
        'outcome', 'revoked',
        'session_id', v_active.supabase_session_id,
        'device_id', v_active.device_id,
        'is_active', false
      );
    END IF;
    DELETE FROM user_sessions WHERE id = v_active.id;
  END IF;

  SELECT count(*) INTO v_active_count
    FROM user_sessions
   WHERE user_id = p_user AND is_active AND revoked_at IS NULL;

  SELECT * INTO v_active
    FROM user_sessions
   WHERE user_id = p_user AND is_active AND revoked_at IS NULL
   ORDER BY last_activity DESC
   LIMIT 1;

  IF v_active.id IS NULL THEN
    INSERT INTO user_sessions (user_id, supabase_session_id, device_id, label, user_agent, ip_address, is_active, last_activity)
    VALUES (p_user, p_session, p_device, p_label, p_ua, p_ip, true, now());
    RETURN jsonb_build_object('outcome', 'registered', 'session_id', p_session, 'device_id', p_device, 'is_active', true);
  END IF;

  -- Same device signing in again (new Supabase session, same device id): the old
  -- session is replaced rather than treated as a second device. The device is the
  -- thing that must not be open twice; a re-login on it is the same device.
  v_same_device := p_device IS NOT NULL AND v_active.device_id IS NOT NULL AND p_device = v_active.device_id;
  v_stale := v_active.last_activity < now() - make_interval(mins => coalesce(v_policy.stale_after_minutes, 60));

  IF v_same_device OR v_stale OR v_active_count < coalesce(v_policy.max_active_sessions, 1) THEN
    UPDATE user_sessions
       SET is_active = false, revoked_at = now(),
           revoked_reason = CASE WHEN v_same_device THEN 'replaced-by-relogin'
                                 WHEN v_stale THEN 'stale-takeover'
                                 ELSE 'over-limit' END
     WHERE id = v_active.id;
    INSERT INTO user_sessions (user_id, supabase_session_id, device_id, label, user_agent, ip_address, is_active, last_activity)
    VALUES (p_user, p_session, p_device, p_label, p_ua, p_ip, true, now());
    RETURN jsonb_build_object(
      'outcome', CASE WHEN v_same_device THEN 'replaced' WHEN v_stale THEN 'takeover' ELSE 'registered' END,
      'session_id', p_session,
      'device_id', p_device,
      'is_active', true
    );
  END IF;

  -- A second device while the account is open on another one.
  IF v_policy.enforcement = 'enforce' THEN
    -- Not recorded as a session of this account: it was refused.
    RETURN jsonb_build_object(
      'outcome', 'refused',
      'session_id', v_active.supabase_session_id,
      'device_id', v_active.device_id,
      'last_activity', v_active.last_activity,
      'is_active', false
    );
  END IF;

  -- 'log' (and 'off'): the session works, but it is recorded as a conflict so the
  -- per-request check reports exactly what enforcing would have done.
  INSERT INTO user_sessions (user_id, supabase_session_id, device_id, label, user_agent, ip_address, is_active, last_activity, revoked_at, revoked_reason)
  VALUES (p_user, p_session, p_device, p_label, p_ua, p_ip, false, now(), NULL, 'conflict-log-only');
  RETURN jsonb_build_object(
    'outcome', 'conflict-logged',
    'session_id', v_active.supabase_session_id,
    'device_id', v_active.device_id,
    'last_activity', v_active.last_activity,
    'is_active', true
  );
END $$;
REVOKE ALL ON FUNCTION public.session_register(uuid,text,text,text,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.session_register(uuid,text,text,text,text,text) TO service_role;

-- End one session (sign-out, or the student ending a device from the devices screen).
CREATE OR REPLACE FUNCTION public.session_end(p_user uuid, p_session text, p_reason text DEFAULT 'signout')
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_rows integer;
BEGIN
  UPDATE user_sessions
     SET is_active = false, revoked_at = now(), revoked_reason = coalesce(p_reason, 'signout')
   WHERE user_id = p_user
     AND supabase_session_id = p_session
     AND is_active;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows > 0;
END $$;
REVOKE ALL ON FUNCTION public.session_end(uuid,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.session_end(uuid,text,text) TO service_role;

-- End every session of this account except the one asking (the devices screen).
CREATE OR REPLACE FUNCTION public.session_revoke_others(p_user uuid, p_keep_session text, p_reason text DEFAULT 'revoked-by-user')
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_rows integer;
BEGIN
  UPDATE user_sessions
     SET is_active = false, revoked_at = now(), revoked_reason = coalesce(p_reason, 'revoked-by-user')
   WHERE user_id = p_user
     AND is_active
     AND (p_keep_session IS NULL OR supabase_session_id IS DISTINCT FROM p_keep_session);
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows;
END $$;
REVOKE ALL ON FUNCTION public.session_revoke_others(uuid,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.session_revoke_others(uuid,text,text) TO service_role;

-- ── 4. One account per device ───────────────────────────────────────────────
-- device_registry (v161) already records the first account that used a device, and
-- `is_shared` is the admin's mark for a family tablet or a lab machine — the
-- «الأجهزة المشتركة» screen sets it. What was missing is a rule at sign-in: nothing
-- read that record, so a second account on the same device went unnoticed unless it
-- happened inside an exam window. device_claim reads it and answers.
--
-- No new table: the device already has one, and its `uses` counter is what the cheat
-- alerts read. Like everything else here, it records first and refuses only when the
-- policy enforces.
CREATE OR REPLACE FUNCTION public.device_claim(p_user uuid, p_device text, p_ip text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_policy session_policy;
  v_row    device_registry;
  v_shared boolean;
  v_owner  uuid;
BEGIN
  IF p_user IS NULL OR p_device IS NULL OR p_device = '' THEN
    RETURN jsonb_build_object('outcome', 'unknown');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('device_claim:' || p_device));

  SELECT * INTO v_row FROM device_registry WHERE device_id = p_device FOR UPDATE;

  IF v_row.device_id IS NULL THEN
    INSERT INTO device_registry (device_id, owner_id, last_seen, last_ip)
    VALUES (p_device, p_user, now(), p_ip)
    ON CONFLICT (device_id) DO UPDATE SET last_seen = now(), last_ip = coalesce(excluded.last_ip, device_registry.last_ip);
    INSERT INTO device_accounts (device_id, user_id) VALUES (p_device, p_user)
    ON CONFLICT (device_id, user_id) DO UPDATE SET last_seen = now(), uses = device_accounts.uses + 1;
    RETURN jsonb_build_object('outcome', 'registered', 'is_shared', false);
  END IF;

  -- The admin's mark, or a request from a registered lab network.
  v_shared := coalesce(v_row.is_shared, false) OR public.is_shared_context(p_device, p_ip);

  IF v_row.owner_id IS NULL THEN
    UPDATE device_registry
       SET owner_id = p_user, last_seen = now(), last_ip = coalesce(p_ip, last_ip)
     WHERE device_id = p_device;
    INSERT INTO device_accounts (device_id, user_id) VALUES (p_device, p_user)
    ON CONFLICT (device_id, user_id) DO UPDATE SET last_seen = now(), uses = device_accounts.uses + 1;
    RETURN jsonb_build_object('outcome', 'registered', 'is_shared', v_shared);
  END IF;

  IF v_row.owner_id = p_user THEN
    UPDATE device_registry SET last_seen = now(), last_ip = coalesce(p_ip, last_ip) WHERE device_id = p_device;
    INSERT INTO device_accounts (device_id, user_id) VALUES (p_device, p_user)
    ON CONFLICT (device_id, user_id) DO UPDATE SET last_seen = now(), uses = device_accounts.uses + 1;
    RETURN jsonb_build_object('outcome', 'same', 'is_shared', v_shared);
  END IF;

  -- Another account owns this device. A shared device carries several on purpose.
  IF v_shared THEN
    UPDATE device_registry SET last_seen = now(), last_ip = coalesce(p_ip, last_ip) WHERE device_id = p_device;
    INSERT INTO device_accounts (device_id, user_id) VALUES (p_device, p_user)
    ON CONFLICT (device_id, user_id) DO UPDATE SET last_seen = now(), uses = device_accounts.uses + 1;
    RETURN jsonb_build_object('outcome', 'shared', 'is_shared', true);
  END IF;

  SELECT * INTO v_policy FROM session_policy WHERE id;

  IF coalesce(v_policy.enforcement, 'log') = 'enforce' THEN
    -- Nothing is written: this account did not get in.
    RETURN jsonb_build_object('outcome', 'refused', 'is_shared', false, 'owner_id', v_row.owner_id);
  END IF;

  -- Log-only: the second account works, and the switch is recorded so it can be seen.
  v_owner := v_row.owner_id;
  UPDATE device_registry
     SET owner_id = p_user, last_seen = now(), last_ip = coalesce(p_ip, last_ip)
   WHERE device_id = p_device;
  INSERT INTO device_accounts (device_id, user_id) VALUES (p_device, p_user)
  ON CONFLICT (device_id, user_id) DO UPDATE SET last_seen = now(), uses = device_accounts.uses + 1;
  RETURN jsonb_build_object('outcome', 'switch-logged', 'is_shared', false, 'previous_user', v_owner);
END $$;
REVOKE ALL ON FUNCTION public.device_claim(uuid,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.device_claim(uuid,text,text) TO service_role;

-- ── 5. Retire the client-side tracker's rows ────────────────────────────────
-- Rows written by src/lib/session-tracker.ts carry no Supabase session id, so they
-- can never be matched to a request and only add noise. The client stops writing
-- them in the same change; these are closed here so nothing looks "active" twice.
UPDATE public.user_sessions
   SET is_active = false, revoked_at = now(), revoked_reason = 'retired-client-tracker'
 WHERE supabase_session_id IS NULL
   AND is_active;

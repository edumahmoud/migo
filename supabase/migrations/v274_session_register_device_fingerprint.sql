-- v274: session_register must fill device_fingerprint.
--
-- user_sessions.device_fingerprint is NOT NULL from the first version of the table, and
-- v272's session_register never set it. Every call therefore failed with
--   23502 null value in column "device_fingerprint" violates not-null constraint
-- and the app swallowed it as "no opinion" (the session check fails open by design), so
-- the session registry recorded nothing on production while looking healthy. In 'log'
-- nobody notices; under 'enforce' it would simply never refuse anyone.
--
-- The column keeps its meaning — the device the session came from — so it is filled from
-- p_device, with 'unknown' when the request carried no device id (an older client). The
-- rest of the function is v272's, unchanged.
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
    INSERT INTO user_sessions (user_id, supabase_session_id, device_id, device_fingerprint, label, user_agent, ip_address, is_active, last_activity)
    VALUES (p_user, p_session, p_device, coalesce(nullif(p_device, ''), 'unknown'), p_label, p_ua, p_ip, true, now());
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
    INSERT INTO user_sessions (user_id, supabase_session_id, device_id, device_fingerprint, label, user_agent, ip_address, is_active, last_activity)
    VALUES (p_user, p_session, p_device, coalesce(nullif(p_device, ''), 'unknown'), p_label, p_ua, p_ip, true, now());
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
  INSERT INTO user_sessions (user_id, supabase_session_id, device_id, device_fingerprint, label, user_agent, ip_address, is_active, last_activity, revoked_at, revoked_reason)
  VALUES (p_user, p_session, p_device, coalesce(nullif(p_device, ''), 'unknown'), p_label, p_ua, p_ip, false, now(), NULL, 'conflict-log-only');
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

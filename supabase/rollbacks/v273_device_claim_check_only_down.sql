-- Rollback for v273_device_claim_check_only.sql: restore v272's device_claim.
--
-- This puts back the counter that moves on every session check and the owner_id flip in
-- 'log' mode. Only run it if v273 has to be undone; the audit rows it wrote
-- (auth.device_account_switch) stay, because audit_events is append-only, and the two
-- data steps (capped counters, restored owners) are not reversed here — both only moved
-- the tables towards the values v161 already documents as correct.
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

  IF v_shared THEN
    UPDATE device_registry SET last_seen = now(), last_ip = coalesce(p_ip, last_ip) WHERE device_id = p_device;
    INSERT INTO device_accounts (device_id, user_id) VALUES (p_device, p_user)
    ON CONFLICT (device_id, user_id) DO UPDATE SET last_seen = now(), uses = device_accounts.uses + 1;
    RETURN jsonb_build_object('outcome', 'shared', 'is_shared', true);
  END IF;

  SELECT * INTO v_policy FROM session_policy WHERE id;

  IF coalesce(v_policy.enforcement, 'log') = 'enforce' THEN
    RETURN jsonb_build_object('outcome', 'refused', 'is_shared', false, 'owner_id', v_row.owner_id);
  END IF;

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

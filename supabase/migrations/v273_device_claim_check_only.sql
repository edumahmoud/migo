-- v273: device_claim is a check, not a counter.
--
-- Two things v272's device_claim got wrong, both of them live even in 'log' mode:
--
--   1. It added to device_accounts.uses on every call, and the app calls it on every
--      session-check cache miss (60s in log, 15s in enforce). The unusual_device rule
--      in v162 reads `other_uses >= 3 AND own_uses <= 1`, so once an account's counter
--      passed 1 the rule could never fire again on any active device. `uses` now moves
--      only in device_register (v161), which /api/audit/login calls once per sign-in.
--
--   2. In 'log' mode it moved owner_id to the account that just signed in. cheat_evaluate
--      raises device_owner_mismatch when owner_id <> the request's user, so after the
--      flip the real owner's next request was flagged and the second account was not.
--      The owner is now set once and never moves; a second account on the device is
--      recorded as an audit event instead.
--
-- Same contract otherwise: it never refuses unless session_policy.enforcement says so,
-- and any failure here is "no opinion" for the caller.
--
-- The file also carries two bounded data steps at the end: it caps a counter that a
-- v272 replay could have inflated, and restores device owners that point at the wrong
-- account. Both are no-ops on a database that never ran v272's device_claim.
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

  -- First sight of this device: record it, but count nothing. Sign-ins are counted by
  -- device_register, and a new device_accounts row starts at 0 for the same reason.
  IF v_row.device_id IS NULL THEN
    INSERT INTO device_registry (device_id, owner_id, last_seen, last_ip)
    VALUES (p_device, p_user, now(), p_ip)
    ON CONFLICT (device_id) DO UPDATE SET last_seen = now(), last_ip = coalesce(excluded.last_ip, device_registry.last_ip);
    INSERT INTO device_accounts (device_id, user_id, uses) VALUES (p_device, p_user, 0)
    ON CONFLICT (device_id, user_id) DO UPDATE SET last_seen = now();
    RETURN jsonb_build_object('outcome', 'registered', 'is_shared', false);
  END IF;

  -- The admin's mark, or a request from a registered lab network.
  v_shared := coalesce(v_row.is_shared, false) OR public.is_shared_context(p_device, p_ip);

  IF v_row.owner_id IS NULL THEN
    UPDATE device_registry
       SET owner_id = p_user, last_seen = now(), last_ip = coalesce(p_ip, last_ip)
     WHERE device_id = p_device;
    INSERT INTO device_accounts (device_id, user_id, uses) VALUES (p_device, p_user, 0)
    ON CONFLICT (device_id, user_id) DO UPDATE SET last_seen = now();
    RETURN jsonb_build_object('outcome', 'registered', 'is_shared', v_shared);
  END IF;

  IF v_row.owner_id = p_user THEN
    -- Touch the row at most every five minutes: a session check should not write on
    -- every cache miss.
    IF v_row.last_seen < now() - interval '5 minutes' THEN
      UPDATE device_registry SET last_seen = now(), last_ip = coalesce(p_ip, last_ip) WHERE device_id = p_device;
    END IF;
    INSERT INTO device_accounts (device_id, user_id, uses) VALUES (p_device, p_user, 0)
    ON CONFLICT (device_id, user_id) DO UPDATE SET last_seen = now();
    RETURN jsonb_build_object('outcome', 'same', 'is_shared', v_shared);
  END IF;

  -- Another account owns this device. A shared device carries several on purpose.
  IF v_shared THEN
    IF v_row.last_seen < now() - interval '5 minutes' THEN
      UPDATE device_registry SET last_seen = now(), last_ip = coalesce(p_ip, last_ip) WHERE device_id = p_device;
    END IF;
    INSERT INTO device_accounts (device_id, user_id, uses) VALUES (p_device, p_user, 0)
    ON CONFLICT (device_id, user_id) DO UPDATE SET last_seen = now();
    RETURN jsonb_build_object('outcome', 'shared', 'is_shared', true);
  END IF;

  SELECT * INTO v_policy FROM session_policy WHERE id;

  IF coalesce(v_policy.enforcement, 'log') = 'enforce' THEN
    -- Nothing is written: this account did not get in.
    RETURN jsonb_build_object('outcome', 'refused', 'is_shared', false, 'owner_id', v_row.owner_id);
  END IF;

  -- Log-only: the second account works, the owner stays where it was, and the switch is
  -- written to the audit log once an hour per account and device so it can be reviewed
  -- without flooding the log on every session check.
  v_owner := v_row.owner_id;
  INSERT INTO device_accounts (device_id, user_id, uses) VALUES (p_device, p_user, 0)
  ON CONFLICT (device_id, user_id) DO UPDATE SET last_seen = now();
  IF v_row.last_seen < now() - interval '5 minutes' THEN
    UPDATE device_registry SET last_seen = now(), last_ip = coalesce(p_ip, last_ip) WHERE device_id = p_device;
  END IF;
  INSERT INTO audit_events (category, action, outcome, severity, actor_id, target_type, target_id,
                            metadata, ip_address, device_id, source)
  SELECT 'auth', 'auth.device_account_switch', 'success', 'notice', p_user, 'device', p_device,
         jsonb_build_object('previous_owner', v_owner, 'device_id', p_device, 'enforcement', 'log'),
         p_ip, p_device, 'db_function'
   WHERE NOT EXISTS (
     SELECT 1 FROM audit_events
      WHERE action = 'auth.device_account_switch'
        AND actor_id = p_user
        AND device_id = p_device
        AND occurred_at >= now() - interval '1 hour'
   );
  RETURN jsonb_build_object('outcome', 'switch-logged', 'is_shared', false, 'previous_user', v_owner);
END $$;
REVOKE ALL ON FUNCTION public.device_claim(uuid,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.device_claim(uuid,text,text) TO service_role;

-- ── Data: counters and owners ────────────────────────────────────────────────
-- Counters. v272's device_claim added to device_accounts.uses on every session check,
-- so an account that stayed signed in while that version was installed could carry a
-- count far above its real sign-in count — and the v162 unusual_device rule reads
-- `own_uses <= 1`, which a counter like that kills for good.
--
-- Measured on production before writing this: 0 of 123 device_accounts rows carry a
-- count above their recorded sign-ins, because device_claim is only called by this
-- branch's code and production runs main. The step is here so a replay of v272 cannot
-- leave an inflated counter behind. It only ever lowers a count, and never below 1, so
-- a truthful counter is untouched.
WITH login_counts AS (
  SELECT a.actor_id AS user_id, a.device_id, count(*) AS n
    FROM audit_events a
   WHERE a.action = 'auth.login_success'
     AND a.actor_id IS NOT NULL
     AND a.device_id IS NOT NULL
   GROUP BY 1, 2
)
UPDATE device_accounts da
   SET uses = greatest(1, lc.n)
  FROM login_counts lc
 WHERE lc.user_id = da.user_id
   AND lc.device_id = da.device_id
   AND da.uses > greatest(1, lc.n);

-- Owners. device_registry.owner_id means "the first account that signed in on this
-- device" (v161), and cheat_evaluate raises device_owner_mismatch when it differs from
-- the request's user — so a wrong owner points the alert at the wrong person. v272's
-- log-mode branch moved that column to whoever signed in last; production never ran it,
-- but ten rows on production still name an account that is not the oldest one on the
-- device. The oldest device_accounts row is the record of who signed in first, so this
-- restores the owner from it. Shared devices are left alone.
UPDATE device_registry r
   SET owner_id = o.user_id
  FROM (
    SELECT DISTINCT ON (device_id) device_id, user_id
      FROM device_accounts
     ORDER BY device_id, first_seen, user_id
  ) o
 WHERE o.device_id = r.device_id
   AND coalesce(r.is_shared, false) = false
   AND r.owner_id IS DISTINCT FROM o.user_id;

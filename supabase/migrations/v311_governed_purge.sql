-- v311: a governed purge of the financial records, from the admin's own screen.
--
-- Why a database function and not a loop of deletes from the app: the whole purge has to
-- be one transaction. Either every table is emptied and the triggers are back on, or
-- nothing changed. A sequence of REST calls cannot promise that.
--
-- What it does:
--   1. Computes the delete order from the live foreign-key graph, not from a hardcoded
--      list: a table is only deletable once nothing else still in the set points at it.
--   2. Dry run: returns that order, the row count per table, and any table OUTSIDE the
--      set that still references one inside it (those would block the delete).
--   3. Real run: disables the append-only ("user") triggers on every table in the set,
--      deletes in order, re-enables the triggers, and writes one row to data_purges.
--      All inside the caller's transaction, so a failure leaves nothing half-deleted and
--      no trigger disabled.
--
-- Foreign keys are deliberately left armed: they are constraint triggers, not user
-- triggers, so they still refuse a delete that arrives in the wrong order.

CREATE TABLE IF NOT EXISTS public.data_purges (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id      uuid,
  actor_email   text,
  tables        jsonb NOT NULL,
  counts        jsonb NOT NULL,
  total_rows    bigint NOT NULL,
  backup_id     uuid,
  created_at    timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.data_purges IS
  'One row per executed purge: who ran it, when, which tables and how many rows each. Never purged itself.';

CREATE TABLE IF NOT EXISTS public.data_purge_backups (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id    uuid,
  tables      jsonb NOT NULL,
  payload     jsonb NOT NULL,
  byte_size   bigint NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.data_purge_backups IS
  'The rows a purge was about to delete, as JSON, written before the delete. Never purged itself.';

ALTER TABLE public.data_purges ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.data_purge_backups ENABLE ROW LEVEL SECURITY;
-- No policies: server routes only.

-- The only tables this function will ever empty. Anything else is refused, so a typo in
-- the app cannot reach the user table or the audit trail of the purge itself.
CREATE OR REPLACE FUNCTION public.purge_allowed_tables()
RETURNS text[]
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT ARRAY[
    -- the chain itself
    'order_payment_attempts',
    'refunds', 'refund_requests', 'refund_recoveries',
    'order_fees', 'payments', 'orders',
    'financial_events', 'financial_ledger',
    'gateway_fee_actuals', 'gateway_fee_posting_job_orders', 'gateway_fee_posting_jobs',
    -- the gateway's own history of the deleted payments
    'payment_webhook_events', 'email_receipts',
    'manual_activation_requests', 'order_force_activate_audit',
    'teacher_debits', 'teacher_payout_ledger_entries',
    'audit_events'
  ];
$$;

CREATE OR REPLACE FUNCTION public.purge_tables(
  p_tables     text[],
  p_dry_run    boolean DEFAULT true,
  p_actor      uuid DEFAULT NULL,
  p_actor_email text DEFAULT NULL,
  p_backup_id  uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_remaining text[];
  v_order     text[] := ARRAY[]::text[];
  v_batch     text[];
  v_counts    jsonb := '{}'::jsonb;
  v_tbl       text;
  v_n         bigint;
  v_total     bigint := 0;
  v_external  text[];
  v_missing   text[];
  v_purge_id  uuid;
BEGIN
  IF p_tables IS NULL OR array_length(p_tables, 1) IS NULL THEN
    RAISE EXCEPTION 'no tables requested';
  END IF;

  -- Only real tables, only from the allow list.
  SELECT array_agg(x) INTO v_missing
    FROM unnest(p_tables) x
   WHERE x <> ALL (public.purge_allowed_tables());
  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION 'refused: % (not in the purge allow list)', array_to_string(v_missing, ', ');
  END IF;

  SELECT array_agg(x) INTO v_missing
    FROM unnest(p_tables) x
   WHERE NOT EXISTS (
     SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname = x
   );
  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION 'refused: % (no such table)', array_to_string(v_missing, ', ');
  END IF;

  v_remaining := ARRAY(SELECT DISTINCT unnest(p_tables));

  -- Order: children first. A table may go once no other table still in the set points
  -- AT it. (The first version of this asked the opposite question — "do I still point at
  -- something?" — which produced parent-before-child and failed on the first real run;
  -- the transaction rolled back and nothing was lost.)
  WHILE array_length(v_remaining, 1) > 0 LOOP
    v_batch := ARRAY[]::text[];
    FOREACH v_tbl IN ARRAY v_remaining LOOP
      IF NOT EXISTS (
        SELECT 1
          FROM pg_constraint c
          JOIN pg_class ch ON ch.oid = c.conrelid      -- the child
          JOIN pg_class pa ON pa.oid = c.confrelid     -- the parent
          JOIN pg_namespace n ON n.oid = ch.relnamespace
         WHERE c.contype = 'f'
           AND n.nspname = 'public'
           AND pa.relname = v_tbl                      -- points at this table
           AND ch.relname = ANY (v_remaining)          -- from a table still to be emptied
           AND ch.relname <> pa.relname
      ) THEN
        v_batch := v_batch || v_tbl;
      END IF;
    END LOOP;

    IF array_length(v_batch, 1) IS NULL THEN
      RAISE EXCEPTION 'refused: circular foreign keys among %', array_to_string(v_remaining, ', ');
    END IF;

    v_order := v_order || v_batch;
    v_remaining := ARRAY(SELECT x FROM unnest(v_remaining) x WHERE x <> ALL (v_batch));
  END LOOP;

  -- Tables outside the set that still point inside it: the delete would fail on them.
  SELECT array_agg(DISTINCT ch.relname) INTO v_external
    FROM pg_constraint c
    JOIN pg_class ch ON ch.oid = c.conrelid
    JOIN pg_class pa ON pa.oid = c.confrelid
    JOIN pg_namespace n ON n.oid = ch.relnamespace
   WHERE c.contype = 'f'
     AND n.nspname = 'public'
     AND pa.relname = ANY (v_order)
     AND ch.relname <> ALL (v_order);

  FOREACH v_tbl IN ARRAY v_order LOOP
    EXECUTE format('SELECT count(*) FROM public.%I', v_tbl) INTO v_n;
    v_counts := v_counts || jsonb_build_object(v_tbl, v_n);
    v_total := v_total + v_n;
  END LOOP;

  IF p_dry_run THEN
    RETURN jsonb_build_object(
      'dry_run', true,
      'order', to_jsonb(v_order),
      'counts', v_counts,
      'total_rows', v_total,
      'outside_tables', to_jsonb(COALESCE(v_external, ARRAY[]::text[]))
    );
  END IF;

  -- Real run. Everything below is in the caller's transaction: a raise anywhere puts the
  -- triggers and the rows back exactly as they were.
  FOREACH v_tbl IN ARRAY v_order LOOP
    EXECUTE format('ALTER TABLE public.%I DISABLE TRIGGER USER', v_tbl);
  END LOOP;

  v_counts := '{}'::jsonb;
  v_total := 0;
  FOREACH v_tbl IN ARRAY v_order LOOP
    EXECUTE format('DELETE FROM public.%I', v_tbl);
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object(v_tbl, v_n);
    v_total := v_total + v_n;
  END LOOP;

  FOREACH v_tbl IN ARRAY v_order LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE TRIGGER USER', v_tbl);
  END LOOP;

  INSERT INTO public.data_purges (actor_id, actor_email, tables, counts, total_rows, backup_id)
  VALUES (p_actor, p_actor_email, to_jsonb(v_order), v_counts, v_total, p_backup_id)
  RETURNING id INTO v_purge_id;

  RETURN jsonb_build_object(
    'dry_run', false,
    'order', to_jsonb(v_order),
    'counts', v_counts,
    'total_rows', v_total,
    'purge_id', v_purge_id,
    'outside_tables', to_jsonb(COALESCE(v_external, ARRAY[]::text[]))
  );
END;
$$;

REVOKE ALL ON FUNCTION public.purge_tables(text[], boolean, uuid, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.purge_allowed_tables() FROM PUBLIC, anon, authenticated;
-- The app calls both through the service role. Revoking from PUBLIC takes it away from the
-- service role too, which is how the screen ended up with no tables to draw: the route got
-- "permission denied for function purge_allowed_tables" and answered 500. Grant it back,
-- and only it.
GRANT EXECUTE ON FUNCTION public.purge_allowed_tables() TO service_role;
GRANT EXECUTE ON FUNCTION public.purge_tables(text[], boolean, uuid, text, uuid) TO service_role;

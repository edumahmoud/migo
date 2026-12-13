-- Manual run of the governed purge, for when the admin screen cannot be deployed yet.
-- The screen (v311_governed_purge.sql + /api/admin/data-management/purge) does the same
-- three steps with a confirmation dialog; this file is the same thing typed by hand.
--
-- Step 1 — dry run: the delete order, the rows per table, the total, and anything that
-- would block it. Deletes nothing. Run this first and read it.
select jsonb_pretty(public.purge_tables(public.purge_allowed_tables(), true));

-- Step 2 — the backup, before anything is deleted. One row per table in
-- data_purge_backups; the id it returns is what step 3 records on the purge.
do $$
declare t text; payload jsonb := '{}'::jsonb; r jsonb;
begin
  foreach t in array public.purge_allowed_tables() loop
    execute format('select coalesce(jsonb_agg(to_jsonb(x)), ''[]''::jsonb) from public.%I x', t) into r;
    payload := payload || jsonb_build_object(t, r);
  end loop;
  insert into public.data_purge_backups (actor_id, tables, payload, byte_size)
  values (null, to_jsonb(public.purge_allowed_tables()), payload, length(payload::text));
end $$;
select id, byte_size, (select count(*) from jsonb_object_keys(b.payload)) as tables_in_backup
  from public.data_purge_backups b order by created_at desc limit 1;

-- Step 3 — the purge. One transaction: the append-only triggers go off, the deletes run in
-- the order computed in step 1, the triggers come back on, and one row lands in data_purges.
-- If anything fails, nothing is deleted and no trigger stays off.
-- Replace <backup-id> with the id from step 2.
select jsonb_pretty(public.purge_tables(public.purge_allowed_tables(), false, null, 'manual-sql', '<backup-id>'::uuid));

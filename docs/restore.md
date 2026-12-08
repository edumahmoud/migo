# Database backup and restore

Status: written and tested on 2026-12-08 against the production project (`EduPlat`, ref `tuoxwggvafuuabugdduh`, PostgreSQL 17.6, 42 MB, 166 tables).

## What Supabase gives us today

Checked in the Supabase dashboard on 2026-12-08 (Database → Backups):

- **Scheduled backups: not included on the Free plan.** "Free Plan does not include project backups." The Pro plan keeps 7 days of daily backups.
- **Point in time recovery: not available.** It is a Pro add-on (from $100/month).
- **"Restore to new project"** exists but has nothing to restore from while the plan is Free.

So right now there is **no recovery point at all** except a dump we take ourselves. The database holds every user, order, payment, ledger row and teacher balance; if it is lost today, it cannot be recovered.

Two ways to close this:

1. **Take dumps ourselves** (below). Free, works today, RPO = the time since the last dump.
2. **Move the project to Pro** ($25/month) for daily backups, and optionally PITR. Recommended before real money flows.

## What a dump contains — and what it does not

A `pg_dump` covers the database: schema, data, RLS policies, functions, triggers, indexes, `auth.users` (with password hashes).

It does **not** cover:

- **Storage files.** On 2026-12-08: `user-files` 140 objects / 141 MB, `video-files` 22 objects / 58 MB, `lesson-images` 35 objects / 1.4 MB, `report-evidence` 3 objects / 330 KB. These need their own backup (Supabase CLI `supabase storage cp -r`, or a script over the Storage API).
- **Cron jobs** (`cron.job`). Five jobs run today and must be recreated by hand after a restore:
  | # | schedule | command |
  |---|---|---|
  | 1 | `* * * * *` | `select public.notify_quiz_schedule()` |
  | 2 | `0 1 * * *` | `delete from cron.job_run_details where end_time < now() - interval '2 days'` |
  | 3 | `17 2 * * *` | `select public.audit_purge_expired()` |
  | 4 | `0 6 * * *` | `SELECT public.cheat_daily_summary()` |
  | 5 | `17 1 * * *` | `delete from public.face_templates where expires_at < now()` |
- **Vault secrets** (`vault.secrets`, used for the GitHub token that triggers APK builds).
- **Project settings outside the database**: environment variables on Vercel, API keys, auth providers, SMTP, redirect URLs.
- **Realtime/edge function configuration.**

## Taking a dump

The client must match the server major version: the project is PostgreSQL 17, so use `pg_dump` 17. (A 16 client refuses to dump a 17 server.)

1. In the Supabase SQL editor, create a throwaway read-only role (choose your own password; it must bypass RLS or the dump only sees what the policies allow):

```sql
create role backup_ro with login password '<STRONG-PASSWORD>' bypassrls;
grant pg_read_all_data to backup_ro;
grant connect on database postgres to backup_ro;
```

2. Find the **session pooler** host in the dashboard: Connect → Direct → Session pooler. It is `aws-1-eu-central-1.pooler.supabase.com` for this project — not `aws-0`, and the number is not derivable from the region. The user name for a custom role is `<role>.<project-ref>`.

3. Dump:

```bash
export PGPASSWORD='<STRONG-PASSWORD>'
pg_dump \
  "host=aws-1-eu-central-1.pooler.supabase.com port=5432 dbname=postgres \
   user=backup_ro.tuoxwggvafuuabugdduh sslmode=require" \
  --format=custom --no-owner --no-acl --compress=9 \
  -f migo-$(date -u +%Y%m%dT%H%M%SZ).dump
```

Takes about 95 seconds for the current 42 MB database. Store the file somewhere outside Supabase (encrypted — it holds personal data and payment records).

4. Sanity-check the file:

```bash
pg_restore -l migo-*.dump | wc -l     # object count
```

5. Drop the role when you are done (it can read everything):

```sql
drop role backup_ro;
```

## Restoring

### Into a new Supabase project

1. Create the project (same region, PostgreSQL 17).
2. In its SQL editor, create the roles the dump expects and the extensions it needs:

```sql
create role anon nologin noinherit;
create role authenticated nologin noinherit;
create role service_role nologin noinherit bypassrls;
create schema if not exists extensions;
create extension if not exists "uuid-ossp" with schema extensions;
create extension if not exists pgcrypto with schema extensions;
create extension if not exists pg_trgm with schema extensions;
```

The project already ships `pg_cron`, `pg_net`, `pg_stat_statements` and `supabase_vault`; if any is missing, enable it in Database → Extensions before restoring.

3. Restore with the session pooler connection string of the new project:

```bash
pg_restore \
  "host=aws-1-<region>.pooler.supabase.com port=5432 dbname=postgres \
   user=postgres.<new-ref> sslmode=require" \
  --no-owner --no-acl --exit-on-error migo-*.dump
```

Drop `--exit-on-error` only to inspect a failure; a clean restore should need no errors at all.

4. Re-create the five cron jobs from the table above (`select cron.schedule(...)`), re-create the storage buckets and upload the files, set the Vercel environment variables, and point the app at the new project URL and keys.
5. Sign in with a real account, open a course page, the admin finance screen and the teacher statement, and compare the totals against the dump's `financial_ledger`.

### Restoring locally (what we verified)

```bash
initdb -D /tmp/pgr -U postgres --auth=trust
pg_ctl -D /tmp/pgr -o "-p 55432 -k /tmp" -l /tmp/pgr.log start
createdb -h /tmp -p 55432 -U postgres migo_restore
# then steps 2 and 3 above with -h /tmp -p 55432 -U postgres
```

## What the 2026-12-08 test showed

The production dump was restored into a clean PostgreSQL 17.12 cluster:

- 166 of 166 tables created, 6,679 of 6,679 rows — every table matched the source count exactly.
- 324 of 324 RLS policies, 122 of 122 functions, 111 of 112 triggers. The one missing trigger is pg_cron's own `cron.job` cache trigger, which the local cluster cannot install.
- 5 of 5 `auth.users` rows.
- The only restore errors were the three Supabase-only extensions (`pg_cron`, `pg_net`, `supabase_vault`), which a real project already has.

## Gaps to close before real money

1. No automated backup on the Free plan — either dump daily on a schedule or move to Pro.
2. Storage files (~200 MB, 200 objects) have no backup at all.
3. A restore has never been rehearsed against the live app; the local test proves the dump is complete and loadable, not that the app works on a restored project.

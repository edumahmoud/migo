-- v267: the reconciliation job gets a lock and a heartbeat.
--
-- Called every five minutes, two runs could overlap and ask the gateways twice
-- for the same orders. And a job that is called but never finishes looks healthy
-- from the outside, so the last successful run is written down where the route
-- can read it and complain when it goes quiet.

CREATE TABLE IF NOT EXISTS public.cron_heartbeats (
  name            text PRIMARY KEY,
  last_run_at     timestamptz,
  last_success_at timestamptz,
  last_status     text,
  last_error      text,
  updated_at      timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.cron_heartbeats ENABLE ROW LEVEL SECURITY;
-- No policies: server routes only.

-- Advisory locks are per session, and a serverless connection is pooled, so the
-- lock is taken and released inside the request through these two functions.
CREATE OR REPLACE FUNCTION public.cron_try_lock(p_name text)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT pg_try_advisory_lock(hashtext('attendo-cron:' || p_name));
$$;

CREATE OR REPLACE FUNCTION public.cron_unlock(p_name text)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT pg_advisory_unlock(hashtext('attendo-cron:' || p_name));
$$;

REVOKE ALL ON FUNCTION public.cron_try_lock(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cron_unlock(text) FROM PUBLIC, anon, authenticated;

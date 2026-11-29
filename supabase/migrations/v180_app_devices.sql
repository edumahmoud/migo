-- v180: one row per installed Android app (anonymous device ID), for the admin install counter and
-- per-device / per-group actions (block, force update, in-app notice). Server (service role) only.
-- Rollback: v180_app_devices_rollback.sql
CREATE TABLE IF NOT EXISTS public.app_devices (
  device_id           TEXT PRIMARY KEY CHECK (char_length(device_id) BETWEEN 8 AND 64),
  first_seen          TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen           TIMESTAMPTZ NOT NULL DEFAULT now(),
  app_version         TEXT,
  model               TEXT,
  os_version          TEXT,
  ip                  TEXT,
  country             TEXT,
  region              TEXT,
  city                TEXT,
  user_id             UUID REFERENCES public.users(id) ON DELETE SET NULL,
  blocked             BOOLEAN NOT NULL DEFAULT false,
  blocked_at          TIMESTAMPTZ,
  update_from_version TEXT,   -- set by the admin: this app version must update; clears itself once the version changes
  notice              TEXT    -- in-app notice for this device, shown until dismissed
);
CREATE INDEX IF NOT EXISTS idx_app_devices_last_seen ON public.app_devices(last_seen DESC);
ALTER TABLE public.app_devices ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.app_devices FROM anon, authenticated;

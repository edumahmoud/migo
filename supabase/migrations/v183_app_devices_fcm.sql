-- v183: remember each app's FCM token (sent by the app on launch, no login needed) so the admin
-- "send notice" action can push a real Android system notification to the chosen devices.
-- Server (service role) only: app_devices has no client access. Rollback: v183_app_devices_fcm_rollback.sql
ALTER TABLE public.app_devices ADD COLUMN IF NOT EXISTS fcm_token TEXT;

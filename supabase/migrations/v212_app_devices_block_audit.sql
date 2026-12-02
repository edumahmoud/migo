-- v212: audit log for blocking / unblocking a device (app_devices.blocked, added in v180).
CALL public.audit_attach('app_devices', 'user', 'device', 'device', 'blocked', 'UPDATE');

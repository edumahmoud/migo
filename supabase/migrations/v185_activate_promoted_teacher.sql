-- v185: data fix. A self-registered student who was later made a teacher stayed 'pending' (change-role did not clear it).
-- Applied to the platform owner's own teacher account only (id looked up by role + pending + phone_verified at apply time).
UPDATE public.users SET account_status = 'active', updated_at = now()
WHERE role = 'teacher' AND account_status = 'pending' AND phone_verified = true;

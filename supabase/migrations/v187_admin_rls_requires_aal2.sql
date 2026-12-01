-- Admin RLS powers need the authenticator code (aal2) when the admin has a verified TOTP factor.
-- Without this, an admin session that only passed the password step could still read/write admin
-- data directly through the database API. Admins without a factor are unaffected (opt-in).
CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.users
    WHERE id = auth.uid() AND role IN ('admin', 'superadmin')
  )
  AND (
    COALESCE(auth.jwt() ->> 'aal', 'aal1') = 'aal2'
    OR NOT EXISTS (
      SELECT 1 FROM auth.mfa_factors f
      WHERE f.user_id = auth.uid() AND f.factor_type = 'totp' AND f.status = 'verified'
    )
  );
$$;

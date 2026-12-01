-- v203: atomic OTP attempt counter and single-use consume (fixes read-then-write races in the verify routes).
-- Rollback: supabase/migrations/v203_atomic_otp_attempts.rollback.sql
CREATE OR REPLACE FUNCTION public.claim_otp_attempt(p_id uuid) RETURNS integer
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE public.otp_codes SET attempts = attempts + 1
  WHERE id = p_id AND used = false AND attempts < COALESCE(max_attempts, 5)
  RETURNING attempts;
$$;
CREATE OR REPLACE FUNCTION public.consume_otp(p_id uuid) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH u AS (UPDATE public.otp_codes SET used = true WHERE id = p_id AND used = false RETURNING 1)
  SELECT EXISTS (SELECT 1 FROM u);
$$;
REVOKE ALL ON FUNCTION public.claim_otp_attempt(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.consume_otp(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_otp_attempt(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.consume_otp(uuid) TO service_role;

// =====================================================
// Pending-verification guard (v219) — pure decision logic
// =====================================================
// A student stuck in 'pending_verification' (signed up but phone not yet
// verified over Telegram) may only reach the auth endpoints — that is
// where the Telegram verification flow, profile basics and account
// deletion live. authenticateRequest (auth-helpers.ts) enforces this
// centrally for every API route so routes that only call
// authenticateRequest (face, gemini, sticky-notes, teams, avatar, ...)
// are covered too. Kept as a pure module so the decision is unit-testable
// without mocking the Supabase clients.

export const PENDING_VERIFICATION_ALLOWED_PREFIXES = ['/api/auth/'];

export function isPendingVerificationExemptPath(pathname: string): boolean {
  return PENDING_VERIFICATION_ALLOWED_PREFIXES.some((x) => pathname.startsWith(x));
}

/**
 * Returns true when this request must be refused with 403.
 * Only students can be pending_verification (handle_new_user), but the
 * role check stays explicit so a future non-student status never locks
 * staff out of admin routes.
 */
export function shouldBlockPendingVerification(
  role: string | null,
  accountStatus: string | null,
  pathname: string,
): boolean {
  if (isPendingVerificationExemptPath(pathname)) return false;
  return role === 'student' && accountStatus === 'pending_verification';
}

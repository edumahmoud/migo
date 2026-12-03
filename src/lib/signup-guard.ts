// =====================================================
// Signup guard (v219) — pure state/patch logic
// =====================================================
// The signup_guard table is a single-row circuit breaker for public
// registration. Kept pure so the logic is unit-testable without mocking
// Supabase; the route and the register endpoint stay thin callers.

export interface SignupGuardRow {
  locked_until: string | null;
  lock_reason: string | null;
  updated_at: string | null;
}

export interface SignupGuardState extends SignupGuardRow {
  locked: boolean;
}

/** Derive the effective lock state; an expired lock counts as unlocked. */
export function computeGuardState(row: SignupGuardRow | null | undefined): SignupGuardState {
  const lockedUntil = row?.locked_until ? new Date(row.locked_until) : null;
  const locked = !!lockedUntil && lockedUntil.getTime() > Date.now();
  return {
    locked,
    locked_until: row?.locked_until ?? null,
    lock_reason: row?.lock_reason ?? null,
    updated_at: row?.updated_at ?? null,
  };
}

export type GuardAction = 'lock' | 'unlock';

export function isValidGuardAction(action: unknown): action is GuardAction {
  return action === 'lock' || action === 'unlock';
}

/** The DB patch for a superadmin action; lock is always 30 minutes. */
export function buildGuardPatch(
  action: GuardAction,
  now: Date = new Date(),
): { locked_until: string | null; lock_reason: string | null; updated_at: string } {
  if (action === 'lock') {
    return {
      locked_until: new Date(now.getTime() + 30 * 60 * 1000).toISOString(),
      lock_reason: 'manual_superadmin',
      updated_at: now.toISOString(),
    };
  }
  return { locked_until: null, lock_reason: null, updated_at: now.toISOString() };
}

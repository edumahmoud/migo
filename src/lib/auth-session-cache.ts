/**
 * The short-lived role/status cache used by authenticateRequest.
 *
 * It lives in its own module so an admin action that revokes a user's sessions can
 * clear it without importing the whole auth helper (and so tests can stub either
 * side without the other).
 */
export type RoleStatusRow = { role: string | null; status: string | null; revokedAt: string | null };

export const roleStatusCache = new Map<string, RoleStatusRow & { at: number }>();

/** Drop the cached role/status for one user (after an admin revokes their sessions). */
export function forgetUserAuthCache(userId: string): void {
  roleStatusCache.delete(userId);
}

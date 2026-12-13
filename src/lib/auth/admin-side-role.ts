/**
 * Who may reach the admin side at all.
 *
 * The proxy (`src/proxy.ts`) refuses every `/api/admin/*` request whose user is not one of these
 * roles, before any route runs. It is a coarse gate: it answers "may this person be here at all",
 * and each route answers "may this person do this particular thing" with `requireCapability` or
 * `requireAdmin`. The two admin-side roles are the ones that exist: a «مشرف» is an admin with a
 * narrower capability set, not a separate role.
 *
 * Kept in its own module so the rule is one line to read and one line to test, instead of a
 * condition repeated in four places inside the proxy.
 */
export const ADMIN_SIDE_ROLES = ['admin', 'superadmin'] as const;

export type AdminSideRole = (typeof ADMIN_SIDE_ROLES)[number];

export function canUseAdminSide(role: unknown): boolean {
  return typeof role === 'string' && (ADMIN_SIDE_ROLES as readonly string[]).includes(role);
}

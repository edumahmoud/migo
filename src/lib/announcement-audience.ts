/**
 * Who an announcement is aimed at.
 *
 * The admin picks one of four audiences; every user sees the announcements aimed at
 * everyone plus the ones aimed at their own role. `supervisors` is the admin side of
 * the platform, which the app models as `admin` and `superadmin`.
 */
export const ANNOUNCEMENT_AUDIENCES = ['all', 'students', 'teachers', 'supervisors'] as const;
export type AnnouncementAudience = (typeof ANNOUNCEMENT_AUDIENCES)[number];

export function normalizeAudience(value: unknown): AnnouncementAudience {
  const v = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return (ANNOUNCEMENT_AUDIENCES as readonly string[]).includes(v) ? (v as AnnouncementAudience) : 'all';
}

/** The audience a role belongs to, or null for a role we do not target. */
export function audienceForRole(role: string | null | undefined): AnnouncementAudience | null {
  switch (role) {
    case 'student':
      return 'students';
    case 'teacher':
      return 'teachers';
    case 'admin':
    case 'superadmin':
      return 'supervisors';
    default:
      return null;
  }
}

/** Should this announcement be shown to this role? Unknown roles see only `all`. */
export function isForRole(audience: unknown, role: string | null | undefined): boolean {
  const target = normalizeAudience(audience);
  if (target === 'all') return true;
  return target === audienceForRole(role);
}

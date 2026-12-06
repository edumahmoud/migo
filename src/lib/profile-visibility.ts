/**
 * v238: what a profile owner lets other users see.
 *
 * One object per user, stored in users.profile_visibility (jsonb). Every key is
 * optional: a missing key falls back to DEFAULTS, and the v237 booleans
 * (show_email/show_phone/show_stats) still turn an item on for users who set
 * them before this existed.
 *
 * The owner always sees their own values and admins always see everything;
 * callers enforce that, this module only resolves the stored shape.
 */
export const PROFILE_VISIBILITY_KEYS = [
  'email',
  'phone',
  'stats',
  'joined',
  'status',
  'presence',
  'files',
  'courses',
] as const;

export type ProfileVisibilityKey = (typeof PROFILE_VISIBILITY_KEYS)[number];
export type ProfileVisibility = Record<ProfileVisibilityKey, boolean>;

/** Contact details and counters start hidden; the rest of the profile starts visible. */
export const PROFILE_VISIBILITY_DEFAULTS: ProfileVisibility = {
  email: false,
  phone: false,
  stats: false,
  joined: true,
  status: true,
  presence: true,
  files: true,
  courses: true,
};

export const PROFILE_VISIBILITY_ALL: ProfileVisibility = {
  email: true,
  phone: true,
  stats: true,
  joined: true,
  status: true,
  presence: true,
  files: true,
  courses: true,
};

type StoredRow = {
  profile_visibility?: unknown;
  show_email?: boolean | null;
  show_phone?: boolean | null;
  show_stats?: boolean | null;
};

/** Resolve the effective visibility for a users row (defaults + legacy flags + stored object). */
export function resolveProfileVisibility(row: StoredRow | null | undefined): ProfileVisibility {
  const resolved: ProfileVisibility = { ...PROFILE_VISIBILITY_DEFAULTS };
  if (!row) return resolved;

  // v237 booleans: they could only switch an item ON.
  if (row.show_email === true) resolved.email = true;
  if (row.show_phone === true) resolved.phone = true;
  if (row.show_stats === true) resolved.stats = true;

  const stored = row.profile_visibility;
  if (stored && typeof stored === 'object' && !Array.isArray(stored)) {
    for (const key of PROFILE_VISIBILITY_KEYS) {
      const value = (stored as Record<string, unknown>)[key];
      if (typeof value === 'boolean') resolved[key] = value;
    }
  }
  return resolved;
}

/** Keep only boolean values for known keys, so a client cannot store anything else. */
export function sanitizeProfileVisibility(input: unknown): Partial<ProfileVisibility> {
  const clean: Partial<ProfileVisibility> = {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) return clean;
  for (const key of PROFILE_VISIBILITY_KEYS) {
    const value = (input as Record<string, unknown>)[key];
    if (typeof value === 'boolean') clean[key] = value;
  }
  return clean;
}

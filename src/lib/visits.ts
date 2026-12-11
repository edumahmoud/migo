/**
 * Page-visit counting: the pure parts.
 *
 * What a visit is: one open of a path by one visitor in one hour. What we keep
 * is a count, not a person: the row holds the time, the path, the platform and a
 * rough place, plus a hash that exists only so the same visit is not counted
 * twice. The hash is built on the server from the request and a salt that
 * changes daily, and it is stored as a hash with no identifier beside it.
 *
 * The place comes from Vercel's own geo headers. When a request has none (local
 * dev, a proxy that strips them, an unknown IP) the visit is counted under
 * `UNKNOWN_PLACE` rather than dropped, so the totals still add up.
 */

export const VISIT_PLATFORMS = ['web', 'app'] as const;
export type VisitPlatform = (typeof VISIT_PLATFORMS)[number];

/**
 * Which of our two sites the visit came from: the platform itself, or the
 * download site that carries the app's details and install steps. They are
 * separate projects on separate origins, so the beacon has to say which one it is.
 */
export const VISIT_SITES = ['main', 'download'] as const;
export type VisitSite = (typeof VISIT_SITES)[number];

/** Shown when the request carried no usable country/city. */
export const UNKNOWN_PLACE = 'غير معروف';

export const MAX_PATH_LENGTH = 200;
export const MAX_PLACE_LENGTH = 80;

/** `web`, `app`, or anything else → null (the caller decides the default). */
export function normalizePlatform(value: unknown): VisitPlatform | null {
  const v = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return (VISIT_PLATFORMS as readonly string[]).includes(v) ? (v as VisitPlatform) : null;
}

/**
 * The path we count. Query string and hash are dropped so `/courses?tab=2` and
 * `/courses` are the same page, the value must be a path on this site, and the
 * stored length is bounded.
 */
export function sanitizePath(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  let path = value.trim();
  if (!path) return null;
  const cut = path.search(/[?#]/);
  if (cut >= 0) path = path.slice(0, cut);
  if (!path.startsWith('/')) return null;
  if (path.length > MAX_PATH_LENGTH) return null;
  // A path is text, not a script: keep the characters a real URL uses.
  if (!/^\/[\w\-./%:@!$&'()*+,;=~]*$/.test(path)) return null;
  return path;
}

/** A country/city header value, decoded and trimmed, or the unknown placeholder. */
export function normalizePlace(value: unknown): string {
  if (typeof value !== 'string') return UNKNOWN_PLACE;
  let text = value.trim();
  if (!text) return UNKNOWN_PLACE;
  try {
    text = decodeURIComponent(text);
  } catch {
    // A malformed escape stays as it is; it is a label, not a route.
  }
  text = text.replace(/\s+/g, ' ').trim().slice(0, MAX_PLACE_LENGTH);
  return text || UNKNOWN_PLACE;
}

/** `main`, `download`, or anything else → null (the caller decides the default). */
export function normalizeSite(value: unknown): VisitSite | null {
  const v = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return (VISIT_SITES as readonly string[]).includes(v) ? (v as VisitSite) : null;
}

/** The hour a visit belongs to, as `YYYY-MM-DDTHH` in UTC. */
export function hourBucket(at: Date): string {
  return at.toISOString().slice(0, 13);
}

/**
 * The input to the dedupe hash.
 *
 * This string never reaches the database: the route hashes it and stores only
 * the hash. `visitorHash` is itself computed on the server from the request, so
 * nothing a client sends can decide who is a unique visitor.
 */
export function visitDedupeSource(input: {
  platform: VisitPlatform;
  path: string;
  visitorHash: string;
  at: Date;
  site?: VisitSite;
}): string {
  // The site is part of the key: the same person opening `/` on the platform and
  // `/` on the download site in the same hour is two visits, not one.
  return [input.site ?? 'main', input.platform, input.path, input.visitorHash, hourBucket(input.at)].join('|');
}

/** How far a timezone is from UTC at a given instant, in minutes. */
function timezoneOffsetMinutes(at: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(at);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? '0');
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour') % 24, get('minute'), get('second'));
  return Math.round((asUtc - at.getTime()) / 60_000);
}

/**
 * Start of the current day in Cairo, as an instant. "Today" in the admin card
 * means the user's day, not UTC's: the two differ by two or three hours.
 */
export function cairoDayStart(now: Date = new Date()): Date {
  const offset = timezoneOffsetMinutes(now, 'Africa/Cairo');
  const local = new Date(now.getTime() + offset * 60_000);
  const localMidnightAsUtc = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate());
  return new Date(localMidnightAsUtc - offset * 60_000);
}

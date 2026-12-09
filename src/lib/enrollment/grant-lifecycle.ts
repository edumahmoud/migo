/**
 * How long an admin grant lasts.
 *
 * A grant is a period of access, not a seat for life. The administrator picks
 * the period (a calendar month by default, a calendar year, or a number of
 * days), the badge tells the student when it ends, and the daily cron closes
 * the row once that day passes so the course returns to "available to
 * subscribe".
 *
 * Calendar units, not fixed arithmetic: a grant made on 31 January for one
 * month ends on 28/29 February, and one made on 29 February for a year ends on
 * 28 February. That is what an administrator means by "شهر" and "سنة".
 */

export type GrantDurationUnit = 'month' | 'year' | 'days';

export interface GrantDuration {
  unit: GrantDurationUnit;
  /** Only for unit 'days': how many days the grant lasts (1..MAX_GRANT_DAYS). */
  days?: number;
}

export const DEFAULT_GRANT_DURATION: GrantDuration = { unit: 'month' };

/** Ten years is the ceiling; a longer grant is a typo, not a scholarship. */
export const MAX_GRANT_DAYS = 3650;

/**
 * The administrator types on an Arabic keyboard, so ٣٠ and 30 both have to work.
 * Normalising before anything numeric keeps the API on Latin digits.
 */
export function normalizeDigits(value: string): string {
  return value
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06f0-\u06f9]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
}

/** The reverse, for showing the day count in the same digits as the date beside it. */
export function arabicDigits(value: string): string {
  return value.replace(/[0-9]/g, (d) => String.fromCharCode(0x0660 + Number(d)));
}

const ONE_MONTH_MS = 31 * 24 * 60 * 60 * 1000;
const ONE_YEAR_MS = 366 * 24 * 60 * 60 * 1000;

function addCalendarMonths(from: Date, months: number): Date {
  const end = new Date(from.getTime());
  const day = end.getUTCDate();
  end.setUTCDate(1); // avoid 31 Jan + 1 month rolling into March
  end.setUTCMonth(end.getUTCMonth() + months);
  const lastDayOfTarget = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() + 1, 0)).getUTCDate();
  end.setUTCDate(Math.min(day, lastDayOfTarget));
  return end;
}

/** The instant a grant made at `grantedAt` ends, for the chosen period. */
export function grantExpiryFor(grantedAt: Date, duration: GrantDuration = DEFAULT_GRANT_DURATION): string {
  if (duration.unit === 'days') {
    const days = Number(duration.days);
    const safeDays = Number.isFinite(days) && days > 0 ? Math.min(Math.floor(days), MAX_GRANT_DAYS) : 30;
    return new Date(grantedAt.getTime() + safeDays * 24 * 60 * 60 * 1000).toISOString();
  }
  if (duration.unit === 'year') return addCalendarMonths(grantedAt, 12).toISOString();
  return addCalendarMonths(grantedAt, 1).toISOString();
}

/** A grant with no stated period lasts one calendar month. */
export function grantExpiry(grantedAt: Date): string {
  return grantExpiryFor(grantedAt, DEFAULT_GRANT_DURATION);
}

/** Reads the period the admin form posted; anything unrecognised falls back to a month. */
export function parseGrantDuration(raw: unknown): GrantDuration {
  const body = (raw ?? {}) as { unit?: unknown; days?: unknown };
  const unit = String(body.unit ?? '').trim();
  if (unit === 'year') return { unit: 'year' };
  if (unit === 'days') {
    const days = Number(body.days);
    if (Number.isFinite(days) && days >= 1 && days <= MAX_GRANT_DAYS) {
      return { unit: 'days', days: Math.floor(days) };
    }
    return DEFAULT_GRANT_DURATION;
  }
  return DEFAULT_GRANT_DURATION;
}

/** True while a granted seat is still inside its period. A null expiry is treated as expired. */
export function isGrantActive(grantExpiresAt: string | null | undefined, now: Date = new Date()): boolean {
  if (!grantExpiresAt) return false;
  const end = Date.parse(grantExpiresAt);
  if (Number.isNaN(end)) return false;
  return end > now.getTime();
}

/**
 * Can this student receive a grant for this course?
 *
 * A seat that is already approved is somebody's access — paid, agent-bought or
 * granted — and a grant must never take it over, shorten it or relabel it. The
 * administrator is told which case it is instead.
 */
export type GrantEligibility = 'eligible' | 'already_granted' | 'ineligible_paid';

export function classifyExistingEnrollment(
  current: { status?: string | null; enrollment_method?: string | null } | null | undefined,
): GrantEligibility {
  if (!current) return 'eligible';
  const status = String(current.status ?? '');
  if (status !== 'approved') return 'eligible'; // a closed or pending row can be granted
  return current.enrollment_method === 'admin_grant' ? 'already_granted' : 'ineligible_paid';
}

/** Splits a pasted list of student codes on commas, semicolons, spaces and new lines. */
export function parseStudentCodes(raw: string): string[] {
  return Array.from(
    new Set(
      String(raw ?? '')
        .split(/[\s,;،]+/)
        .map((code) => code.trim().toUpperCase())
        .filter(Boolean),
    ),
  );
}

/** Guards the silly case: an expiry longer than the chosen period is a bug, not a grant. */
export function isPlausibleGrantExpiry(grantedAt: Date, expiresAt: string): boolean {
  const span = Date.parse(expiresAt) - grantedAt.getTime();
  return span > 0 && span <= Math.max(ONE_MONTH_MS, ONE_YEAR_MS, MAX_GRANT_DAYS * 24 * 60 * 60 * 1000);
}

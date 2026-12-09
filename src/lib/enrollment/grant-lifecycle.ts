/**
 * How long an admin grant lasts.
 *
 * A grant is a month of access, not a seat for life: the administrator hands the
 * student one calendar month (the same day next month), the badge tells them
 * when it ends, and the daily cron closes the row once that day passes so the
 * course returns to "available to subscribe".
 *
 * Calendar month, not 30 days: a grant made on 31 January ends on 28/29
 * February, which is what an administrator means by "شهر".
 */

const ONE_MONTH_MS = 31 * 24 * 60 * 60 * 1000;

/** The instant a grant made at `grantedAt` ends: the same day one month later, in UTC. */
export function grantExpiry(grantedAt: Date): string {
  const end = new Date(grantedAt.getTime());
  const day = end.getUTCDate();
  end.setUTCDate(1); // avoid 31 Jan + 1 month rolling into March
  end.setUTCMonth(end.getUTCMonth() + 1);
  const lastDayOfTarget = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() + 1, 0)).getUTCDate();
  end.setUTCDate(Math.min(day, lastDayOfTarget));
  return end.toISOString();
}

/** True while a granted seat is still inside its month. A null expiry is treated as expired. */
export function isGrantActive(grantExpiresAt: string | null | undefined, now: Date = new Date()): boolean {
  if (!grantExpiresAt) return false;
  const end = Date.parse(grantExpiresAt);
  if (Number.isNaN(end)) return false;
  return end > now.getTime();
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

/** Guards the silly case: an expiry further than the longest month away is a bug, not a grant. */
export function isPlausibleGrantExpiry(grantedAt: Date, expiresAt: string): boolean {
  const span = Date.parse(expiresAt) - grantedAt.getTime();
  return span > 0 && span <= ONE_MONTH_MS;
}

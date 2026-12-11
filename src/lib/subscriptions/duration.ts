/**
 * Plan durations are days, not months.
 *
 * A plan row carries `duration_days` (30, 90, 365, or something a teacher typed).
 * Nothing may assume a monthly plan: one month is 30 days and half a month is
 * 15 days, so every month figure the UI shows is derived from the day count.
 */

export const DAYS_PER_MONTH = 30;

/** Days to months, keeping the half month (15 days = 0.5). */
export function monthsFromDays(days: number | null | undefined): number | null {
  if (days === null || days === undefined || !Number.isFinite(days) || days <= 0) return null;
  return Math.round((days / DAYS_PER_MONTH) * 2) / 2;
}

/** "شهر" / "شهر ونصف" / "٣ شهور" — the label a plan's duration should read as. */
export function durationLabelFromDays(days: number | null | undefined): string {
  const months = monthsFromDays(days);
  if (months === null) return '—';
  if (months === 0.5) return 'نصف شهر';
  if (months === 1) return 'شهر';
  if (months === 2) return 'شهرين';
  if (Number.isInteger(months)) return `${months} شهور`;
  return `${months} شهر`;
}

/** The price of a plan expressed per month, for comparing plans of different lengths. */
export function monthlyPrice(price: number | null | undefined, days: number | null | undefined): number | null {
  const months = monthsFromDays(days);
  if (price === null || price === undefined || !Number.isFinite(price) || !months) return null;
  return Math.round((price / months) * 100) / 100;
}

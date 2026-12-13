/**
 * The windows the visits section can show, and the window each one is compared
 * against.
 *
 * A window starts at a Cairo calendar boundary (today, the last seven or thirty
 * days, this month, this year, or a range the admin picks) and the previous window
 * is the same number of milliseconds immediately before it, so a change percentage
 * never compares ten days against thirty-one.
 *
 * Days are Cairo days throughout: the chart draws one point per Cairo day, so a
 * visit never lands on the wrong side of midnight.
 */
export const VISIT_PERIODS = ['day', '7d', '30d', 'month', 'year', 'custom'] as const;
export type VisitPeriod = (typeof VISIT_PERIODS)[number];

export function normalizePeriod(value: unknown): VisitPeriod {
  const v = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return (VISIT_PERIODS as readonly string[]).includes(v) ? (v as VisitPeriod) : 'day';
}

/** The longest custom range we accept, so one request cannot ask for the whole history. */
export const MAX_CUSTOM_DAYS = 366;

const CAIRO = 'Africa/Cairo';
const DAY_MS = 86_400_000;

/** Midnight in Cairo on the given day, as a UTC instant. */
export function cairoStart(date: Date): Date {
  // Cairo has had a stable +02:00 offset since 2023; recompute from the formatter
  // rather than hard-coding, so a future offset change is not a silent bug.
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: CAIRO, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(date);
  const offsetMinutes = cairoOffsetMinutes(date);
  return new Date(Date.parse(`${parts}T00:00:00Z`) - offsetMinutes * 60_000);
}

function cairoOffsetMinutes(date: Date): number {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone: CAIRO, hour12: false,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
  const p = Object.fromEntries(dtf.formatToParts(date).map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second);
  return Math.round((asUtc - date.getTime()) / 60_000);
}

export type Window = { start: Date; end: Date; previousStart: Date };

export type CustomRange = { from?: string | null; to?: string | null };

/**
 * The Cairo midnight that starts a `YYYY-MM-DD`, or null when the value is not a
 * date at all. Noon is used as the instant, so a timezone offset can never move the
 * answer onto the day before.
 */
export function parseCairoDate(value: unknown): Date | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return null;
  const noon = new Date(`${trimmed}T12:00:00Z`);
  if (Number.isNaN(noon.getTime())) return null;
  return cairoStart(noon);
}

/** The Cairo midnight `days` whole days before the one `now` falls in. */
function cairoDayStartBack(now: Date, days: number): Date {
  return cairoStart(new Date(cairoStart(now).getTime() + DAY_MS / 2 - days * DAY_MS));
}

/**
 * The window a period covers right now, and the equal-length window before it.
 *
 * `custom` takes two `YYYY-MM-DD` dates in Cairo and includes the second day whole.
 * An unusable range falls back to the last seven days rather than throwing, because
 * a mistyped date must never blank the screen; a range longer than
 * MAX_CUSTOM_DAYS is clamped to its most recent MAX_CUSTOM_DAYS days.
 */
export function periodWindow(period: VisitPeriod, now: Date = new Date(), custom?: CustomRange): Window {
  const customWindow = (): Window | null => {
    const from = parseCairoDate(custom?.from);
    const to = parseCairoDate(custom?.to);
    if (!from || !to) return null;
    let start = from;
    const end = new Date(to.getTime() + DAY_MS);
    if (end.getTime() <= start.getTime()) return null;
    const cap = MAX_CUSTOM_DAYS * DAY_MS;
    if (end.getTime() - start.getTime() > cap) start = new Date(end.getTime() - cap);
    return { start, end, previousStart: new Date(start.getTime() - (end.getTime() - start.getTime())) };
  };

  if (period === 'custom') {
    const window = customWindow();
    if (window) return window;
  }

  if (period === '7d' || (period === 'custom' && !customWindow())) {
    const start = cairoDayStartBack(now, 6);
    const end = now;
    const length = end.getTime() - start.getTime();
    return { start, end, previousStart: new Date(start.getTime() - length) };
  }

  if (period === '30d') {
    const start = cairoDayStartBack(now, 29);
    const end = now;
    const length = end.getTime() - start.getTime();
    return { start, end, previousStart: new Date(start.getTime() - length) };
  }

  const start = (() => {
    if (period === 'day') return cairoStart(now);
    if (period === 'month') {
      const parts = new Intl.DateTimeFormat('en-CA', { timeZone: CAIRO, year: 'numeric', month: '2-digit' })
        .format(now)
        .split('-');
      return cairoStart(new Date(Date.UTC(+parts[0], +parts[1] - 1, 1)));
    }
    const year = new Intl.DateTimeFormat('en-CA', { timeZone: CAIRO, year: 'numeric' }).format(now);
    return cairoStart(new Date(Date.UTC(+year, 0, 1)));
  })();
  const end = now;
  const length = end.getTime() - start.getTime();
  return { start, end, previousStart: new Date(start.getTime() - length) };
}

export type Delta = { pct: number | null; direction: 'up' | 'down' | 'flat' | 'none' };

/**
 * The change against the previous window. `null` when the previous window had
 * nothing to compare against — a percentage off zero is not a percentage.
 */
export function changePct(current: number, previous: number): Delta {
  if (previous <= 0) return { pct: null, direction: 'none' };
  const pct = Math.round(((current - previous) / previous) * 100);
  return { pct, direction: pct > 0 ? 'up' : pct < 0 ? 'down' : 'flat' };
}

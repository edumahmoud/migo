/**
 * The three windows the visits section can show, and the window each one is
 * compared against.
 *
 * A window starts at a Cairo calendar boundary (today, this month, this year) and
 * the previous window is the same number of milliseconds immediately before it,
 * so a change percentage never compares ten days against thirty-one.
 */
export const VISIT_PERIODS = ['day', 'month', 'year'] as const;
export type VisitPeriod = (typeof VISIT_PERIODS)[number];

export function normalizePeriod(value: unknown): VisitPeriod {
  const v = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return (VISIT_PERIODS as readonly string[]).includes(v) ? (v as VisitPeriod) : 'day';
}

const CAIRO = 'Africa/Cairo';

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

/** The window a period covers right now, and the equal-length window before it. */
export function periodWindow(period: VisitPeriod, now: Date = new Date()): Window {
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

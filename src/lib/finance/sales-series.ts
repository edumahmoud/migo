/**
 * The sales series behind the total-sales card's trend line.
 *
 * The card's figure is the sum of every ledger row in the window, so the line
 * has to be built from exactly those rows: each point is the sum of the same
 * field the total uses (`subscription_total`, falling back to `gross_amount`).
 * If the two ever disagree the line and the figure would tell different stories,
 * which is worse than no line at all — hence `reconcilesWithTotal`.
 *
 * Points are equal widths in time, never "the days that had sales". A range is
 * cut into at most MAX_POINTS buckets of the same number of days, so two days a
 * month apart are never drawn as neighbours and an empty stretch keeps its
 * width instead of collapsing. Short ranges become plain daily points.
 *
 * Pure and dependency-free so it can be tested without a renderer.
 */

export type SalesSeriesInput = {
  created_at?: string | null;
  subscription_total?: number | string | null;
  gross_amount?: number | string | null;
};

export type SalesSeriesPoint = {
  /** First day of the bucket (YYYY-MM-DD), in UTC like the server's date filter. */
  day: string;
  total: number;
  /** How many days this point covers: 1 for a daily point. */
  days: number;
};

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;
/** Most points a card-wide line can carry and still read as a shape. */
const MAX_POINTS = 60;

const toUtc = (day: string) => Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)));
const fromUtc = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const round2 = (n: number) => Math.round(n * 100) / 100;

export function buildSalesSeries(rows: readonly SalesSeriesInput[] | null | undefined): SalesSeriesPoint[] {
  const byDay = new Map<string, number>();
  for (const row of rows ?? []) {
    const day = String(row?.created_at ?? '').slice(0, 10);
    if (!DAY.test(day)) continue;
    const raw = row.subscription_total ?? row.gross_amount ?? 0;
    const amount = Number(raw);
    byDay.set(day, (byDay.get(day) ?? 0) + (Number.isFinite(amount) ? amount : 0));
  }
  if (byDay.size === 0) return [];

  const days = [...byDay.keys()].sort();
  const first = toUtc(days[0]);
  const last = toUtc(days[days.length - 1]);
  const spanDays = Math.round((last - first) / DAY_MS) + 1;
  const bucketDays = Math.max(1, Math.ceil(spanDays / MAX_POINTS));
  const bucketCount = Math.ceil(spanDays / bucketDays);

  const sums = new Map<number, number>();
  for (const [day, total] of byDay) {
    const offset = Math.round((toUtc(day) - first) / DAY_MS);
    const index = Math.floor(offset / bucketDays);
    sums.set(index, (sums.get(index) ?? 0) + total);
  }

  const out: SalesSeriesPoint[] = [];
  for (let i = 0; i < bucketCount; i += 1) {
    out.push({ day: fromUtc(first + i * bucketDays * DAY_MS), total: round2(sums.get(i) ?? 0), days: bucketDays });
  }
  return out;
}

export function seriesTotal(series: readonly SalesSeriesPoint[]): number {
  return round2(series.reduce((acc, p) => acc + p.total, 0));
}

/**
 * True only when the line adds up to the figure on the card. A row with an
 * unusable date, a field the server summed but did not send, or any other drift
 * makes this false, and the card then shows the figure without a line.
 */
export function reconcilesWithTotal(series: readonly SalesSeriesPoint[], total: string | number | null | undefined): boolean {
  const target = Number(total);
  if (!Number.isFinite(target) || series.length === 0) return false;
  return Math.abs(seriesTotal(series) - target) < 0.005;
}

/** True when the line would say something: at least two points that differ. */
export function hasTrend(series: readonly SalesSeriesPoint[]): boolean {
  return series.length >= 2 && series.some((p) => p.total !== series[0].total);
}

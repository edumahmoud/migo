/**
 * The sales series behind the total-sales card's trend line.
 *
 * The card's figure is the sum of every ledger row in the window, so the line
 * has to be built from exactly those rows: one point per day, each point the
 * sum of the same field the total uses (`subscription_total`, falling back to
 * `gross_amount`). If the two ever disagree the line and the figure would tell
 * different stories, which is worse than no line at all.
 *
 * Pure and dependency-free so it can be tested without a renderer.
 */

export type SalesSeriesInput = {
  created_at?: string | null;
  subscription_total?: number | string | null;
  gross_amount?: number | string | null;
};

export type SalesSeriesPoint = { day: string; total: number };

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Longest span that gets empty days filled in; beyond it the days stand as they are. */
const MAX_FILLED_DAYS = 120;

const toUtc = (day: string) => Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)));
const fromUtc = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/**
 * One point per calendar day (the date part of `created_at`, the same boundary
 * the server's date filter uses), oldest first. Days with no sale in the middle
 * of the range are kept as zero: a line that skips them would draw two distant
 * days as neighbours and claim a shape the ledger does not have.
 */
export function buildSalesSeries(rows: readonly SalesSeriesInput[] | null | undefined): SalesSeriesPoint[] {
  const byDay = new Map<string, number>();
  for (const row of rows ?? []) {
    const day = String(row?.created_at ?? '').slice(0, 10);
    if (!DAY.test(day)) continue;
    const raw = row.subscription_total ?? row.gross_amount ?? 0;
    const amount = Number(raw);
    byDay.set(day, (byDay.get(day) ?? 0) + (Number.isFinite(amount) ? amount : 0));
  }
  const days = [...byDay.keys()].sort();
  if (days.length === 0) return [];

  const first = toUtc(days[0]);
  const last = toUtc(days[days.length - 1]);
  const spanDays = Math.round((last - first) / 86_400_000) + 1;
  const round2 = (n: number) => Math.round(n * 100) / 100;

  if (spanDays > MAX_FILLED_DAYS) {
    return days.map((day) => ({ day, total: round2(byDay.get(day) ?? 0) }));
  }

  const out: SalesSeriesPoint[] = [];
  for (let ms = first; ms <= last; ms += 86_400_000) {
    const day = fromUtc(ms);
    out.push({ day, total: round2(byDay.get(day) ?? 0) });
  }
  return out;
}

/** True when the line would say something: at least two days to draw between. */
export function hasTrend(series: readonly SalesSeriesPoint[]): boolean {
  return series.length >= 2 && series.some((p) => p.total !== series[0].total);
}

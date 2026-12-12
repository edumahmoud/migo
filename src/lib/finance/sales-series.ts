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

/** One point per calendar day (the date part of `created_at`), oldest first. */
export function buildSalesSeries(rows: readonly SalesSeriesInput[] | null | undefined): SalesSeriesPoint[] {
  const byDay = new Map<string, number>();
  for (const row of rows ?? []) {
    const day = String(row?.created_at ?? '').slice(0, 10);
    if (!DAY.test(day)) continue;
    const raw = row.subscription_total ?? row.gross_amount ?? 0;
    const amount = Number(raw);
    byDay.set(day, (byDay.get(day) ?? 0) + (Number.isFinite(amount) ? amount : 0));
  }
  return [...byDay.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([day, total]) => ({ day, total: Math.round(total * 100) / 100 }));
}

/** True when the line would say something: at least two days to draw between. */
export function hasTrend(series: readonly SalesSeriesPoint[]): boolean {
  return series.length >= 2 && series.some((p) => p.total !== series[0].total);
}

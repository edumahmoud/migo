/**
 * Series for the numbers on a stat card.
 *
 * The figure and the line have to agree, so a card that shows a running total
 * gets a running total: the value at the end of each of the last `buckets`
 * months, counted from the same rows the figure came from. The last point is
 * therefore the number printed on the card.
 *
 * Fewer than two points, or all zeros, is left to the sparkline, which draws a
 * quiet baseline instead of inventing a shape.
 */
export function cumulativeByMonth(dates: (string | null | undefined)[], buckets = 12): number[] {
  const times = dates
    .map((d) => (d ? new Date(d).getTime() : NaN))
    .filter((t) => Number.isFinite(t))
    .sort((a, b) => a - b);

  if (times.length === 0) return [];

  const now = new Date();
  const points: number[] = [];
  let seen = 0;
  for (let i = buckets - 1; i >= 0; i -= 1) {
    const cut = new Date(now.getFullYear(), now.getMonth() - i + 1, 1).getTime();
    while (seen < times.length && times[seen] < cut) seen += 1;
    points.push(seen);
  }
  return points;
}

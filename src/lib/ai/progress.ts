/**
 * How far along an AI job looks while it runs.
 *
 * The bar is driven by the clock, because the server sends nothing until the job
 * is done. The old curve divided elapsed time by an estimate that grew with
 * elapsed time, which made the ratio FALL once the estimate was passed: 95% at
 * 60s, 92% at 62s, 60% at 90s. A bar that walks backwards reads as "it broke".
 *
 * This curve only ever rises: 0% at the start, about 90% at the estimate, and it
 * approaches 98% without ever reaching it, so a slow job still looks alive and a
 * finished one is only completed by the caller.
 */

/** The share of the bar filled at the estimate: 90%. */
const AT_ESTIMATE = 0.9;

/** The bar never shows more than this until the job actually finishes. */
export const MAX_RUNNING_PERCENT = 98;

/** -ln(1 - 0.9), so the curve passes through 90% exactly at the estimate. */
const RATE = -Math.log(1 - AT_ESTIMATE);

/**
 * Percent for a job that has been running for `elapsedMs`.
 *
 * Monotonic by construction: the exponent only grows as elapsed time grows, and
 * nothing here depends on a value that itself changes with time.
 */
export function progressPercent(elapsedMs: number, estimatedMs: number): number {
  if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) return 0;
  const estimate = Number.isFinite(estimatedMs) && estimatedMs > 0 ? estimatedMs : 60_000;
  const fraction = 1 - Math.exp(-RATE * (elapsedMs / estimate));
  return Math.min(Math.round(fraction * MAX_RUNNING_PERCENT), MAX_RUNNING_PERCENT);
}

/** Keep the highest value seen: a re-render must never move the bar back. */
export function keepHighest(previous: number, next: number): number {
  return next > previous ? next : previous;
}

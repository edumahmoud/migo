/**
 * How much model time a request may spend.
 *
 * The function is capped at 60s on this plan. The AI layer used to take a flat
 * 53s budget that started only after auth, the section gate, the coin hold and a
 * profile read — so those seconds were spent twice: once for real, and once out
 * of the 60s the platform allows. When the total crossed 60s the platform killed
 * the function mid-flight and no response was ever written, which is what a user
 * sees as "it never finishes".
 *
 * The budget is now what is actually left, minus room to save the result and
 * write the response.
 */

/** The platform's ceiling for this function. */
export const FUNCTION_CEILING_MS = 60_000;

/** Kept back for the database write and the response itself. */
export const RESPONSE_RESERVE_MS = 5_000;

/** Below this there is no point starting a model call: answer "try again" instead. */
export const MIN_AI_BUDGET_MS = 15_000;

/** The most the AI layer will ever be handed, whatever the clock says. */
export const MAX_AI_BUDGET_MS = 53_000;

/**
 * What is left for the model after `elapsedMs` of this request.
 *
 * Zero means "do not start": there is no honest way to finish inside the ceiling,
 * so the route answers with a retry message instead of being killed mid-call.
 */
export function aiBudgetFor(elapsedMs: number): number {
  const spent = Number.isFinite(elapsedMs) && elapsedMs > 0 ? elapsedMs : 0;
  const remaining = FUNCTION_CEILING_MS - RESPONSE_RESERVE_MS - spent;
  if (remaining < MIN_AI_BUDGET_MS) return 0;
  return Math.min(remaining, MAX_AI_BUDGET_MS);
}

/**
 * Absolute time (epoch ms) by which a chunked job must stop, leaving the same
 * reserve for saving and responding.
 */
export function refineDeadlineFor(startedAt: number, now: number = Date.now()): number {
  const budget = aiBudgetFor(now - startedAt);
  if (budget === 0) return now;
  return now + Math.max(MIN_AI_BUDGET_MS, budget - 3_000);
}

/** True when the model was cut short: the text is real but not the whole answer. */
export function partialNotice(): { partial: true; warning: string } {
  return {
    partial: true,
    warning: 'النص اللي وصل جزئي لأن المعالجة أخدت وقت أطول من المتاح. جرّب تاني، ولو تكرر قسّم الملف لأجزاء أصغر.',
  };
}

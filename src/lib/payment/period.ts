// ============================================================
// Subscription period resolution for activation fallbacks
// ============================================================
// The RPC path (activate_subscription_after_payment) reads the period from
// orders.plan_duration_days. The direct-enrollment fallbacks used to hardcode
// 30 days, which silently under-delivers any plan that is not monthly.
// Every fallback now resolves the period the same way the RPC does.
// ============================================================

export const DEFAULT_PERIOD_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;

/** ISO timestamp `days` after `fromMs` (defaults to now). */
export function periodEndFromDays(days: number, fromMs: number = Date.now()): string {
  return new Date(fromMs + days * DAY_MS).toISOString();
}

/**
 * Period length for an order: the order's own snapshot first, then the plan's
 * duration, then the monthly default.
 */
export function resolveOrderPeriodDays(
  order: { plan_duration_days?: number | null } | null | undefined,
  planDurationDays?: number | null
): number {
  for (const candidate of [order?.plan_duration_days, planDurationDays]) {
    const n = Number(candidate);
    if (Number.isFinite(n) && n > 0) return Math.trunc(n);
  }
  return DEFAULT_PERIOD_DAYS;
}

type QueryClient = {
  from: (table: string) => any;
};

/**
 * Resolves the period for an order, looking up the subject's plan when the
 * order carries no duration snapshot. Never throws: a lookup failure falls
 * back to the monthly default rather than blocking activation.
 */
export async function resolveOrderPeriodDaysForSubject(
  client: QueryClient,
  order: { plan_duration_days?: number | null; subject_id?: string | null } | null | undefined
): Promise<number> {
  if (order?.plan_duration_days != null) return resolveOrderPeriodDays(order);

  if (order?.subject_id) {
    try {
      const { data } = await client
        .from('subject_subscription_plans')
        .select('duration_days')
        .eq('subject_id', order.subject_id)
        .eq('is_active', true)
        .limit(1)
        .maybeSingle();
      const days = (data as { duration_days?: number | null } | null)?.duration_days ?? null;
      return resolveOrderPeriodDays(order, days);
    } catch {
      // fall through to the default
    }
  }

  return resolveOrderPeriodDays(order);
}

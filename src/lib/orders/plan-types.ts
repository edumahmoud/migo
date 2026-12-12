const STANDARD_PLAN_TYPES = ['monthly', 'term', 'yearly'] as const;
export type PlanType = (typeof STANDARD_PLAN_TYPES)[number] | 'custom';

type Plan = { period_type: PlanType };

export function hasRepeatedStandardPlan(plans: readonly Plan[]): boolean {
  const standard = plans.filter(({ period_type }) => period_type !== 'custom');
  return new Set(standard.map(({ period_type }) => period_type)).size !== standard.length;
}

export function nextPlanType(plans: readonly Plan[]): PlanType {
  const used = new Set(plans.map(({ period_type }) => period_type));
  return STANDARD_PLAN_TYPES.find((type) => !used.has(type)) ?? 'custom';
}

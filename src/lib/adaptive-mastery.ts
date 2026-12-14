/**
 * Mastery from the per-question correctness the app already stores.
 *
 * Every graded quiz answer in `scores.user_answers` says whether one question was right. That is
 * the only evidence we use: no teacher tagging, no extra questions to the student. A lesson's
 * skill takes its evidence from the quizzes attached to that lesson; a unit's skill from the
 * quizzes attached to the unit, so a unit figure is never only the sum of its lessons.
 *
 * Three rules keep the number honest:
 *  - recent answers count for more than old ones (a half-life of 30 days), so a student who has
 *    since improved is not held down by a bad month;
 *  - the reported mastery is the Wilson lower bound, not the raw ratio, so three lucky answers
 *    cannot read as mastery;
 *  - nothing is reported at all until there are at least three answers across at least two
 *    sittings. Below that the honest answer is «أدلة غير كافية», not 0% or 100%.
 */

export type Answer = { isCorrect: boolean; at: string };

export type Sitting = { completedAt: string; answers: Answer[] };

export type Mastery = {
  status: 'insufficient' | 'measured';
  evidenceCount: number;
  sittingCount: number;
  correctCount: number;
  accuracy: number | null;
  mastery: number | null;
  low: number | null;
  high: number | null;
};

export const MIN_EVIDENCE = 3;
export const MIN_SITTINGS = 2;
/** A month-old answer counts half as much as today's. */
export const HALF_LIFE_DAYS = 30;
const Z = 1.96;

export const INSUFFICIENT: Mastery = {
  status: 'insufficient',
  evidenceCount: 0,
  sittingCount: 0,
  correctCount: 0,
  accuracy: null,
  mastery: null,
  low: null,
  high: null,
};

/** How much one answer counts, by how old it is when we look. */
export function recencyWeight(at: string, now: Date): number {
  const then = new Date(at).getTime();
  if (!Number.isFinite(then)) return 1;
  const days = Math.max(0, (now.getTime() - then) / 86_400_000);
  return Math.max(0.05, Math.pow(0.5, days / HALF_LIFE_DAYS));
}

/** Wilson score interval for a proportion, at 95%. */
export function wilson(successes: number, total: number, z = Z): { low: number; high: number } {
  if (total <= 0) return { low: 0, high: 1 };
  const p = successes / total;
  const z2 = z * z;
  const denominator = 1 + z2 / total;
  const centre = p + z2 / (2 * total);
  const spread = z * Math.sqrt((p * (1 - p)) / total + z2 / (4 * total * total));
  return {
    low: Math.max(0, (centre - spread) / denominator),
    high: Math.min(1, (centre + spread) / denominator),
  };
}

/**
 * The mastery of one skill from the sittings that fed it.
 *
 * `mastery` is a 0..1 figure: the Wilson lower bound of the recency-weighted accuracy. The
 * caller decides what to do with it; nothing here changes a student's path.
 */
export function masteryOf(sittings: Sitting[], now: Date = new Date()): Mastery {
  let evidenceCount = 0;
  let correctCount = 0;
  let weightedCorrect = 0;
  let weightedTotal = 0;
  let sittingCount = 0;

  for (const sitting of sittings) {
    if (!sitting.answers.length) continue;
    sittingCount += 1;
    for (const answer of sitting.answers) {
      const weight = recencyWeight(sitting.completedAt, now);
      evidenceCount += 1;
      weightedTotal += weight;
      if (answer.isCorrect) {
        correctCount += 1;
        weightedCorrect += weight;
      }
    }
  }

  if (evidenceCount < MIN_EVIDENCE || sittingCount < MIN_SITTINGS || weightedTotal <= 0) {
    return {
      ...INSUFFICIENT,
      evidenceCount,
      sittingCount,
      correctCount,
    };
  }

  const accuracy = weightedCorrect / weightedTotal;
  const { low, high } = wilson(weightedCorrect, weightedTotal);
  return {
    status: 'measured',
    evidenceCount,
    sittingCount,
    correctCount,
    accuracy,
    mastery: low,
    low,
    high,
  };
}

/** The three bands the teacher panel and, later, the branch rule read. */
export type Band = 'needs-work' | 'developing' | 'secure';

export function bandOf(mastery: Mastery): Band | null {
  if (mastery.status !== 'measured' || mastery.mastery === null) return null;
  if (mastery.mastery < 0.5) return 'needs-work';
  if (mastery.mastery < 0.75) return 'developing';
  return 'secure';
}

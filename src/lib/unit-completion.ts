/**
 * When a unit counts as complete.
 *
 * The rule, in one place so the server, the gates endpoint and the screens cannot disagree:
 *
 *   - The unit's percentage comes from its quizzes. Every quiz attached to the unit (a unit quiz, or a
 *     quiz on one of the unit's lessons) counts once, at the student's best attempt on it; a quiz the
 *     student never took counts as 0. The unit's percentage is the average of those.
 *   - If the unit has no quizzes at all, its percentage is the share of its lessons the student has
 *     completed.
 *   - With `pass_threshold` set, the unit is complete when that percentage reaches the threshold.
 *   - With no threshold, the unit is complete when every one of its lessons is completed - exactly the
 *     behaviour that existed before thresholds were read.
 *
 * The «الوحدة التالية» gate asks this same question, so a held unit is held for the reason it is
 * incomplete.
 */

export type UnitLike = { id: string; pass_threshold?: number | null };
export type UnitLesson = { id: string; unit_id?: string | null };
export type UnitQuiz = { id: string; lesson_id?: string | null; unit_id?: string | null; pass_threshold?: number | null };
export type Attempt = { quiz_id: string; score: number | null; total: number | null };

export type UnitState = { pct: number; complete: boolean; source: 'quizzes' | 'lessons' };

const bestPct = (scores: Attempt[], quizId: string): number | null => {
  let best: number | null = null;
  for (const s of scores) {
    if (s.quiz_id !== quizId) continue;
    const total = Number(s.total ?? 0);
    if (total <= 0) continue;
    const pct = (Number(s.score ?? 0) / total) * 100;
    if (best === null || pct > best) best = pct;
  }
  return best;
};

/** The completion state of one unit for one student. */
export function unitState(params: {
  unit: UnitLike;
  lessons: UnitLesson[];
  quizzes: UnitQuiz[];
  scores: Attempt[];
  completedLessonIds: Set<string>;
}): UnitState {
  const { unit, lessons, quizzes, scores, completedLessonIds } = params;
  const unitLessons = lessons.filter((l) => (l.unit_id ?? null) === unit.id);
  const attached = quizzes.filter(
    (q) => q.unit_id === unit.id || (q.lesson_id ? unitLessons.some((l) => l.id === q.lesson_id) : false),
  );

  const allLessonsDone = unitLessons.length > 0 && unitLessons.every((l) => completedLessonIds.has(l.id));

  if (attached.length > 0) {
    const sum = attached.reduce((acc, q) => acc + (bestPct(scores, q.id) ?? 0), 0);
    const pct = sum / attached.length;
    const threshold = typeof unit.pass_threshold === 'number' ? unit.pass_threshold : null;
    return {
      pct,
      complete: threshold === null ? allLessonsDone : pct >= threshold,
      source: 'quizzes',
    };
  }

  const pct = unitLessons.length > 0 ? (unitLessons.filter((l) => completedLessonIds.has(l.id)).length / unitLessons.length) * 100 : 0;
  const threshold = typeof unit.pass_threshold === 'number' ? unit.pass_threshold : null;
  return {
    pct,
    complete: threshold === null ? allLessonsDone : pct >= threshold,
    source: 'lessons',
  };
}

/** Every unit's completion state for one student. */
export function unitsState(params: {
  units: UnitLike[];
  lessons: UnitLesson[];
  quizzes: UnitQuiz[];
  scores: Attempt[];
  completedLessonIds: Set<string>;
}): Map<string, UnitState> {
  const out = new Map<string, UnitState>();
  for (const unit of params.units) out.set(unit.id, unitState({ ...params, unit }));
  return out;
}

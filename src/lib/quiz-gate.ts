/**
 * What a gate quiz blocks, and when a student has passed it.
 *
 * Kept pure so the rule is one function to read and one to test. The student screens ask these
 * questions; nothing here touches the database.
 *
 * Modes:
 *   warn         — nothing is blocked; the screen may show a warning, and that is the default.
 *   next_lesson  — the next lesson in the same unit stays locked until the gate quiz is passed.
 *   next_unit    — every later unit stays locked until the gate quiz is passed.
 */
export type GateMode = 'warn' | 'next_lesson' | 'next_unit';

export const GATE_MODES: GateMode[] = ['warn', 'next_lesson', 'next_unit'];

export function normalizeGateMode(value: unknown): GateMode {
  const v = typeof value === 'string' ? value.trim() : '';
  return (GATE_MODES as string[]).includes(v) ? (v as GateMode) : 'warn';
}

/**
 * The mark a quiz result has to reach. One number for the whole app: 60, the same default the database
 * gives a quiz that sets none (v320). Lesson completion and the gate both ask this function, so a quiz
 * cannot open its gate at one mark and complete its lesson at another.
 */
export const DEFAULT_PASS_THRESHOLD = 60;

/** A quiz result counts as a pass at the quiz's own threshold, or at DEFAULT_PASS_THRESHOLD when it sets none. */
export function isPass(score: number | null | undefined, total: number | null | undefined, threshold: number | null | undefined): boolean {
  if (!total || total <= 0) return false;
  const pct = ((score ?? 0) / total) * 100;
  const bar = typeof threshold === 'number' && threshold > 0 && threshold <= 100 ? threshold : DEFAULT_PASS_THRESHOLD;
  return pct >= bar;
}

export type GateQuiz = {
  id: string;
  lesson_id?: string | null;
  unit_id?: string | null;
  is_gate?: boolean | null;
  gate_mode?: string | null;
  pass_threshold?: number | null;
};

export type GateResult = { passed: boolean; score: number | null; total: number | null; mode: GateMode };

/** The best attempt for one quiz, by percentage, or null when the student never took it. */
export function bestAttempt(
  scores: Array<{ quiz_id: string; score: number | null; total: number | null }>,
  quizId: string,
): { score: number; total: number } | null {
  let best: { score: number; total: number; pct: number } | null = null;
  for (const s of scores) {
    if (s.quiz_id !== quizId) continue;
    const total = Number(s.total ?? 0);
    if (total <= 0) continue;
    const score = Number(s.score ?? 0);
    const pct = score / total;
    if (!best || pct > best.pct) best = { score, total, pct };
  }
  return best ? { score: best.score, total: best.total } : null;
}

/** The gate result for one quiz: passed or not, and what it blocks. A quiz that is not a gate never blocks. */
export function gateResult(
  quiz: GateQuiz,
  scores: Array<{ quiz_id: string; score: number | null; total: number | null }>,
): GateResult {
  const mode = normalizeGateMode(quiz.gate_mode);
  if (quiz.is_gate !== true || mode === 'warn') {
    return { passed: true, score: null, total: null, mode: 'warn' };
  }
  const best = bestAttempt(scores, quiz.id);
  return {
    passed: best ? isPass(best.score, best.total, quiz.pass_threshold) : false,
    score: best?.score ?? null,
    total: best?.total ?? null,
    mode,
  };
}

/**
 * Which units and lessons a student may open.
 *
 * A unit or lesson stays open unless a gate quiz that comes before it is unpassed and its mode
 * says it blocks. `next_lesson` locks the lessons after the gated one inside the same unit;
 * `next_unit` locks every unit after the gated one. `warn` locks nothing.
 */
export function lockedByGate(params: {
  units: Array<{ id: string }>;
  lessons: Array<{ id: string; unit_id?: string | null }>;
  quizzes: GateQuiz[];
  scores: Array<{ quiz_id: string; score: number | null; total: number | null }>;
}): { units: Set<string>; lessons: Set<string> } {
  const { units, lessons, quizzes, scores } = params;
  const lockedUnits = new Set<string>();
  const lockedLessons = new Set<string>();

  for (const quiz of quizzes) {
    const result = gateResult(quiz, scores);
    if (result.passed || result.mode === 'warn') continue;

    if (result.mode === 'next_lesson' && quiz.lesson_id) {
      // Everything after this lesson inside its unit waits for the pass.
      const unitLessons = lessons.filter((l) => (l.unit_id ?? null) === (quiz.unit_id ?? null));
      const at = unitLessons.findIndex((l) => l.id === quiz.lesson_id);
      if (at >= 0) for (const l of unitLessons.slice(at + 1)) lockedLessons.add(l.id);
    }

    if (result.mode === 'next_unit') {
      const anchorUnit = quiz.unit_id
        ?? (quiz.lesson_id ? lessons.find((l) => l.id === quiz.lesson_id)?.unit_id ?? null : null);
      const at = anchorUnit ? units.findIndex((u) => u.id === anchorUnit) : -1;
      if (at >= 0) for (const u of units.slice(at + 1)) lockedUnits.add(u.id);
    }
  }

  return { units: lockedUnits, lessons: lockedLessons };
}

/**
 * The server side of the same rule the student screens draw.
 *
 * `src/lib/quiz-gate.ts` holds the rule in one pure function. This module feeds it the real rows for
 * one student and one subject, so a route can refuse a locked lesson or quiz instead of trusting the
 * browser. Both sides call the same function, so they cannot disagree about what is locked.
 *
 * What is locked:
 *   - gate quizzes (is_gate) in the subject: `next_lesson` holds the lessons after the gated one inside
 *     its unit, `next_unit` holds every later unit, `warn` holds nothing. This applies whenever the
 *     teacher made a quiz a gate, whatever the subject's progression switch says.
 *   - prerequisite lessons (lessons.prerequisite_lesson_id): a lesson waits until the student has
 *     completed the lesson it names. This is the linear path and only applies when the subject has
 *     `lesson_progression_enabled` on; with it off nothing extra is locked, exactly as before.
 */
import { lockedByGate, type GateQuiz } from '@/lib/quiz-gate';
import { unitsState } from '@/lib/unit-completion';
import type { supabaseServer as SupabaseServerClient } from '@/lib/supabase-server';

type Server = typeof SupabaseServerClient;

export type LockReason = 'gate' | 'prerequisite';

export type StudentLocks = {
  lessons: Set<string>;
  units: Set<string>;
  reasons: Map<string, LockReason>;
};

const EMPTY: StudentLocks = { lessons: new Set(), units: new Set(), reasons: new Map() };

type LessonRow = { id: string; unit_id?: string | null; prerequisite_lesson_id?: string | null };

/**
 * Every lesson and unit this student may not open in this subject right now.
 * Returns empty sets when the student is not enrolled, so callers keep their own access rules.
 */
export async function loadStudentLocks(
  supabase: Server,
  params: { studentId: string; subjectId: string; lessons?: LessonRow[] },
): Promise<StudentLocks> {
  const { studentId, subjectId } = params;

  const [subjectRes, unitsRes, lessonsRes, quizzesRes] = await Promise.all([
    supabase.from('subjects').select('id, lesson_progression_enabled').eq('id', subjectId).maybeSingle(),
    supabase.from('lesson_units').select('id, order_index').eq('subject_id', subjectId).order('order_index', { ascending: true }),
    params.lessons
      ? Promise.resolve({ data: params.lessons as LessonRow[] })
      : supabase.from('lessons').select('id, unit_id, order_index, prerequisite_lesson_id').eq('subject_id', subjectId).order('order_index', { ascending: true }),
    supabase.from('quizzes').select('id, lesson_id, unit_id, is_gate, gate_mode, pass_threshold').eq('subject_id', subjectId).eq('is_gate', true),
  ]);

  const quizzes = (quizzesRes.data ?? []) as GateQuiz[];
  const lessons = (lessonsRes.data ?? []) as LessonRow[];
  const units = (unitsRes.data ?? []) as Array<{ id: string; order_index?: number }>;

  const result: StudentLocks = { lessons: new Set(), units: new Set(), reasons: new Map() };
  if (quizzes.length === 0 && lessons.length === 0) return result;

  const quizIds = quizzes.map((q) => q.id);
  const scores = quizIds.length
    ? ((await supabase.from('scores').select('quiz_id, score, total').eq('student_id', studentId).in('quiz_id', quizIds)).data ?? [])
    : [];

  // The unit's own threshold decides whether it is complete, and «الوحدة التالية» asks that same
  // question: a held unit is held for the reason it is incomplete.
  const completedLessonIds = new Set<string>(
    (((await supabase
      .from('lesson_progress')
      .select('lesson_id, status')
      .eq('student_id', studentId)
      .eq('subject_id', subjectId)
      .eq('status', 'completed')).data ?? []) as Array<{ lesson_id: string }>).map((r) => r.lesson_id),
  );
  const unitRows = ((await supabase.from('lesson_units').select('id, pass_threshold').eq('subject_id', subjectId)).data ?? []) as Array<{ id: string; pass_threshold?: number | null }>;
  const states = unitsState({
    units: unitRows.length ? unitRows : units,
    lessons,
    quizzes,
    scores: scores as Array<{ quiz_id: string; score: number | null; total: number | null }>,
    completedLessonIds,
  });
  const quizzesForLocks = quizzes.map((q) => {
    if ((q.gate_mode ?? 'warn') !== 'next_unit') return q;
    const anchorUnit = q.unit_id ?? (q.lesson_id ? lessons.find((l) => l.id === q.lesson_id)?.unit_id ?? null : null);
    const state = anchorUnit ? states.get(anchorUnit) : undefined;
    // A complete anchor unit opens the next one even if the quiz mark alone would not.
    return state?.complete ? { ...q, gate_mode: 'warn' as const } : q;
  });

  if (quizzes.length) {
    const gate = lockedByGate({ units, lessons, quizzes: quizzesForLocks, scores: scores as Array<{ quiz_id: string; score: number | null; total: number | null }> });
    for (const id of gate.lessons) { result.lessons.add(id); result.reasons.set('lesson:' + id, 'gate'); }
    for (const id of gate.units) { result.units.add(id); result.reasons.set('unit:' + id, 'gate'); }
  }

  const progressionOn = (subjectRes.data as { lesson_progression_enabled?: boolean } | null)?.lesson_progression_enabled === true;
  if (progressionOn) {
    const needed = lessons.map((l) => l.prerequisite_lesson_id).filter(Boolean) as string[];
    if (needed.length) {
      const done = (await supabase
        .from('lesson_progress')
        .select('lesson_id, status')
        .eq('student_id', studentId)
        .eq('subject_id', subjectId)
        .in('lesson_id', needed)).data ?? [];
      const completed = new Set(
        (done as Array<{ lesson_id: string; status: string | null }>)
          .filter((r) => r.status === 'completed')
          .map((r) => r.lesson_id),
      );
      for (const lesson of lessons) {
        if (!lesson.prerequisite_lesson_id) continue;
        if (completed.has(lesson.prerequisite_lesson_id)) continue;
        result.lessons.add(lesson.id);
        result.reasons.set('lesson:' + lesson.id, 'prerequisite');
      }
    }
  }

  return result;
}

/** Why this lesson is held, if it is. */
export function lessonLockReason(locks: StudentLocks, lesson: { id: string; unit_id?: string | null }): LockReason | null {
  const own = locks.reasons.get('lesson:' + lesson.id);
  if (own) return own;
  if (lesson.unit_id && locks.units.has(lesson.unit_id)) return 'gate';
  return null;
}

/** Why this quiz is held, if it is: it is held when the lesson or the unit it belongs to is held. */
export function quizLockReason(locks: StudentLocks, quiz: { lesson_id?: string | null; unit_id?: string | null }): LockReason | null {
  if (quiz.lesson_id && locks.lessons.has(quiz.lesson_id)) return locks.reasons.get('lesson:' + quiz.lesson_id) ?? 'gate';
  if (quiz.unit_id && locks.units.has(quiz.unit_id)) return 'gate';
  return null;
}

export const lockMessage = (reason: LockReason): string =>
  reason === 'prerequisite'
    ? 'أكمل الدرس السابق أولًا لفتح هذا المحتوى'
    : 'أكمل اختبار البوابة أولًا لفتح هذا المحتوى';

export { EMPTY as NO_LOCKS };

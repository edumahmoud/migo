/**
 * One answer to "where is this student in this course".
 *
 * The student's lesson view, the progress figures, the teacher's path panel and the reports all ask
 * the same questions: what is complete, what is locked and why, and how far along the course is. They
 * ask it here, so there is one rule instead of several that drift apart.
 *
 * The rules it applies, all stated once:
 *   - lesson complete  : lesson_progress says 'completed' for that student and lesson.
 *   - lesson locked    : a gate holds it, or its prerequisite is not complete, or its unit is held.
 *   - unit complete    : src/lib/unit-completion.ts (the unit's own threshold over its quizzes, or the
 *                        completed-lesson share when it has no quizzes, or every lesson done when it
 *                        sets no threshold).
 *   - course complete  : every unit is complete.
 *   - course percentage: the average of the units' percentages.
 */
import type { supabaseServer as SupabaseServerClient } from '@/lib/supabase-server';
import { loadStudentLocks, lessonLockReason, type LockReason } from '@/lib/quiz-gate-server';
import { unitsState, type UnitState } from '@/lib/unit-completion';

type Server = typeof SupabaseServerClient;

export type PathLesson = {
  id: string;
  title: string;
  unit_id: string | null;
  status: string | null;
  complete: boolean;
  locked: boolean;
  reason: LockReason | null;
};

export type PathUnit = {
  id: string;
  title: string;
  pct: number;
  complete: boolean;
  lessons: PathLesson[];
};

export type StudentPath = {
  subject_id: string;
  student_id: string;
  units: PathUnit[];
  course: { pct: number; complete: boolean; lessonsComplete: number; lessonsTotal: number };
};

/** The path of one student through one subject, as the server sees it. */
export async function loadStudentPath(
  supabase: Server,
  params: { studentId: string; subjectId: string },
): Promise<StudentPath> {
  const { studentId, subjectId } = params;

  const [unitsRes, lessonsRes, quizzesRes, progressRes, scoresRes] = await Promise.all([
    supabase.from('lesson_units').select('id, title, order_index, pass_threshold').eq('subject_id', subjectId).order('order_index', { ascending: true }),
    supabase.from('lessons').select('id, title, unit_id, order_index, status, prerequisite_lesson_id').eq('subject_id', subjectId).order('order_index', { ascending: true }),
    supabase.from('quizzes').select('id, lesson_id, unit_id, pass_threshold').eq('subject_id', subjectId),
    supabase.from('lesson_progress').select('lesson_id, status').eq('student_id', studentId).eq('subject_id', subjectId),
    supabase.from('scores').select('quiz_id, score, total').eq('student_id', studentId),
  ]);

  const unitRows = (unitsRes.data ?? []) as Array<{ id: string; title: string; pass_threshold?: number | null }>;
  const lessonRows = (lessonsRes.data ?? []) as Array<{ id: string; title: string; unit_id?: string | null; status?: string | null; prerequisite_lesson_id?: string | null }>;
  const quizRows = (quizzesRes.data ?? []) as Array<{ id: string; lesson_id?: string | null; unit_id?: string | null; pass_threshold?: number | null }>;
  const progressRows = (progressRes.data ?? []) as Array<{ lesson_id: string; status: string | null }>;
  const scoreRows = (scoresRes.data ?? []) as Array<{ quiz_id: string; score: number | null; total: number | null }>;

  const completedLessonIds = new Set(progressRows.filter((r) => r.status === 'completed').map((r) => r.lesson_id));

  const locks = await loadStudentLocks(supabase, {
    studentId,
    subjectId,
    lessons: lessonRows.map((l) => ({ id: l.id, unit_id: l.unit_id ?? null, prerequisite_lesson_id: l.prerequisite_lesson_id ?? null })),
  });

  const unitStates = unitsState({
    units: unitRows,
    lessons: lessonRows.map((l) => ({ id: l.id, unit_id: l.unit_id ?? null })),
    quizzes: quizRows,
    scores: scoreRows,
    completedLessonIds,
  });

  const units: PathUnit[] = unitRows.map((unit) => {
    const state: UnitState = unitStates.get(unit.id) ?? { pct: 0, complete: false, source: 'lessons' };
    const lessons = lessonRows
      .filter((l) => (l.unit_id ?? null) === unit.id)
      .map((l) => {
        const reason = lessonLockReason(locks, { id: l.id, unit_id: l.unit_id ?? null });
        return {
          id: l.id,
          title: l.title,
          unit_id: l.unit_id ?? null,
          status: l.status ?? null,
          complete: completedLessonIds.has(l.id),
          locked: reason !== null,
          reason,
        };
      });
    return { id: unit.id, title: unit.title, pct: Math.round(state.pct), complete: state.complete, lessons };
  });

  const coursePct = units.length ? Math.round(units.reduce((a, u) => a + u.pct, 0) / units.length) : 0;
  const lessonsTotal = lessonRows.length;
  return {
    subject_id: subjectId,
    student_id: studentId,
    units,
    course: {
      pct: coursePct,
      complete: units.length > 0 && units.every((u) => u.complete),
      lessonsComplete: lessonRows.filter((l) => completedLessonIds.has(l.id)).length,
      lessonsTotal,
    },
  };
}

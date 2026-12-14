import { NextRequest, NextResponse } from 'next/server';
import { authenticateRequest, authErrorResponse, getUserRole } from '@/lib/auth-helpers';
import { supabaseServer } from '@/lib/supabase-server';
import { masteryOf, bandOf, type Sitting, type Band } from '@/lib/adaptive-mastery';

export const runtime = 'nodejs';

/**
 * GET /api/admin/adaptive?subject_id=…&student_id=…
 *
 * The teacher's view of the first adaptive slice: one line per skill (every lesson and every unit),
 * with the mastery that the stored answers support. Nothing here is shown to a student, and nothing
 * changes a student's path: the mode is read and reported, not acted on.
 *
 * A teacher may ask for a student of a subject they teach; an admin for anyone. The figures are
 * recomputed on read from `scores.user_answers` and cached in `skill_mastery`, so the row is a
 * record of the last computation rather than a second source of truth.
 */

type QuizRow = { id: string; lesson_id: string | null; unit_id: string | null };
type SkillRow = {
  id: string;
  kind: 'lesson' | 'unit';
  title: string;
  lesson_id: string | null;
  unit_id: string | null;
  subject_id: string;
};
type ScoreRow = { quiz_id: string | null; completed_at: string; user_answers: unknown };

const MODES = ['off', 'observe', 'suggest', 'branch'] as const;
type Mode = (typeof MODES)[number];

function answersOf(raw: unknown): Array<{ isCorrect: boolean; at: string }> {
  if (!Array.isArray(raw)) return [];
  const out: Array<{ isCorrect: boolean; at: string }> = [];
  for (const item of raw) {
    if (item && typeof item === 'object' && 'isCorrect' in item) {
      const value = (item as { isCorrect?: unknown }).isCorrect;
      if (typeof value === 'boolean') out.push({ isCorrect: value, at: '' });
    }
  }
  return out;
}

export async function GET(request: NextRequest) {
  const auth = await authenticateRequest(request);
  if (!auth.success) return authErrorResponse(auth);
  const uid = auth.user.id;

  const { searchParams } = new URL(request.url);
  const subjectId = searchParams.get('subject_id');
  const studentId = searchParams.get('student_id');
  if (!subjectId) return NextResponse.json({ success: false, error: 'subject_id مطلوب' }, { status: 400 });

  const role = await getUserRole(uid);
  const isAdmin = role === 'admin' || role === 'superadmin';
  const { data: subjectRow } = await supabaseServer
    .from('subjects')
    .select('id, teacher_id')
    .eq('id', subjectId)
    .maybeSingle();
  const subject = subjectRow as { id: string; teacher_id?: string | null } | null;
  if (!subject) return NextResponse.json({ success: false, error: 'المقرر غير موجود' }, { status: 404 });
  if (!isAdmin && subject.teacher_id !== uid) {
    return NextResponse.json({ success: false, error: 'غير مصرح' }, { status: 403 });
  }

  // The switch: absent means off, which is the default everywhere.
  const { data: settingsRow } = await supabaseServer
    .from('subject_adaptive_settings')
    .select('mode')
    .eq('subject_id', subjectId)
    .maybeSingle();
  const mode = ((settingsRow as { mode?: Mode } | null)?.mode ?? 'off') as Mode;

  const { data: skillsData } = await supabaseServer
    .from('skills')
    .select('id, kind, title, lesson_id, unit_id, subject_id')
    .eq('subject_id', subjectId);
  const skills = (skillsData ?? []) as SkillRow[];

  const { data: quizzesData } = await supabaseServer
    .from('quizzes')
    .select('id, lesson_id, unit_id')
    .eq('subject_id', subjectId);
  const quizzes = (quizzesData ?? []) as QuizRow[];

  // Which skill a quiz's answers belong to: its own lesson skill and its unit skill.
  const { data: lessonsData } = await supabaseServer
    .from('lessons')
    .select('id, unit_id')
    .in('unit_id', (
      await supabaseServer.from('lesson_units').select('id').eq('subject_id', subjectId)
    ).data?.map((u) => (u as { id: string }).id) ?? ['00000000-0000-0000-0000-000000000000']);
  const lessonUnit = new Map<string, string>();
  for (const lesson of (lessonsData ?? []) as Array<{ id: string; unit_id: string | null }>) {
    if (lesson.unit_id) lessonUnit.set(lesson.id, lesson.unit_id);
  }
  const lessonSkill = new Map<string, string>();
  const unitSkill = new Map<string, string>();
  for (const skill of skills) {
    if (skill.lesson_id) lessonSkill.set(skill.lesson_id, skill.id);
    if (skill.unit_id) unitSkill.set(skill.unit_id, skill.id);
  }
  const skillsForQuiz = new Map<string, string[]>();
  for (const quiz of quizzes) {
    const targets: string[] = [];
    if (quiz.lesson_id && lessonSkill.has(quiz.lesson_id)) targets.push(lessonSkill.get(quiz.lesson_id)!);
    const unitId = quiz.unit_id ?? (quiz.lesson_id ? lessonUnit.get(quiz.lesson_id) ?? null : null);
    if (unitId && unitSkill.has(unitId)) targets.push(unitSkill.get(unitId)!);
    skillsForQuiz.set(quiz.id, [...new Set(targets)]);
  }

  // Whose evidence: one student when asked, otherwise everyone enrolled in the subject.
  let studentIds: string[] = [];
  if (studentId) {
    studentIds = [studentId];
  } else {
    const { data: enrolled } = await supabaseServer
      .from('subject_students')
      .select('student_id')
      .eq('subject_id', subjectId);
    studentIds = ((enrolled ?? []) as Array<{ student_id: string }>).map((r) => r.student_id);
  }

  const now = new Date();
  const perSkill = new Map<string, { sittings: Sitting[]; students: Set<string> }>();

  if (studentIds.length) {
    const { data: scoresData } = await supabaseServer
      .from('scores')
      .select('quiz_id, completed_at, user_answers')
      .in('student_id', studentIds)
      .not('quiz_id', 'is', null);
    for (const score of (scoresData ?? []) as ScoreRow[]) {
      if (!score.quiz_id) continue;
      const targets = skillsForQuiz.get(score.quiz_id) ?? [];
      const answers = answersOf(score.user_answers);
      if (!targets.length || !answers.length) continue;
      const sitting: Sitting = {
        completedAt: score.completed_at,
        answers: answers.map((a) => ({ isCorrect: a.isCorrect, at: score.completed_at })),
      };
      for (const skillId of targets) {
        const entry = perSkill.get(skillId) ?? { sittings: [], students: new Set<string>() };
        entry.sittings.push(sitting);
        perSkill.set(skillId, entry);
      }
    }
  }

  const lines = skills
    .map((skill) => {
      const entry = perSkill.get(skill.id) ?? { sittings: [], students: new Set<string>() };
      const mastery = masteryOf(entry.sittings, now);
      return {
        skillId: skill.id,
        kind: skill.kind,
        title: skill.title,
        lessonId: skill.lesson_id,
        unitId: skill.unit_id,
        mastery,
        band: bandOf(mastery) as Band | null,
      };
    })
    .sort((a, b) => (a.kind === b.kind ? a.title.localeCompare(b.title, 'ar') : a.kind === 'unit' ? -1 : 1));

  const summary = {
    total: lines.length,
    measured: lines.filter((l) => l.mastery.status === 'measured').length,
    insufficient: lines.filter((l) => l.mastery.status === 'insufficient').length,
    needsWork: lines.filter((l) => l.band === 'needs-work').length,
    developing: lines.filter((l) => l.band === 'developing').length,
    secure: lines.filter((l) => l.band === 'secure').length,
  };

  // Keep the stored figures in step with this computation. Best-effort: a write failure must not
  // stop the panel from showing the numbers it just computed.
  if (studentId) {
    const rows = lines.map((line) => ({
      student_id: studentId,
      skill_id: line.skillId,
      status: line.mastery.status,
      evidence_count: line.mastery.evidenceCount,
      sitting_count: line.mastery.sittingCount,
      correct_count: line.mastery.correctCount,
      accuracy: line.mastery.accuracy,
      mastery: line.mastery.mastery,
      low: line.mastery.low,
      high: line.mastery.high,
      computed_at: now.toISOString(),
    }));
    if (rows.length) {
      await supabaseServer.from('skill_mastery').upsert(rows, { onConflict: 'student_id,skill_id' });
    }
  }

  return NextResponse.json({ success: true, mode, skills: lines, summary, studentId: studentId ?? null });
}

/** POST /api/admin/adaptive — the per-subject switch. Off is the default and nothing else is acted on yet. */
export async function POST(request: NextRequest) {
  const auth = await authenticateRequest(request);
  if (!auth.success) return authErrorResponse(auth);
  const uid = auth.user.id;

  const body = (await request.json().catch(() => ({}))) as { subject_id?: string; mode?: string };
  const subjectId = body.subject_id;
  const mode = body.mode as Mode | undefined;
  if (!subjectId) return NextResponse.json({ success: false, error: 'subject_id مطلوب' }, { status: 400 });
  if (!mode || !MODES.includes(mode)) {
    return NextResponse.json({ success: false, error: 'وضع غير معروف' }, { status: 400 });
  }

  const role = await getUserRole(uid);
  const isAdmin = role === 'admin' || role === 'superadmin';
  const { data: subjectRow } = await supabaseServer
    .from('subjects')
    .select('teacher_id')
    .eq('id', subjectId)
    .maybeSingle();
  const owner = (subjectRow as { teacher_id?: string | null } | null)?.teacher_id;
  if (!owner) return NextResponse.json({ success: false, error: 'المقرر غير موجود' }, { status: 404 });
  if (!isAdmin && owner !== uid) return NextResponse.json({ success: false, error: 'غير مصرح' }, { status: 403 });

  const { error } = await supabaseServer
    .from('subject_adaptive_settings')
    .upsert({ subject_id: subjectId, mode, updated_at: new Date().toISOString(), updated_by: uid }, { onConflict: 'subject_id' });
  if (error) {
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
  return NextResponse.json({ success: true, mode });
}

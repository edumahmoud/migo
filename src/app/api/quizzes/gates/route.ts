import { NextRequest, NextResponse } from 'next/server';
import { authenticateRequest, authErrorResponse, getUserRole } from '@/lib/auth-helpers';
import { supabaseServer } from '@/lib/supabase-server';
import { gateResult, normalizeGateMode, type GateQuiz } from '@/lib/quiz-gate';

export const runtime = 'nodejs';

/**
 * GET /api/quizzes/gates?subject_id=…
 *
 * The gate quizzes of one subject and the caller's own results on them, which is everything a
 * student screen needs to decide what is open. Only gate quizzes come back, and a student sees
 * only their own scores — never anybody else's, and never the questions.
 */
export async function GET(request: NextRequest) {
  const auth = await authenticateRequest(request);
  if (!auth.success) return authErrorResponse(auth);
  const uid = auth.user.id;

  const subjectId = new URL(request.url).searchParams.get('subject_id');
  if (!subjectId) return NextResponse.json({ success: false, error: 'subject_id مطلوب' }, { status: 400 });

  const { data: quizzes, error } = await supabaseServer
    .from('quizzes')
    .select('id, user_id, lesson_id, unit_id, is_gate, gate_mode, pass_threshold, subject_id')
    .eq('subject_id', subjectId)
    .eq('is_gate', true);
  if (error) return NextResponse.json({ success: false, error: 'تعذّر تحميل الاختبارات' }, { status: 500 });

  const gates = ((quizzes ?? []) as Array<GateQuiz & { user_id: string; subject_id: string }>).filter(
    (q) => normalizeGateMode(q.gate_mode) !== 'warn',
  );
  if (gates.length === 0) return NextResponse.json({ success: true, gates: [], scores: [] });

  // A student may only ask about a subject they are linked to; a teacher about their own quizzes.
  const role = await getUserRole(uid);
  const isStaff = role === 'admin' || role === 'superadmin' || gates.some((q) => q.user_id === uid);
  if (!isStaff) {
    const { data: link } = await supabaseServer
      .from('teacher_student_links').select('id').eq('student_id', uid).eq('status', 'approved')
      .in('teacher_id', Array.from(new Set(gates.map((q) => q.user_id)))).limit(1).maybeSingle();
    if (!link) return NextResponse.json({ success: false, error: 'غير مصرح' }, { status: 403 });
  }

  const { data: scores } = await supabaseServer
    .from('scores').select('quiz_id, score, total')
    .eq('student_id', uid).in('quiz_id', gates.map((q) => q.id));

  const rows = (scores ?? []) as Array<{ quiz_id: string; score: number | null; total: number | null }>;
  return NextResponse.json({
    success: true,
    gates: gates.map((q) => ({
      id: q.id,
      lesson_id: q.lesson_id ?? null,
      unit_id: q.unit_id ?? null,
      gate_mode: normalizeGateMode(q.gate_mode),
      pass_threshold: q.pass_threshold ?? null,
      passed: gateResult(q, rows).passed,
    })),
    scores: rows,
  });
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as POST, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as OPTIONS };

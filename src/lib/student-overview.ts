/**
 * The three answers a guardian gets, computed from the platform's own data.
 *
 * Shared on purpose: the same numbers the agent performance screen uses, but
 * scoped to the student across every course they are enrolled in. Nothing here
 * may expose money, contact details, lesson content or quiz questions.
 */
import { supabaseServer } from '@/lib/supabase-server';
import { calculateOverallPerformance } from '@/lib/performance-calculator';
import { letterGrade } from '@/lib/gradebook';
import { evaluateFollowup, type FollowupVerdict } from '@/lib/guardian-followup';

const MAX_ABSENCES = 20;

export interface OverviewAbsence { subject: string; lecture: string; date: string | null }

export interface OverviewSubjectLine {
  subject: string;
  percent: number | null;
  letter: string | null;
  last_quiz: { title: string; score: number; max: number; date: string | null } | null;
}

export interface StudentOverview {
  student: { name: string };
  attendance: {
    lectures_total: number;
    lectures_attended: number;
    percent: number | null;
    absences: OverviewAbsence[];
    last_absence: OverviewAbsence | null;
  };
  performance: {
    overall_percent: number | null;
    letter: string | null;
    subjects: OverviewSubjectLine[];
  };
  followup: FollowupVerdict;
}

interface SubjectRow { id: string; name: string }
interface LectureRow { id: string; subject_id: string; title: string; lecture_date: string | null }
interface SessionRow { id: string; lecture_id: string; subject_id: string; started_at: string }

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

/**
 * A lecture counts towards attendance only when it actually took place and the
 * student was already enrolled for it. A lecture scheduled for the future, or
 * one that happened before the student joined the subject, is neither attended
 * nor missed: counting it would invent an absence and drag the percentage down.
 */
export function lectureCounts(input: {
  sessionStartedAt: string;
  lectureDate: string | null;
  enrolledAt: string | null;
  now: Date;
}): boolean {
  const started = new Date(input.sessionStartedAt);
  if (Number.isNaN(started.getTime())) return false;
  if (started.getTime() > input.now.getTime()) return false;
  const lectureAt = input.lectureDate ? new Date(input.lectureDate) : null;
  const when = lectureAt && !Number.isNaN(lectureAt.getTime()) ? lectureAt : started;
  if (input.enrolledAt) {
    const enrolled = new Date(input.enrolledAt);
    if (!Number.isNaN(enrolled.getTime()) && when.getTime() < enrolled.getTime()) return false;
  }
  return true;
}

export async function buildStudentOverview(studentId: string, opts?: { now?: Date }): Promise<StudentOverview | null> {
  const now = opts?.now ?? new Date();

  const { data: studentRow } = await supabaseServer
    .from('users')
    .select('id, name, created_at')
    .eq('id', studentId)
    .maybeSingle();
  if (!studentRow) return null;
  const student = studentRow as { id: string; name: string | null; created_at: string | null };

  const { data: enrollRows } = await supabaseServer
    .from('subject_students')
    .select('subject_id, status, enrolled_at, grant_expires_at')
    .eq('student_id', studentId)
    .eq('status', 'approved');
  const enrollments = (enrollRows ?? []) as Array<{ subject_id: string; enrolled_at: string | null; grant_expires_at: string | null }>;
  const activeSubjectIds = enrollments
    .filter((e) => !e.grant_expires_at || new Date(e.grant_expires_at) > now)
    .map((e) => e.subject_id);
  const subjectIds = Array.from(new Set(activeSubjectIds));

  const enrolledAtBySubject = new Map<string, string | null>(
    enrollments.map((e) => [e.subject_id, e.enrolled_at]),
  );

  const startedAt = enrollments
    .map((e) => e.enrolled_at)
    .filter((d): d is string => !!d)
    .sort()[0] ?? student.created_at ?? null;

  if (subjectIds.length === 0) {
    return {
      student: { name: student.name ?? '' },
      attendance: { lectures_total: 0, lectures_attended: 0, percent: null, absences: [], last_absence: null },
      performance: { overall_percent: null, letter: null, subjects: [] },
      followup: { status: 'no_data', reasons: [] },
    };
  }

  const [subjectsRes, lecturesRes, sessionsRes, quizzesRes, assignmentsRes, progressRes] = await Promise.all([
    supabaseServer.from('subjects').select('id, name').in('id', subjectIds),
    supabaseServer.from('lectures').select('id, subject_id, title, lecture_date').in('subject_id', subjectIds),
    supabaseServer.from('attendance_sessions').select('id, lecture_id, subject_id, started_at').in('subject_id', subjectIds),
    supabaseServer.from('quizzes').select('id, subject_id, title').in('subject_id', subjectIds),
    supabaseServer.from('assignments').select('id, subject_id, title, max_score, due_date').in('subject_id', subjectIds),
    supabaseServer.from('lesson_progress').select('lesson_id, completed_at, last_accessed_at').eq('student_id', studentId),
  ]);

  const subjects = (subjectsRes.data ?? []) as SubjectRow[];
  const subjectName = new Map(subjects.map((s) => [s.id, s.name]));
  const lectures = (lecturesRes.data ?? []) as LectureRow[];
  const sessions = (sessionsRes.data ?? []) as SessionRow[];

  // A lecture "took place" when a session was started for it.
  const sessionByLecture = new Map<string, SessionRow>();
  for (const s of sessions) {
    const existing = sessionByLecture.get(s.lecture_id);
    if (!existing || new Date(s.started_at) < new Date(existing.started_at)) sessionByLecture.set(s.lecture_id, s);
  }

  const sessionIds = sessions.map((s) => s.id);
  const recordsBySession = new Map<string, string>();
  if (sessionIds.length > 0) {
    const { data: records } = await supabaseServer
      .from('attendance_records')
      .select('session_id, attendance_status')
      .eq('student_id', studentId)
      .in('session_id', sessionIds);
    for (const r of (records ?? []) as Array<{ session_id: string; attendance_status: string }>) {
      recordsBySession.set(r.session_id, r.attendance_status);
    }
  }

  // Lectures that took place, newest first, per subject.
  const lecturesBySubject = new Map<string, Array<{ attended: boolean; title: string; date: string | null }>>();
  const absences: Array<OverviewAbsence & { at: number }> = [];
  let lecturesTotal = 0;
  let lecturesAttended = 0;
  let lastAttendanceAt: string | null = null;

  for (const lecture of lectures) {
    const session = sessionByLecture.get(lecture.id);
    if (!session) continue;
    if (
      !lectureCounts({
        sessionStartedAt: session.started_at,
        lectureDate: lecture.lecture_date,
        enrolledAt: enrolledAtBySubject.get(lecture.subject_id) ?? null,
        now,
      })
    ) {
      continue;
    }
    const status = recordsBySession.get(session.id);
    const attended = status === 'present' || status === 'late';
    lecturesTotal += 1;
    if (attended) {
      lecturesAttended += 1;
      if (!lastAttendanceAt || new Date(session.started_at) > new Date(lastAttendanceAt)) lastAttendanceAt = session.started_at;
    } else {
      // Any lecture that took place and was not attended is an absence: the
      // percentage above already counts it, so the list must say it too —
      // otherwise the page shows "0 of 4" next to "no absences recorded".
      absences.push({
        subject: subjectName.get(lecture.subject_id) ?? '',
        lecture: lecture.title,
        date: lecture.lecture_date ?? session.started_at,
        at: new Date(lecture.lecture_date ?? session.started_at).getTime(),
      });
    }
    const list = lecturesBySubject.get(lecture.subject_id) ?? [];
    list.push({ attended, title: lecture.title, date: lecture.lecture_date ?? session.started_at });
    lecturesBySubject.set(lecture.subject_id, list);
  }
  for (const [subjectId, list] of lecturesBySubject) {
    list.sort((a, b) => new Date(b.date ?? 0).getTime() - new Date(a.date ?? 0).getTime());
    lecturesBySubject.set(subjectId, list);
  }

  // Quizzes + scores per subject
  const quizzes = (quizzesRes.data ?? []) as Array<{ id: string; subject_id: string; title: string }>;
  const quizIds = quizzes.map((q) => q.id);
  const scoreByQuiz = new Map<string, { score: number; max: number; completed_at: string | null }>();
  if (quizIds.length > 0) {
    const { data: scores } = await supabaseServer
      .from('scores')
      .select('quiz_id, score, total, completed_at')
      .eq('student_id', studentId)
      .in('quiz_id', quizIds);
    for (const s of (scores ?? []) as Array<{ quiz_id: string; score: number | null; total: number | null; completed_at: string | null }>) {
      if (s.score === null) continue;
      const prev = scoreByQuiz.get(s.quiz_id);
      if (prev && prev.completed_at && s.completed_at && new Date(prev.completed_at) >= new Date(s.completed_at)) continue;
      scoreByQuiz.set(s.quiz_id, {
        score: Number(s.score),
        max: Number(s.total ?? 0),
        completed_at: s.completed_at,
      });
    }
  }

  const quizTotals = new Map<string, { earned: number; possible: number; count: number; last: { title: string; score: number; max: number; date: string | null } | null }>();
  let quizEarned = 0;
  let quizPossible = 0;
  let quizCount = 0;
  let lastQuizAt: string | null = null;
  for (const quiz of quizzes) {
    const scored = scoreByQuiz.get(quiz.id);
    if (!scored || scored.max <= 0) continue;
    const bucket = quizTotals.get(quiz.subject_id) ?? { earned: 0, possible: 0, count: 0, last: null };
    bucket.earned += scored.score;
    bucket.possible += scored.max;
    bucket.count += 1;
    if (!bucket.last || (scored.completed_at && bucket.last.date && new Date(scored.completed_at) > new Date(bucket.last.date))) {
      bucket.last = { title: quiz.title, score: scored.score, max: scored.max, date: scored.completed_at };
    }
    quizTotals.set(quiz.subject_id, bucket);
    quizEarned += scored.score;
    quizPossible += scored.max;
    quizCount += 1;
    if (scored.completed_at && (!lastQuizAt || new Date(scored.completed_at) > new Date(lastQuizAt))) lastQuizAt = scored.completed_at;
  }

  // Assignments: compliance (handed in) and quality (graded score)
  const assignments = (assignmentsRes.data ?? []) as Array<{ id: string; subject_id: string; max_score: number | null; due_date: string | null }>;
  const assignmentIds = assignments.map((a) => a.id);
  const submissionByAssignment = new Map<string, { score: number | null; status: string; submitted_at: string | null }>();
  if (assignmentIds.length > 0) {
    const { data: subs } = await supabaseServer
      .from('submissions')
      .select('assignment_id, score, status, submitted_at')
      .eq('student_id', studentId)
      .in('assignment_id', assignmentIds);
    for (const s of (subs ?? []) as Array<{ assignment_id: string; score: number | null; status: string; submitted_at: string | null }>) {
      submissionByAssignment.set(s.assignment_id, { score: s.score === null ? null : Number(s.score), status: s.status, submitted_at: s.submitted_at });
    }
  }
  let assignmentsDue = 0;
  let assignmentsSubmitted = 0;
  let qualityEarned = 0;
  let qualityPossible = 0;
  let lastSubmitAt: string | null = null;
  for (const a of assignments) {
    const due = a.due_date ? new Date(a.due_date) : null;
    if (due && due > now) continue; // not due yet: does not count either way
    assignmentsDue += 1;
    const sub = submissionByAssignment.get(a.id);
    if (sub) {
      assignmentsSubmitted += 1;
      if (sub.submitted_at && (!lastSubmitAt || new Date(sub.submitted_at) > new Date(lastSubmitAt))) lastSubmitAt = sub.submitted_at;
      const max = Number(a.max_score ?? 0);
      if (sub.score !== null && max > 0) {
        qualityEarned += sub.score;
        qualityPossible += max;
      }
    }
  }

  let lastLessonAt: string | null = null;
  for (const p of (progressRes.data ?? []) as Array<{ completed_at: string | null; last_accessed_at: string | null }>) {
    const at = p.completed_at ?? p.last_accessed_at;
    if (at && (!lastLessonAt || new Date(at) > new Date(lastLessonAt))) lastLessonAt = at;
  }

  const attendancePercent = lecturesTotal > 0 ? round1((lecturesAttended / lecturesTotal) * 100) : null;
  const examPercent = quizPossible > 0 ? round1((quizEarned / quizPossible) * 100) : null;
  const compliancePercent = assignmentsDue > 0 ? round1((assignmentsSubmitted / assignmentsDue) * 100) : null;
  const qualityPercent = qualityPossible > 0 ? round1((qualityEarned / qualityPossible) * 100) : null;

  const overall = calculateOverallPerformance({
    examPerformance: examPercent ?? undefined,
    attendanceScore: attendancePercent ?? undefined,
    assignmentCompliance: compliancePercent ?? undefined,
    assignmentQuality: qualityPercent ?? undefined,
  });
  const hasAnyComponent = examPercent !== null || attendancePercent !== null || compliancePercent !== null || qualityPercent !== null;
  const overallPercent = hasAnyComponent ? round1(overall) : null;

  const subjectLines: OverviewSubjectLine[] = subjectIds.map((id) => {
    const bucket = quizTotals.get(id);
    const percent = bucket && bucket.possible > 0 ? round1((bucket.earned / bucket.possible) * 100) : null;
    return {
      subject: subjectName.get(id) ?? '',
      percent,
      letter: percent === null ? null : letterGrade(percent),
      last_quiz: bucket?.last ?? null,
    };
  }).sort((a, b) => a.subject.localeCompare(b.subject, 'ar'));

  const lastActivityAt = [lastAttendanceAt, lastSubmitAt, lastQuizAt, lastLessonAt]
    .filter((d): d is string => !!d)
    .sort((a, b) => new Date(b).getTime() - new Date(a).getTime())[0] ?? null;

  const followup = evaluateFollowup({
    lectures_total: lecturesTotal,
    quizzes_graded: quizCount,
    subjects: subjectIds.map((id) => ({
      subject: subjectName.get(id) ?? '',
      percent: subjectLines.find((l) => l.subject === (subjectName.get(id) ?? ''))?.percent ?? null,
      lectures: lecturesBySubject.get(id) ?? [],
    })),
    last_activity_at: lastActivityAt,
    started_at: startedAt,
    now,
  });

  const sortedAbsences = absences.sort((a, b) => b.at - a.at);
  const absencesOut: OverviewAbsence[] = sortedAbsences.slice(0, MAX_ABSENCES).map(({ subject, lecture, date }) => ({ subject, lecture, date }));

  return {
    student: { name: student.name ?? '' },
    attendance: {
      lectures_total: lecturesTotal,
      lectures_attended: lecturesAttended,
      percent: attendancePercent,
      absences: absencesOut,
      last_absence: absencesOut[0] ?? null,
    },
    performance: {
      overall_percent: overallPercent,
      letter: overallPercent === null ? null : letterGrade(overallPercent),
      subjects: subjectLines,
    },
    followup,
  };
}

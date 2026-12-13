import { describe, expect, it, mock, beforeEach } from 'bun:test';

// The lock has to hold when the browser asks the API directly, not only when the screen draws it.
// Each case below calls the route itself with the throwaway student's token.

type Row = Record<string, unknown>;
type Q = { table: string; filters: Record<string, unknown>; in?: { col: string; values: unknown[] } };
let queries: Q[] = [];
let quizzes: Row[] = [];
let lessons: Row[] = [];
let units: Row[] = [];
let scores: Row[] = [];
let progress: Row[] = [];
let subjectRow: Row | null = { id: 'subj-1', lesson_progression_enabled: false };

const matches = (row: Row, filters: Record<string, unknown>) =>
  Object.entries(filters).every(([k, v]) => (v === undefined ? true : row[k] === v));

mock.module('@/lib/supabase-server', () => {
  const make = (table: string) => {
    const q: Q = { table, filters: {} };
    queries.push(q);
    const chain: Record<string, unknown> = {};
    const self = () => chain;
    chain.select = self;
    chain.eq = (col: string, v: unknown) => { q.filters[col] = v; return chain; };
    chain.in = (col: string, values: unknown[]) => { q.in = { col, values }; return chain; };
    chain.order = self;
    chain.limit = self;
    chain.is = self;
    chain.insert = () => chain;
    chain.upsert = () => chain;
    chain.maybeSingle = async () => {
      if (table === 'subjects') return { data: subjectRow, error: null };
      if (table === 'subject_students') return { data: { status: 'approved' }, error: null };
      if (table === 'lessons') {
        const row = lessons.find((r) => r.id === q.filters.id) ?? null;
        return { data: row, error: null };
      }
      if (table === 'subjects') return { data: subjectRow, error: null };
      if (table === 'teacher_student_links') return { data: { id: 'link-1' }, error: null };
      return { data: null, error: null };
    };
    chain.single = async () => {
      if (table === 'lesson_progress') return { data: { lesson_id: q.filters.id ?? 'l1', status: 'completed' }, error: null };
      if (table === 'quizzes') {
        const row = quizzes.find((r) => r.id === q.filters.id) ?? null;
        return { data: row, error: row ? null : { message: 'not found' } };
      }
      if (table === 'lessons') {
        const row = lessons.find((r) => r.id === q.filters.id) ?? null;
        return { data: row, error: row ? null : { message: 'not found' } };
      }
      return { data: null, error: null };
    };
    chain.then = (res: (v: unknown) => unknown) => {
      let data: Row[] = [];
      if (table === 'quizzes') data = quizzes.filter((r) => matches(r, q.filters));
      else if (table === 'lessons') data = lessons.filter((r) => matches(r, q.filters));
      else if (table === 'lesson_units') data = units.filter((r) => matches(r, q.filters));
      else if (table === 'scores') data = scores.filter((r) => matches(r, q.filters));
      else if (table === 'lesson_progress') data = progress.filter((r) => matches(r, q.filters));
      if (q.in) data = data.filter((r) => q.in!.values.includes(r[q.in!.col]));
      return Promise.resolve(res({ data, error: null, count: data.length })).then(res);
    };
    return chain;
  };
  return { supabaseServer: { from: (table: string) => make(table) } };
});

mock.module('@/lib/auth-helpers', async () => {
  const actual = await import('@/lib/auth-helpers');
  return {
    ...actual,
    authenticateRequest: async () => ({ success: true, user: { id: 'student-1', app_metadata: {} } }),
    authErrorResponse: () => new Response('{}', { status: 401 }),
    getUserRole: async () => 'student',
  };
});

mock.module('@/lib/api-security', async () => {
  const actual = await import('@/lib/api-security');
  return {
    ...actual,
    checkRateLimit: () => ({ allowed: true, remaining: 100, retryAfterMs: 0 }),
    getRateLimitHeaders: () => ({}),
    validateRequest: () => null,
  };
});

import { GET as getLessons } from '@/app/api/lessons/route';
import { POST as takeQuiz } from '@/app/api/quizzes/take/route';
import { POST as markProgressRoute } from '@/app/api/lessons/[id]/progress/route';

const listLessons = async () => {
  const res = await getLessons({ url: 'https://app/api/lessons?subject_id=subj-1', headers: new Headers() } as unknown as Parameters<typeof getLessons>[0]);
  return { status: res.status, body: (await res.json()) as { lessons?: Array<Record<string, unknown>> } };
};

const take = async (quizId: string) => {
  const res = await takeQuiz({ json: async () => ({ quizId }), url: 'https://app/api/quizzes/take', headers: new Headers() } as unknown as Parameters<typeof takeQuiz>[0]);
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};

const markProgress = async (body: Record<string, unknown>, lessonId: string) => {
  const res = await markProgressRoute(
    { json: async () => body, url: 'https://app/api/lessons/' + lessonId + '/progress', headers: new Headers() } as unknown as Parameters<typeof markProgressRoute>[0],
    { params: Promise.resolve({ id: lessonId }) } as unknown as Parameters<typeof markProgressRoute>[1],
  );
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};

const base = () => {
  queries = [];
  quizzes = [];
  subjectRow = { id: 'subj-1', lesson_progression_enabled: false };
  units = [
    { id: 'u1', subject_id: 'subj-1', order_index: 1 },
    { id: 'u2', subject_id: 'subj-1', order_index: 2 },
  ];
  lessons = [
    { id: 'l1', subject_id: 'subj-1', unit_id: 'u1', order_index: 1, status: 'published', title: 'L1', created_by: 'student-1', published_json: { secret: 'body-1' }, prerequisite_lesson_id: null },
    { id: 'l2', subject_id: 'subj-1', unit_id: 'u1', order_index: 2, status: 'published', title: 'L2', created_by: 'student-1', published_json: { secret: 'body-2' }, prerequisite_lesson_id: null },
    { id: 'l3', subject_id: 'subj-1', unit_id: 'u2', order_index: 3, status: 'published', title: 'L3', created_by: 'student-1', published_json: { secret: 'body-3' }, prerequisite_lesson_id: null },
  ];
  scores = [];
  progress = [];
};

describe('the gate holds when the API is called directly', () => {
  beforeEach(base);

  it('«تنبيه فقط» locks nothing and every lesson keeps its body', async () => {
    quizzes = [{ id: 'q-warn', user_id: 'teacher-1', subject_id: 'subj-1', lesson_id: 'l1', unit_id: 'u1', is_gate: true, gate_mode: 'warn', pass_threshold: 60 }];
    const { body } = await listLessons();
    const rows = body.lessons ?? [];
    expect(rows.every((r) => r.locked === false)).toBe(true);
    expect(rows.every((r) => r.published_json !== undefined)).toBe(true);
  });

  it('«الدرس التالي» withholds the next lesson body until the gate is passed', async () => {
    quizzes = [{ id: 'q-nl', user_id: 'teacher-1', subject_id: 'subj-1', lesson_id: 'l1', unit_id: 'u1', is_gate: true, gate_mode: 'next_lesson', pass_threshold: 60 }];
    const { body } = await listLessons();
    const byId = new Map((body.lessons ?? []).map((r) => [r.id as string, r]));
    expect(byId.get('l1')?.locked).toBe(false);
    expect(byId.get('l2')?.locked).toBe(true);
    expect(byId.get('l2')?.locked_reason).toBe('gate');
    expect(byId.get('l2')?.published_json).toBeUndefined();
    // a later unit is untouched by next_lesson
    expect(byId.get('l3')?.locked).toBe(false);
  });

  it('«الوحدة التالية» withholds every later unit until the gate is passed', async () => {
    quizzes = [{ id: 'q-nu', user_id: 'teacher-1', subject_id: 'subj-1', lesson_id: 'l2', unit_id: 'u1', is_gate: true, gate_mode: 'next_unit', pass_threshold: 60 }];
    const { body } = await listLessons();
    const byId = new Map((body.lessons ?? []).map((r) => [r.id as string, r]));
    expect(byId.get('l3')?.locked).toBe(true);
    expect(byId.get('l3')?.published_json).toBeUndefined();
    expect(byId.get('l2')?.locked).toBe(false);
  });

  it('unlocks once the student has a passing attempt', async () => {
    quizzes = [{ id: 'q-nl', user_id: 'teacher-1', subject_id: 'subj-1', lesson_id: 'l1', unit_id: 'u1', is_gate: true, gate_mode: 'next_lesson', pass_threshold: 60 }];
    scores = [{ quiz_id: 'q-nl', student_id: 'student-1', score: 1, total: 1 }];
    const { body } = await listLessons();
    const byId = new Map((body.lessons ?? []).map((r) => [r.id as string, r]));
    expect(byId.get('l2')?.locked).toBe(false);
    expect(byId.get('l2')?.published_json).toBeDefined();
  });

  it('refuses to open the quiz that sits behind a held lesson', async () => {
    quizzes = [
      { id: 'q-nl', user_id: 'teacher-1', subject_id: 'subj-1', lesson_id: 'l1', unit_id: 'u1', is_gate: true, gate_mode: 'next_lesson', pass_threshold: 60, questions: [], allow_retake: true },
      { id: 'q-next', user_id: 'teacher-1', subject_id: 'subj-1', lesson_id: 'l2', unit_id: 'u1', is_gate: false, gate_mode: 'warn', pass_threshold: 60, questions: [{ type: 'mcq', question: 'Q', options: ['A', 'B'], correctAnswer: 'A' }] },
    ];
    const refused = await take('q-next');
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe('quiz_locked');
    expect(refused.body.success).toBe(false);
  });

  it('lets the gate quiz itself open', async () => {
    quizzes = [{ id: 'q-nl', user_id: 'teacher-1', subject_id: 'subj-1', lesson_id: 'l1', unit_id: 'u1', is_gate: true, gate_mode: 'next_lesson', pass_threshold: 60, questions: [{ type: 'mcq', question: 'Q', options: ['A', 'B'], correctAnswer: 'A' }], allow_retake: true }];
    const ok = await take('q-nl');
    expect(ok.status).toBe(200);
    expect(ok.body.success).toBe(true);
  });

  it('locks a lesson whose prerequisite is not completed only when progression is on', async () => {
    lessons[1].prerequisite_lesson_id = 'l1';
    const off = await listLessons();
    expect((off.body.lessons ?? []).find((r) => r.id === 'l2')?.locked).toBe(false);

    subjectRow = { id: 'subj-1', lesson_progression_enabled: true };
    const on = await listLessons();
    const l2 = (on.body.lessons ?? []).find((r) => r.id === 'l2');
    expect(l2?.locked).toBe(true);
    expect(l2?.locked_reason).toBe('prerequisite');

    progress = [{ lesson_id: 'l1', student_id: 'student-1', subject_id: 'subj-1', status: 'completed' }];
    const done = await listLessons();
    expect((done.body.lessons ?? []).find((r) => r.id === 'l2')?.locked).toBe(false);
  });
});

describe('completion rules', () => {
  beforeEach(base);

  it('refuses to mark a held lesson complete from the student side', async () => {
    quizzes = [{ id: 'q-nl', user_id: 'teacher-1', subject_id: 'subj-1', lesson_id: 'l1', unit_id: 'u1', is_gate: true, gate_mode: 'next_lesson', pass_threshold: 60 }];
    const res = await markProgress({ action: 'complete' }, 'l2');
    expect(res.status).toBe(403);
    expect((res.body as Record<string, unknown>).code).toBe('lesson_locked');
  });

  it('lets the student mark an open lesson complete', async () => {
    const res = await markProgress({ action: 'complete' }, 'l1');
    expect(res.status).toBe(200);
    expect((res.body as Record<string, unknown>).success).not.toBe(false);
  });
});

describe('the next-unit gate follows unit completion', () => {
  beforeEach(() => {
    base();
    units = [
      { id: 'u1', subject_id: 'subj-1', order_index: 1, pass_threshold: 60 },
      { id: 'u2', subject_id: 'subj-1', order_index: 2, pass_threshold: 60 },
    ];
    quizzes = [
      { id: 'q-u1', user_id: 'teacher-1', subject_id: 'subj-1', lesson_id: 'l1', unit_id: 'u1', is_gate: true, gate_mode: 'next_unit', pass_threshold: 60 },
    ];
  });

  it('holds the next unit while the unit is below its threshold', async () => {
    scores = [{ quiz_id: 'q-u1', student_id: 'student-1', score: 5, total: 10 }];
    const { body } = await listLessons();
    const l3 = (body.lessons ?? []).find((r) => r.id === 'l3');
    expect(l3?.locked).toBe(true);
    expect(l3?.locked_reason).toBe('gate');
  });

  it('opens the next unit exactly when the unit reaches its threshold', async () => {
    scores = [{ quiz_id: 'q-u1', student_id: 'student-1', score: 6, total: 10 }];
    const { body } = await listLessons();
    const l3 = (body.lessons ?? []).find((r) => r.id === 'l3');
    expect(l3?.locked).toBe(false);
  });
});

describe('one path for every screen', () => {
  beforeEach(base);

  it('reports the course as its units, and completes it only when every unit is complete', async () => {
    units = [
      { id: 'u1', subject_id: 'subj-1', title: 'U1', order_index: 1, pass_threshold: 60 },
      { id: 'u2', subject_id: 'subj-1', title: 'U2', order_index: 2, pass_threshold: 60 },
    ];
    quizzes = [
      { id: 'q1', user_id: 'teacher-1', subject_id: 'subj-1', lesson_id: 'l1', unit_id: 'u1', is_gate: false, gate_mode: 'warn', pass_threshold: 60 },
      { id: 'q3', user_id: 'teacher-1', subject_id: 'subj-1', lesson_id: 'l3', unit_id: 'u2', is_gate: false, gate_mode: 'warn', pass_threshold: 60 },
    ];
    scores = [{ quiz_id: 'q1', student_id: 'student-1', score: 6, total: 10 }];
    progress = [{ lesson_id: 'l1', student_id: 'student-1', subject_id: 'subj-1', status: 'completed' }];

    const { loadStudentPath } = await import('@/lib/student-path');
    const { supabaseServer } = await import('@/lib/supabase-server');
    const path = await loadStudentPath(supabaseServer as never, { studentId: 'student-1', subjectId: 'subj-1' });
    expect(path.units.find((u) => u.id === 'u1')?.complete).toBe(true);
    expect(path.units.find((u) => u.id === 'u2')?.complete).toBe(false);
    expect(path.course.complete).toBe(false);
    // u1 sits at its 60% threshold, u2 at 0, so the course is their average
    expect(path.course.pct).toBe(30);
    expect(path.units.find((u) => u.id === 'u1')?.lessons.find((l) => l.id === 'l1')?.complete).toBe(true);
  });
});

describe('the pass mark is one number', () => {
  beforeEach(base);

  it('defaults to 60 for both the gate and lesson completion', async () => {
    const { isPass, DEFAULT_PASS_THRESHOLD } = await import('@/lib/quiz-gate');
    expect(DEFAULT_PASS_THRESHOLD).toBe(60);
    expect(isPass(6, 10, null)).toBe(true);
    expect(isPass(5, 10, null)).toBe(false);
    expect(isPass(5, 10, 50)).toBe(true);
    expect(isPass(6, 10, 70)).toBe(false);
  });
});

describe('a submit behind a held lesson is refused', () => {
  beforeEach(base);

  it('answers 403 quiz_locked and scores nothing', async () => {
    quizzes = [
      { id: 'q-gate', user_id: 'teacher-1', subject_id: 'subj-1', lesson_id: 'l1', unit_id: 'u1', is_gate: true, gate_mode: 'next_lesson', pass_threshold: 60, questions: [], allow_retake: true },
      { id: 'q-next', user_id: 'teacher-1', subject_id: 'subj-1', lesson_id: 'l2', unit_id: 'u1', is_gate: false, gate_mode: 'warn', pass_threshold: 60, questions: [{ type: 'mcq', question: 'Q', options: ['A', 'B'], correctAnswer: 'A' }], allow_retake: true },
    ];
    const { POST: submit } = await import('@/app/api/quizzes/submit/route');
    const res = await submit({ json: async () => ({ quizId: 'q-next', answers: [{ questionIndex: 0, answer: 'A' }] }), url: 'https://app/api/quizzes/submit', headers: new Headers() } as unknown as Parameters<typeof submit>[0]);
    expect(res.status).toBe(403);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.code).toBe('quiz_locked');
  });
});

describe('prerequisite cycles are refused', () => {
  beforeEach(base);

  it('refuses a chain that leads back to the lesson being saved', async () => {
    // l1 needs l2, l2 needs l3, l3 needs l1: saving l1 -> l2 would close the loop.
    lessons[0].prerequisite_lesson_id = null;
    lessons[1].prerequisite_lesson_id = 'l3';
    lessons[2].prerequisite_lesson_id = 'l1';
    const { PUT } = await import('@/app/api/lessons/[id]/route');
    const res = await PUT(
      { json: async () => ({ prerequisite_lesson_id: 'l2' }), url: 'https://app/api/lessons/l1', headers: new Headers() } as unknown as Parameters<typeof PUT>[0],
      { params: Promise.resolve({ id: 'l1' }) } as unknown as Parameters<typeof PUT>[1],
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as Record<string, unknown>;
    expect(String(body.error)).toContain('تدور');
  });
});

describe('completion needs evidence', () => {
  beforeEach(base);

  it('refuses «تم» on a lesson whose quiz was never passed', async () => {
    quizzes = [{ id: 'q-l1', user_id: 'teacher-1', subject_id: 'subj-1', lesson_id: 'l1', unit_id: 'u1', is_gate: false, gate_mode: 'warn', pass_threshold: 60 }];
    const res = await markProgress({ action: 'complete' }, 'l1');
    expect(res.status).toBe(403);
    expect((res.body as Record<string, unknown>).code).toBe('evidence_required');
  });

  it('accepts «تم» once the quiz is passed', async () => {
    quizzes = [{ id: 'q-l1', user_id: 'teacher-1', subject_id: 'subj-1', lesson_id: 'l1', unit_id: 'u1', is_gate: false, gate_mode: 'warn', pass_threshold: 60 }];
    scores = [{ quiz_id: 'q-l1', student_id: 'student-1', score: 6, total: 10 }];
    const res = await markProgress({ action: 'complete' }, 'l1');
    expect(res.status).toBe(200);
  });

  it('accepts «تم» on a lesson with no quiz at all', async () => {
    const res = await markProgress({ action: 'complete' }, 'l1');
    expect(res.status).toBe(200);
  });
});

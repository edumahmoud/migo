import { beforeEach, describe, expect, mock, test } from 'bun:test';
import { questionIdAt } from '@/lib/quiz-question-id';
import type { QuizQuestion } from '@/lib/types';
import * as __realAuthHelpers from '@/lib/auth-helpers';

/**
 * /api/quizzes/submit, driven through the real handler with a stubbed database.
 *
 * Proves the three things the shuffle change depends on:
 *   - answers carrying a question id grade against the right stored question,
 *   - an older client sending positions only still grades,
 *   - an id the quiz no longer has is refused with 409 quiz_changed, never scored.
 */

const QUESTIONS: QuizQuestion[] = [
  { type: 'mcq', question: 'ما عاصمة مصر؟', options: ['القاهرة', 'الإسكندرية'], correctAnswer: 'القاهرة' },
  { type: 'boolean', question: 'الشمس كوكب.', correctAnswer: 'false' },
  { type: 'completion', question: 'أكمل: ٢ + ٢ = __', correctAnswer: '4' },
];

const QUIZ = {
  id: 'quiz-1',
  user_id: 'teacher-1',
  title: 'اختبار',
  questions: QUESTIONS,
  allow_retake: true,
  is_finished: false,
  subject_id: null,
  require_face: false,
  enforce_duration: false,
  strict_completion: false,
  shuffle_questions: true,
};

let insertedScores: Array<Record<string, unknown>> = [];

function builder(table: string) {
  const result = (() => {
    if (table === 'quizzes') return { data: QUIZ, error: null };
    if (table === 'teacher_student_links') return { data: { id: 'link-1' }, error: null };
    if (table === 'scores') return { data: { id: 'score-1' }, error: null, count: 0 };
    return { data: null, error: null };
  })();

  const chain: Record<string, unknown> = {};
  const self = () => chain;
  for (const method of ['select', 'eq', 'is', 'order', 'limit', 'lt', 'gte', 'update', 'delete', 'upsert']) {
    chain[method] = self;
  }
  chain.maybeSingle = async () => result;
  chain.single = async () => result;
  chain.insert = (payload: unknown) => {
    if (table === 'scores') insertedScores.push(payload as Record<string, unknown>);
    return chain;
  };
  chain.then = (resolve: (v: unknown) => unknown) => Promise.resolve(result).then(resolve);
  return chain;
}

mock.module('@/lib/supabase-server', () => ({
  supabaseServer: { from: (table: string) => builder(table) },
}));
mock.module('@/lib/auth-helpers', () => ({
  ...__realAuthHelpers,
  authenticateRequest: async () => ({ success: true, user: { id: 'student-1' }, role: 'student' }),
  authErrorResponse: () => new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 }),
  getUserRole: async () => 'student',
}));
mock.module('@/lib/api-security', () => ({
  checkRateLimit: () => ({ allowed: true }),
  validateRequest: () => null,
}));
mock.module('@/lib/quiz-gate-server', () => ({
  loadStudentLocks: async () => ({}),
  quizLockReason: () => null,
  lockMessage: () => '',
}));

const { POST: submit } = await import('@/app/api/quizzes/submit/route');

function request(body: unknown) {
  return { json: async () => body, url: 'https://app/api/quizzes/submit', headers: new Headers() } as unknown as Parameters<typeof submit>[0];
}

const scoreOfLastInsert = () => {
  const row = insertedScores[insertedScores.length - 1];
  return row?.score as number;
};

beforeEach(() => {
  insertedScores = [];
});

describe('/api/quizzes/submit matches answers by question id', () => {
  test('a shuffled attempt sent by id grades every question correctly', async () => {
    const displayOrder = [2, 0, 1];
    const answers = displayOrder.map((i) => ({
      questionId: questionIdAt(QUESTIONS[i], i),
      answer: [QUESTIONS[i].correctAnswer][0],
    }));
    const res = await submit(request({ quizId: 'quiz-1', answers }));
    expect(res.status).toBe(200);
    expect(scoreOfLastInsert()).toBe(3);
  });

  test('a wrong answer sent by id is still counted wrong', async () => {
    const answers = [
      { questionId: questionIdAt(QUESTIONS[0], 0), answer: 'الإسكندرية' },
      { questionId: questionIdAt(QUESTIONS[1], 1), answer: 'false' },
      { questionId: questionIdAt(QUESTIONS[2], 2), answer: '5' },
    ];
    const res = await submit(request({ quizId: 'quiz-1', answers }));
    expect(res.status).toBe(200);
    expect(scoreOfLastInsert()).toBe(1);
  });

  test('an older client sending positions only still grades', async () => {
    const answers = [
      { questionIndex: 0, answer: 'القاهرة' },
      { questionIndex: 1, answer: 'false' },
      { questionIndex: 2, answer: '4' },
    ];
    const res = await submit(request({ quizId: 'quiz-1', answers }));
    expect(res.status).toBe(200);
    expect(scoreOfLastInsert()).toBe(3);
  });

  test('an unknown question id is refused with 409 quiz_changed and scores nothing', async () => {
    const res = await submit(request({
      quizId: 'quiz-1',
      answers: [{ questionId: 'deadbeefdeadbeef', answer: 'القاهرة' }],
    }));
    expect(res.status).toBe(409);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.code).toBe('quiz_changed');
    expect(insertedScores).toHaveLength(0);
  });
});

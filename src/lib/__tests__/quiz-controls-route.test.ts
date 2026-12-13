import { describe, expect, it, mock, beforeEach, afterAll } from 'bun:test';

// Bun keeps module mocks for the whole run, so these are put back when the file ends;
// otherwise the fake Supabase client leaks into every later route test.
const realSupabaseModule = await import('@/lib/supabase-server');
const realAuthHelpersModule = await import('@/lib/auth-helpers');
afterAll(() => {
  mock.module('@/lib/supabase-server', () => realSupabaseModule);
  mock.module('@/lib/auth-helpers', () => realAuthHelpersModule);
});

type Op = { table: string; op: 'select' | 'insert' | 'update' | 'delete'; payload?: unknown; filters: Record<string, unknown>; count?: boolean };
let ops: Op[] = [];
let existingQuiz: Record<string, unknown> | null = null;
let attemptCount = 0;
let insertedRow: Record<string, unknown> | null = null;

mock.module('@/lib/supabase-server', () => {
  const make = (table: string) => {
    const op: Op = { table, op: 'select', filters: {} };
    const chain: Record<string, unknown> = {};
    const self = () => chain;
    chain.select = (_cols?: string, opts?: { count?: string; head?: boolean }) => {
      if (opts?.count) { op.count = true; op.op = 'select'; ops.push(op); }
      return chain;
    };
    chain.insert = (payload: unknown) => { op.op = 'insert'; op.payload = payload; ops.push(op); return chain; };
    chain.update = (payload: unknown) => { op.op = 'update'; op.payload = payload; ops.push(op); return chain; };
    chain.delete = () => { op.op = 'delete'; ops.push(op); return chain; };
    chain.eq = (col: string, value: unknown) => { op.filters[col] = value; return chain; };
    chain.order = self;
    chain.limit = self;
    chain.single = async () => {
      if (table === 'quizzes' && op.op === 'insert') {
        insertedRow = { id: 'new-quiz', ...(op.payload as Record<string, unknown>) };
        return { data: insertedRow, error: null };
      }
      if (table === 'quizzes') return { data: existingQuiz, error: existingQuiz ? null : { message: 'not found' } };
      return { data: null, error: null };
    };
    chain.maybeSingle = async () => {
      if (table === 'quizzes') return { data: existingQuiz, error: null };
      return { data: null, error: null };
    };
    chain.then = (res: (v: unknown) => unknown) => {
      if (table === 'scores' && op.count) {
        return Promise.resolve(res({ data: null, error: null, count: attemptCount })).then(res);
      }
      if (table === 'quizzes' && op.op === 'insert') {
        insertedRow = { id: 'new-quiz', ...(op.payload as Record<string, unknown>) };
        return Promise.resolve(res({ data: [insertedRow], error: null })).then(res);
      }
      return Promise.resolve(res({ data: [], error: null })).then(res);
    };
    return chain;
  };
  return { supabaseServer: { from: (table: string) => make(table) } };
});

mock.module('@/lib/auth-helpers', async () => {
  const actual = await import('@/lib/auth-helpers');
  return {
    ...actual,
    authenticateRequest: async () => ({ success: true, user: { id: 'teacher-1', app_metadata: {} } }),
    authErrorResponse: () => new Response('{}', { status: 401 }),
  };
});

mock.module('@/lib/api-security', async () => {
  const actual = await import('@/lib/api-security');
  return {
    ...actual,
    checkRateLimit: () => ({ allowed: true, remaining: 100, retryAfterMs: 0 }),
    getRateLimitHeaders: () => ({}),
  };
});

import { POST, PUT, DELETE } from '@/app/api/quizzes/route';

const post = async (body: Record<string, unknown>) =>
  (await (await POST({ json: async () => body, url: 'https://app/api/quizzes', headers: new Headers() } as unknown as Parameters<typeof POST>[0])).json()) as Record<string, unknown>;

const put = async (body: Record<string, unknown>) =>
  (await (await PUT({ json: async () => body, url: 'https://app/api/quizzes', headers: new Headers() } as unknown as Parameters<typeof PUT>[0])).json()) as Record<string, unknown>;

const del = async (body: Record<string, unknown>) => {
  const res = await DELETE({ json: async () => body, url: 'https://app/api/quizzes', headers: new Headers() } as unknown as Parameters<typeof DELETE>[0]);
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};

describe('quiz creation for a lesson or unit', () => {
  beforeEach(() => { ops = []; insertedRow = null; existingQuiz = null; attemptCount = 0; });

  it('saves the lesson and unit the teacher created the quiz from', async () => {
    const body = await post({ title: 'اختبار الدرس', questions: [{ type: 'mcq' }], subject_id: 'subj-1', lesson_id: 'lesson-9', unit_id: 'unit-3' });
    expect(body.success).toBe(true);
    expect(insertedRow?.lesson_id).toBe('lesson-9');
    expect(insertedRow?.unit_id).toBe('unit-3');
  });

  it('saves a unit quiz with no lesson', async () => {
    await post({ title: 'اختبار الوحدة', questions: [{ type: 'mcq' }], subject_id: 'subj-1', unit_id: 'unit-3' });
    expect(insertedRow?.unit_id).toBe('unit-3');
    expect(insertedRow?.lesson_id).toBeUndefined();
  });
});

describe('editing a quiz that students already took', () => {
  beforeEach(() => {
    ops = []; attemptCount = 0;
    existingQuiz = { id: 'q1', user_id: 'teacher-1', allow_edit_with_attempts: false };
  });

  it('is refused by default, and says how many attempts exist', async () => {
    attemptCount = 3;
    const res = await PUT({ json: async () => ({ quizId: 'q1', updates: { questions: [{ type: 'mcq' }] } }), url: 'https://app/api/quizzes', headers: new Headers() } as unknown as Parameters<typeof PUT>[0]);
    expect(res.status).toBe(409);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.code).toBe('quiz_has_attempts');
    expect(body.attempts).toBe(3);
  });

  it('goes through when the teacher explicitly allows it on the quiz', async () => {
    attemptCount = 3;
    const res = await PUT({ json: async () => ({ quizId: 'q1', updates: { questions: [{ type: 'mcq' }], allow_edit_with_attempts: true } }), url: 'https://app/api/quizzes', headers: new Headers() } as unknown as Parameters<typeof PUT>[0]);
    expect(res.status).toBe(200);
  });

  it('still edits settings of a taken quiz without touching the questions', async () => {
    attemptCount = 3;
    const body = await put({ quizId: 'q1', updates: { gate_mode: 'next_unit' } });
    expect(body.success).toBe(true);
  });
});

describe('deleting a quiz that has results', () => {
  beforeEach(() => {
    ops = []; attemptCount = 0;
    existingQuiz = { id: 'q1', user_id: 'teacher-1' };
  });

  it('keeps the results by default and detaches them from the deleted quiz', async () => {
    const { status, body } = await del({ quizId: 'q1' });
    expect(status).toBe(200);
    expect(body.success).toBe(true);
    const scoresOp = ops.find((o) => o.table === 'scores');
    expect(scoresOp?.op).toBe('update');
    expect(scoresOp?.payload).toEqual({ quiz_id: null });
    const deleteOp = ops.find((o) => o.table === 'quizzes' && o.op === 'delete');
    expect(deleteOp?.filters.id).toBe('q1');
  });

  it('erases the results when the teacher chose erase', async () => {
    const { status } = await del({ quizId: 'q1', deleteResults: 'erase' });
    expect(status).toBe(200);
    const scoresOp = ops.find((o) => o.table === 'scores');
    expect(scoresOp?.op).toBe('delete');
    expect(scoresOp?.filters.quiz_id).toBe('q1');
    expect(ops.some((o) => o.table === 'scores' && o.op === 'update')).toBe(false);
  });

  it('refuses to delete somebody else quiz', async () => {
    existingQuiz = { id: 'q1', user_id: 'other-teacher' };
    const { status, body } = await del({ quizId: 'q1' });
    expect(status).toBe(403);
    expect(body.success).toBe(false);
    expect(ops.some((o) => o.op === 'delete')).toBe(false);
  });
});

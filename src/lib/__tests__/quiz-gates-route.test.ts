import { describe, expect, it, mock, beforeEach, afterAll } from 'bun:test';

// Bun keeps module mocks for the whole run, so these are put back when the file ends;
// otherwise the fake Supabase client leaks into every later route test.
const realSupabaseModule = await import('@/lib/supabase-server');
const realAuthHelpersModule = await import('@/lib/auth-helpers');
afterAll(() => {
  mock.module('@/lib/supabase-server', () => realSupabaseModule);
  mock.module('@/lib/auth-helpers', () => realAuthHelpersModule);
});

type Query = { table: string; filters: Record<string, unknown>; in?: { col: string; values: unknown[] } };
let queries: Query[] = [];
let quizRows: Array<Record<string, unknown>> = [];
let scoreRows: Array<Record<string, unknown>> = [];
let linkRow: Record<string, unknown> | null = { id: 'link-1' };
let role = 'student';

mock.module('@/lib/supabase-server', () => ({
  supabaseServer: {
    from: (table: string) => {
      const q: Query = { table, filters: {} };
      queries.push(q);
      const chain: Record<string, unknown> = {};
      const self = () => chain;
      chain.select = self;
      chain.eq = (col: string, value: unknown) => { q.filters[col] = value; return chain; };
      chain.in = (col: string, values: unknown[]) => { q.in = { col, values }; return chain; };
      chain.limit = self;
      chain.maybeSingle = async () => {
        if (table === 'teacher_student_links') return { data: linkRow, error: null };
        return { data: null, error: null };
      };
      chain.then = (res: (v: unknown) => unknown) => {
        const data = table === 'quizzes' ? quizRows : table === 'scores' ? scoreRows : [];
        return Promise.resolve(res({ data, error: null })).then(res);
      };
      return chain;
    },
  },
}));

mock.module('@/lib/auth-helpers', async () => {
  const actual = await import('@/lib/auth-helpers');
  return {
    ...actual,
    authenticateRequest: async () => ({ success: true, user: { id: 'student-1', app_metadata: {} } }),
    authErrorResponse: () => new Response('{}', { status: 401 }),
    getUserRole: async () => role,
  };
});

import { GET } from '@/app/api/quizzes/gates/route';

const call = async (subject = 'subj-1') =>
  (await (await GET({ url: `https://app/api/quizzes/gates?subject_id=${subject}`, headers: new Headers() } as unknown as Parameters<typeof GET>[0])).json()) as Record<string, unknown>;

describe('the gate endpoint', () => {
  beforeEach(() => { queries = []; role = 'student'; linkRow = { id: 'link-1' }; });

  it('returns only gate quizzes that actually block, with the caller own result', async () => {
    quizRows = [
      { id: 'q1', user_id: 'teacher-1', subject_id: 'subj-1', lesson_id: 'l1', unit_id: 'u1', is_gate: true, gate_mode: 'next_unit', pass_threshold: 60 },
      { id: 'q2', user_id: 'teacher-1', subject_id: 'subj-1', lesson_id: 'l2', unit_id: 'u1', is_gate: true, gate_mode: 'warn', pass_threshold: 60 },
    ];
    scoreRows = [{ quiz_id: 'q1', score: 7, total: 10 }];
    const body = await call();
    const gates = body.gates as Array<{ id: string; passed: boolean }>;
    expect(gates.map((g) => g.id)).toEqual(['q1']);
    expect(gates[0].passed).toBe(true);
  });

  it('reports an unpassed gate as not passed', async () => {
    quizRows = [{ id: 'q1', user_id: 'teacher-1', subject_id: 'subj-1', lesson_id: 'l1', unit_id: 'u1', is_gate: true, gate_mode: 'next_lesson', pass_threshold: 60 }];
    scoreRows = [];
    const body = await call();
    expect((body.gates as Array<{ passed: boolean }>)[0].passed).toBe(false);
  });

  it('reads only the caller own scores', async () => {
    quizRows = [{ id: 'q1', user_id: 'teacher-1', subject_id: 'subj-1', lesson_id: 'l1', unit_id: 'u1', is_gate: true, gate_mode: 'next_unit', pass_threshold: 60 }];
    scoreRows = [];
    await call();
    const scoresQuery = queries.find((q) => q.table === 'scores');
    expect(scoresQuery?.filters.student_id).toBe('student-1');
  });

  it('refuses a student with no approved link to the teacher', async () => {
    quizRows = [{ id: 'q1', user_id: 'teacher-1', subject_id: 'subj-1', lesson_id: 'l1', unit_id: 'u1', is_gate: true, gate_mode: 'next_unit', pass_threshold: 60 }];
    linkRow = null;
    const res = await GET({ url: 'https://app/api/quizzes/gates?subject_id=subj-1', headers: new Headers() } as unknown as Parameters<typeof GET>[0]);
    expect(res.status).toBe(403);
  });

  it('lets a teacher read the gates of their own quiz', async () => {
    quizRows = [{ id: 'q1', user_id: 'student-1', subject_id: 'subj-1', lesson_id: 'l1', unit_id: 'u1', is_gate: true, gate_mode: 'next_unit', pass_threshold: 60 }];
    linkRow = null;
    const res = await GET({ url: 'https://app/api/quizzes/gates?subject_id=subj-1', headers: new Headers() } as unknown as Parameters<typeof GET>[0]);
    expect(res.status).toBe(200);
  });
});

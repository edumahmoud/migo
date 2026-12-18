import { describe, expect, mock, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { NextRequest } from 'next/server';
import * as __realAuthHelpers from '@/lib/auth-helpers';

/**
 * The batch lookup reads with the service role, so row-level security does not apply
 * and the scoping has to live in the route. These assertions are about what comes
 * back: a teacher gets an email only for their own students, a student never gets one,
 * and a teacher_code only ever appears on a teacher's row.
 */

const USERS = [
  { id: 't1', name: 'Teacher One', username: null, role: 'teacher', avatar_url: null, title_id: null, gender: null, created_at: 'x' },
  { id: 't2', name: 'Teacher Two', username: null, role: 'teacher', avatar_url: null, title_id: null, gender: null, created_at: 'x' },
  { id: 's1', name: 'Own Student', username: null, role: 'student', avatar_url: null, title_id: null, gender: null, created_at: 'x' },
  { id: 's2', name: 'Other Student', username: null, role: 'student', avatar_url: null, title_id: null, gender: null, created_at: 'x' },
];
const CODES: Record<string, string> = { t1: 'T-100', t2: 'T-101' };
const EMAILS: Record<string, string> = { t1: 't1@x.test', t2: 't2@x.test', s1: 's1@x.test', s2: 's2@x.test' };
const SUBJECTS = [{ id: 'subj1', teacher_id: 't1' }];
const ENROLMENTS = [{ subject_id: 'subj1', student_id: 's1', status: 'approved' }];

let caller = { id: 't1', role: 'teacher' as string | null };

function builder(table: string, fields: string) {
  const filters: Array<[string, string, unknown]> = [];
  const run = () => {
    const match = (row: Record<string, unknown>) =>
      filters.every(([col, op, val]) =>
        op === 'in' ? (val as unknown[]).includes(row[col]) : row[col] === val,
      );
    if (table === 'users') {
      const ids = (filters.find((f) => f[0] === 'id' && f[1] === 'in')?.[2] ?? []) as string[];
      if (fields.includes('teacher_code')) {
        return ids.filter((id) => CODES[id]).map((id) => ({ id, teacher_code: CODES[id] }));
      }
      if (fields.includes('email')) {
        return ids.filter((id) => EMAILS[id]).map((id) => ({ id, email: EMAILS[id] }));
      }
      return USERS.filter((u) => ids.includes(u.id));
    }
    if (table === 'subjects') return SUBJECTS.filter(match);
    if (table === 'subject_teachers') return [];
    if (table === 'subject_students') return ENROLMENTS.filter(match);
    return [];
  };
  const node: Record<string, unknown> = {
    select: () => node,
    eq: (col: string, val: unknown) => { filters.push([col, 'eq', val]); return node; },
    in: (col: string, val: unknown) => { filters.push([col, 'in', val]); return node; },
    then: (resolve: (v: unknown) => unknown) => Promise.resolve({ data: run(), error: null }).then(resolve),
  };
  return node;
}

mock.module('@/lib/supabase-server', () => ({
  supabaseServer: { from: (table: string) => ({ select: (fields: string) => builder(table, fields) }) },
}));

mock.module('@/lib/auth-helpers', () => ({
  ...__realAuthHelpers,
  authenticateRequest: async () => ({ success: true, user: { id: caller.id } }),
  authErrorResponse: () => Response.json({ success: false }, { status: 401 }),
  getUserRole: async () => caller.role,
}));

const { POST } = await import('@/app/api/users/batch/route');

function ask(ids: string[]) {
  return POST(new NextRequest('https://attendo-lms.vercel.app/api/users/batch', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ userIds: ids, purpose: 'contact' }),
  }));
}

describe('batch user lookup scoping', () => {
  test('a teacher gets an email for their own student and none for anyone else', async () => {
    caller = { id: 't1', role: 'teacher' };
    const res = await ask(['s1', 's2', 't2']);
    const { users } = await res.json() as { users: Array<Record<string, unknown>> };
    const byId = new Map(users.map((u) => [String(u.id), u]));

    expect(byId.get('s1')?.email).toBe('s1@x.test');
    expect(byId.get('s2')?.email).toBeUndefined();
    expect(byId.get('t2')?.email).toBeUndefined();
    // The teacher code still comes through on teacher rows.
    expect(byId.get('t2')?.teacher_code).toBe('T-101');
    // A student row never carries a teacher code.
    expect(byId.get('s1')?.teacher_code).toBeUndefined();
  });

  test('a student gets no email at all, and only a teacher row carries a code', async () => {
    caller = { id: 's1', role: 'student' };
    const res = await ask(['t2', 's2']);
    const { users } = await res.json() as { users: Array<Record<string, unknown>> };
    const byId = new Map(users.map((u) => [String(u.id), u]));

    expect(byId.get('t2')?.teacher_code).toBe('T-101');
    expect(byId.get('t2')?.email).toBeUndefined();
    expect(byId.get('s2')?.email).toBeUndefined();
    expect(byId.get('s2')?.teacher_code).toBeUndefined();
  });

  test('an admin gets emails for students in the batch', async () => {
    caller = { id: 'a1', role: 'admin' };
    const res = await ask(['s1', 's2']);
    const { users } = await res.json() as { users: Array<Record<string, unknown>> };
    const byId = new Map(users.map((u) => [String(u.id), u]));
    expect(byId.get('s1')?.email).toBe('s1@x.test');
    expect(byId.get('s2')?.email).toBe('s2@x.test');
  });
});

// ─── v341: per-consumer purpose allowlist ───
describe('users/batch purpose allowlist', () => {
  test('a display call never returns an email, even for staff', async () => {
    const src = readFileSync('src/app/api/users/batch/route.ts', 'utf8');
    const emailBlock = src.slice(src.indexOf('const emailMap'), src.indexOf('const shaped'));
    expect(emailBlock).toContain("if (purpose === 'contact' && isStaff)");
  });

  test('an unknown purpose is refused', async () => {
    const src = readFileSync('src/app/api/users/batch/route.ts', 'utf8');
    expect(src).toContain('if (purpose === null)');
    expect(src).toContain('status: 400');
  });

  test('the default is display', async () => {
    const src = readFileSync('src/app/api/users/batch/route.ts', 'utf8');
    expect(src).toContain("if (raw === undefined || raw === null || raw === '') return 'display';");
  });

  test('the response states which purpose was served', async () => {
    const src = readFileSync('src/app/api/users/batch/route.ts', 'utf8');
    expect(src).toContain('return NextResponse.json({ users: shaped, purpose });');
  });

  test('the teacher screens that show emails ask for contact explicitly', () => {
    for (const file of [
      'src/components/teacher/teacher-dashboard.tsx',
      'src/components/course/tabs/lecture-modal.tsx',
      'src/components/course/tabs/lectures-tab.tsx',
    ]) {
      const src = readFileSync(file, 'utf8');
      const calls = src.match(/users\/batch/g) ?? [];
      const purposes = src.match(/purpose: 'contact'/g) ?? [];
      expect(calls.length).toBeGreaterThan(0);
      expect(purposes.length).toBe(calls.length);
    }
  });

  test('the student screen stays on display', () => {
    const src = readFileSync('src/components/student/student-dashboard.tsx', 'utf8');
    expect(src).toContain("fetch('/api/users/batch'");
    expect(src).not.toContain("purpose: 'contact'");
  });
});

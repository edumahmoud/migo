import { beforeEach, describe, expect, mock, test } from 'bun:test';
import * as __realAuthHelpers from '@/lib/auth-helpers';

/**
 * Assigning a video from file management must put it in the course's videos tab.
 *
 * Regression for the 2026-12-16 report: the assign wrote only subject_files, asked for no lesson,
 * and the video never showed in the course. A video now also gets a subject_videos row that points
 * at the same storage object, with the lesson the teacher chose.
 */

const state = {
  inserts: [] as Array<{ table: string; values: Record<string, unknown> }>,
  userFiles: [] as Array<Record<string, unknown>>,
  lesson: null as { id: string } | null,
  lastPart: null as { sort_order: number } | null,
  insertError: null as { message: string } | null,
};

function builder(table: string) {
  const chain: Record<string, unknown> = {};
  const self = () => chain;
  chain.select = self;
  chain.eq = self;
  chain.in = self;
  chain.order = self;
  chain.limit = self;
  chain.insert = (values: Record<string, unknown>) => {
    state.inserts.push({ table, values });
    return Promise.resolve({ error: state.insertError });
  };
  chain.maybeSingle = async () => {
    if (table === 'lessons') return { data: state.lesson, error: null };
    if (table === 'subject_videos') return { data: state.lastPart, error: null };
    return { data: null, error: null };
  };
  chain.then = (resolve: (v: unknown) => unknown) => {
    if (table === 'user_files') return resolve({ data: state.userFiles, error: null });
    return resolve({ data: null, error: null });
  };
  return chain as Record<string, unknown>;
}

mock.module('@/lib/supabase-server', () => ({
  supabaseServer: { from: (table: string) => builder(table) },
}));

mock.module('@/lib/auth-helpers', () => ({
  ...__realAuthHelpers,
  authenticateRequest: async () => ({ success: true, user: { id: 'teacher-1' } }),
  authErrorResponse: () => new Response('no', { status: 401 }),
  verifyOwnership: () => null,
}));

const { POST } = await import('@/app/api/files/bulk-assign/route');

function request(body: Record<string, unknown>) {
  return new Request('http://localhost/api/files/bulk-assign', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }) as never;
}

const videoFile = {
  id: 'file-1',
  file_name: 'lecture.mp4',
  file_type: 'video',
  file_size: 2048,
  file_url: 'https://storage.example/teacher/lecture.mp4',
  visibility: 'public',
};

beforeEach(() => {
  state.inserts = [];
  state.userFiles = [{ ...videoFile }];
  state.lesson = { id: 'lesson-1' };
  state.lastPart = { sort_order: 2 };
  state.insertError = null;
});

describe('a video assigned from files reaches the lesson', () => {
  test('it writes a subject_videos row on the same storage object, last in the lesson', async () => {
    const res = await POST(request({
      fileIds: ['file-1'],
      subjectIds: ['course-1'],
      userId: 'teacher-1',
      lessonBySubject: { 'course-1': 'lesson-1' },
    }));
    const json = await res.json();
    expect(json.success).toBe(true);

    const videoInsert = state.inserts.find((i) => i.table === 'subject_videos');
    expect(videoInsert).toBeDefined();
    expect(videoInsert!.values.video_url).toBe(videoFile.file_url); // same object, not a copy
    expect(videoInsert!.values.lesson_id).toBe('lesson-1');
    expect(videoInsert!.values.subject_id).toBe('course-1');
    expect(videoInsert!.values.sort_order).toBe(3); // after the existing 2
    expect(videoInsert!.values.uploaded_by).toBe('teacher-1');

    // The course files list keeps its row too.
    expect(state.inserts.some((i) => i.table === 'subject_files')).toBe(true);
  });

  test('a video with no lesson is refused instead of landing nowhere', async () => {
    const res = await POST(request({
      fileIds: ['file-1'],
      subjectIds: ['course-1'],
      userId: 'teacher-1',
    }));
    const json = await res.json();
    expect(state.inserts.some((i) => i.table === 'subject_videos')).toBe(false);
    expect(json.data.created).toBe(0);
  });

  test('a lesson from another course is refused', async () => {
    state.lesson = null;
    const res = await POST(request({
      fileIds: ['file-1'],
      subjectIds: ['course-1'],
      userId: 'teacher-1',
      lessonBySubject: { 'course-1': 'lesson-from-elsewhere' },
    }));
    const json = await res.json();
    expect(state.inserts.some((i) => i.table === 'subject_videos')).toBe(false);
    expect(json.data.created).toBe(0);
  });

  test('a non-video file is assigned exactly as before', async () => {
    state.userFiles = [{ ...videoFile, file_name: 'notes.pdf', file_type: 'pdf' }];
    await POST(request({
      fileIds: ['file-1'],
      subjectIds: ['course-1'],
      userId: 'teacher-1',
    }));
    expect(state.inserts.some((i) => i.table === 'subject_videos')).toBe(false);
    expect(state.inserts.some((i) => i.table === 'subject_files')).toBe(true);
  });
});

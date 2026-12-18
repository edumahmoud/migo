import { beforeEach, describe, expect, mock, test } from 'bun:test';
import { NextRequest } from 'next/server';
import * as __realAuthHelpers from '@/lib/auth-helpers';

/**
 * Both lesson/summary image uploads must hand back a URL on /api/files/serve,
 * never a Supabase public URL. The bucket is private; a public URL would be a
 * dead link today and would leak the object if the bucket were ever opened.
 *
 * Runs against a stubbed Supabase client, so nothing is uploaded anywhere.
 */

type Upload = { bucket: string; path: string; options?: Record<string, unknown> };
const uploads: Upload[] = [];
let authOk = true;
let uploadError: string | null = null;

mock.module('@/lib/auth-helpers', () => ({
  ...__realAuthHelpers,
  authenticateRequest: async () =>
    authOk
      ? { success: true, user: { id: 'user-1' } }
      : { success: false, status: 401, error: 'غير مصرح' },
  authErrorResponse: (r: { status?: number; error?: string }) =>
    new Response(JSON.stringify({ error: r.error ?? 'unauthorized' }), { status: r.status ?? 401 }),
}));

mock.module('@/lib/supabase-server', () => ({
  supabaseServer: {
    storage: {
      from: (bucket: string) => ({
        upload: async (path: string, _body: ArrayBuffer, options?: Record<string, unknown>) => {
          uploads.push({ bucket, path, options });
          return uploadError
            ? { data: null, error: { message: uploadError } }
            : { data: { path }, error: null };
        },
      }),
    },
  },
}));

const { POST: lessonsPost } = await import('@/app/api/lessons/upload-image/route');
const { POST: summariesPost } = await import('@/app/api/summaries/upload-image/route');

function form(fields: Record<string, string | File>) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v as string | File);
  return fd;
}

function req(fd: FormData) {
  return new NextRequest('https://attendo-lms.vercel.app/api/lessons/upload-image', {
    method: 'POST',
    body: fd,
  });
}

const png = () => new File([new Uint8Array([137, 80, 78, 71])], 'chart.png', { type: 'image/png' });

beforeEach(() => {
  uploads.length = 0;
  authOk = true;
  uploadError = null;
});

describe('lesson image upload hands back the serving route', () => {
  test('returns /api/files/serve for the stored object, not a public URL', async () => {
    const res = await lessonsPost(req(form({ file: png(), subject_id: 'subject-9' })));
    expect(res.status).toBe(200);
    const { url } = (await res.json()) as { url: string };

    expect(uploads).toHaveLength(1);
    expect(uploads[0].bucket).toBe('lesson-images');
    expect(uploads[0].path).toStartWith('lessons/subject-9/user-1/');
    expect(url).toBe(
      `https://attendo-lms.vercel.app/api/files/serve?bucket=lesson-images&path=${encodeURIComponent(uploads[0].path)}`,
    );
    expect(url).not.toInclude('/storage/v1/object/public/');
    expect(url).not.toInclude('/object/sign/');
  });

  test('summary images use the same route and the same bucket', async () => {
    const res = await summariesPost(req(form({ file: png() })));
    expect(res.status).toBe(200);
    const { url } = (await res.json()) as { url: string };
    expect(uploads[0].bucket).toBe('lesson-images');
    expect(uploads[0].path).toStartWith('summary-images/user-1/');
    expect(url).toStartWith('https://attendo-lms.vercel.app/api/files/serve?bucket=lesson-images&path=');
    expect(url).not.toInclude('/storage/v1/object/public/');
  });

  test('no session means no upload', async () => {
    authOk = false;
    const res = await lessonsPost(req(form({ file: png(), subject_id: 'subject-9' })));
    expect(res.status).toBe(401);
    expect(uploads).toHaveLength(0);
  });

  test('a non-image is refused before it reaches storage', async () => {
    const exe = new File([new Uint8Array([1, 2, 3])], 'x.exe', { type: 'application/octet-stream' });
    const res = await lessonsPost(req(form({ file: exe, subject_id: 'subject-9' })));
    expect(res.status).toBe(400);
    expect(uploads).toHaveLength(0);
  });

  test('a lesson image still needs a subject', async () => {
    const res = await lessonsPost(req(form({ file: png() })));
    expect(res.status).toBe(400);
    expect(uploads).toHaveLength(0);
  });

  test('a storage failure does not hand back a URL', async () => {
    uploadError = 'bucket not found';
    const res = await lessonsPost(req(form({ file: png(), subject_id: 'subject-9' })));
    expect(res.status).toBe(500);
    const body = (await res.json()) as { url?: string };
    expect(body.url).toBeUndefined();
  });
});

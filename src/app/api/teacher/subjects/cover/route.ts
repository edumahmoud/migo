import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { authenticateRequest, authErrorResponse, getUserRole } from '@/lib/auth-helpers';

export const dynamic = 'force-dynamic';

/**
 * POST /api/teacher/subjects/cover — upload a course cover image.
 *
 * Why this exists: the browser used to write the cover straight into the `video-files` bucket, and
 * that bucket's upload policy only allows a teacher whose account already owns at least one course.
 * A teacher creating their FIRST course therefore could not upload a cover, the client swallowed the
 * error, and the course was saved with no image at all. Uploading through the server removes the
 * ordering trap: the file is written with the service role, and the course row is saved afterwards.
 *
 * The stored shape is unchanged — `<uid>/thumbnails/<file>` in `video-files`, the public URL form the
 * app already stores in `subjects.thumbnail_url` and already serves through /api/files/serve.
 */

const MAX_BYTES = 5 * 1024 * 1024;
const ALLOWED = new Map<string, string>([
  ['image/jpeg', 'jpg'],
  ['image/png', 'png'],
  ['image/webp', 'webp'],
  ['image/gif', 'gif'],
]);

export async function POST(request: NextRequest) {
  const auth = await authenticateRequest(request);
  if (!auth.success) return authErrorResponse(auth);

  const role = await getUserRole(auth.user.id);
  if (role !== 'teacher' && role !== 'admin' && role !== 'superadmin') {
    return NextResponse.json({ success: false, error: 'غير مصرح برفع صورة مقرر' }, { status: 403 });
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json({ success: false, error: 'لم يتم استلام الملف' }, { status: 400 });
  }

  const file = form.get('file');
  if (!(file instanceof File)) {
    return NextResponse.json({ success: false, error: 'لم يتم استلام الملف' }, { status: 400 });
  }
  const ext = ALLOWED.get(file.type);
  if (!ext) {
    return NextResponse.json({ success: false, error: 'صيغة الصورة غير مدعومة' }, { status: 400 });
  }
  if (file.size > MAX_BYTES) {
    return NextResponse.json({ success: false, error: 'حجم الصورة أكبر من 5 ميجابايت' }, { status: 400 });
  }

  const path = `${auth.user.id}/thumbnails/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
  const bytes = new Uint8Array(await file.arrayBuffer());
  const { error } = await supabaseServer.storage
    .from('video-files')
    .upload(path, bytes, { contentType: file.type, cacheControl: '3600', upsert: false });
  if (error) {
    console.error('[subjects/cover] upload failed:', error.message);
    return NextResponse.json({ success: false, error: 'فشل رفع صورة المقرر' }, { status: 500 });
  }

  const { data } = supabaseServer.storage.from('video-files').getPublicUrl(path);
  return NextResponse.json({ success: true, path, url: data.publicUrl });
}

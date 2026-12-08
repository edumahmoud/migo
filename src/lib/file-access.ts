import { supabaseServer } from '@/lib/supabase-server';
import { PRIVATE_BUCKETS, type PrivateBucket } from '@/lib/file-paths';

/**
 * Authorization for /api/files/serve: decides whether `userId` may read
 * `bucket/path` from a private storage bucket. The route signs only after
 * this returns true.
 */

export type { PrivateBucket } from '@/lib/file-paths';
export { PRIVATE_BUCKETS, parsePublicStorageUrl } from '@/lib/file-paths';

async function isAdmin(userId: string): Promise<boolean> {
  const { data } = await supabaseServer.from('users').select('role').eq('id', userId).maybeSingle();
  const role = (data as { role?: string } | null)?.role;
  return role === 'admin' || role === 'superadmin';
}

/** Caller teaches (owns or assists) the subject, or is an approved enrolled student. */
async function canAccessSubject(userId: string, subjectId: string): Promise<boolean> {
  const { data: subject } = await supabaseServer
    .from('subjects').select('teacher_id').eq('id', subjectId).maybeSingle();
  if ((subject as { teacher_id?: string } | null)?.teacher_id === userId) return true;

  const { data: assistant } = await supabaseServer
    .from('subject_teachers').select('id').eq('subject_id', subjectId).eq('teacher_id', userId).maybeSingle();
  if (assistant) return true;

  const { data: enrolled } = await supabaseServer
    .from('subject_students').select('id').eq('subject_id', subjectId).eq('student_id', userId).eq('status', 'approved').maybeSingle();
  return !!enrolled;
}

/** subjectId for a stored file URL via subject_files / subject_videos rows. */
async function subjectIdForStoredUrl(table: 'subject_files' | 'subject_videos', column: 'file_url' | 'video_url', path: string): Promise<string | null> {
  const { data } = await supabaseServer
    .from(table).select('subject_id').ilike(column, `%${path}%`).limit(1).maybeSingle();
  return (data as { subject_id?: string } | null)?.subject_id ?? null;
}

export async function canAccessFile(userId: string, bucket: PrivateBucket, path: string): Promise<boolean> {
  if (!path || path.includes('..')) return false;
  const folder1 = path.split('/')[0] ?? '';

  if (bucket === 'report-evidence') {
    // Evidence is private to the uploader and admins. Other parties see it
    // through the reports UI, which embeds it only where both sides already
    // see the report text.
    if (folder1 === userId) return true;
    return isAdmin(userId);
  }

  if (bucket === 'user-files') {
    // Avatars (<uid>/avatar_*.*) and platform-announcement images are shown to
    // every signed-in user by design; the caller is already authenticated.
    if (/^[^/]+\/avatar_\d+\.[a-z0-9]+$/i.test(path)) return true;
    if (path.startsWith('platform-announcements/')) return true;
    // Institution logo: the platform's own branding, shown to every visitor
    // who reaches an authenticated page.
    if (path.startsWith('institution/')) return true;
    if (folder1 === userId) return true;
    if (await isAdmin(userId)) return true;
    // Shared directly with the caller?
    const { data: uf } = await supabaseServer
      .from('user_files').select('id').ilike('file_url', `%${path}%`).limit(1).maybeSingle();
    if (uf) {
      const { data: share } = await supabaseServer
        .from('file_shares').select('id').eq('file_id', (uf as { id: string }).id).eq('shared_with', userId).maybeSingle();
      if (share) return true;
    }
    // Attached to a subject the caller teaches or is enrolled in?
    const subjectId = await subjectIdForStoredUrl('subject_files', 'file_url', path);
    if (subjectId && (await canAccessSubject(userId, subjectId))) return true;
    return false;
  }

  if (bucket === 'video-files') {
    if (folder1 === userId) return true;
    if (await isAdmin(userId)) return true;
    // Path layout: <uploader>/videos/<subjectId>/<file>
    const pathSubject = path.split('/')[2] ?? '';
    if (/^[0-9a-f-]{36}$/i.test(pathSubject) && (await canAccessSubject(userId, pathSubject))) return true;
    const subjectId = await subjectIdForStoredUrl('subject_videos', 'video_url', path);
    if (subjectId && (await canAccessSubject(userId, subjectId))) return true;
    // Course cover image (<uploader>/thumbnails/<file>): shown on the course
    // cards and catalog to any signed-in user, like the institution logo.
    if (path.split('/')[1] === 'thumbnails') {
      const { data: cover } = await supabaseServer
        .from('subjects').select('id').ilike('thumbnail_url', `%/${path}`).limit(1).maybeSingle();
      if (cover) return true;
    }
    return false;
  }

  if (bucket === 'subject-files') {
    // Path layout: courses/<subjectId>/<file>
    const pathSubject = path.split('/')[1] ?? '';
    if (/^[0-9a-f-]{36}$/i.test(pathSubject) && (await canAccessSubject(userId, pathSubject))) return true;
    const subjectId = await subjectIdForStoredUrl('subject_files', 'file_url', path);
    if (subjectId && (await canAccessSubject(userId, subjectId))) return true;
    return isAdmin(userId);
  }

  if (bucket === 'lesson-images') {
    // Images embedded in lesson content. While the bucket was public these were
    // readable by anyone on the internet, so any signed-in user may read them.
    return true;
  }

  return false;
}

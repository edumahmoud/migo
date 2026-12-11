import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { authenticateRequest, authErrorResponse, getUserRole } from '@/lib/auth-helpers';

/**
 * POST /api/videos/visibility
 *
 * Show or hide a video inside the course. Hiding never unassigns: the video keeps
 * its lesson and its place, it just stops reaching students.
 *
 * Body: { videoId: string, visible: boolean }
 */
export async function POST(request: NextRequest) {
  const auth = await authenticateRequest(request);
  if (!auth.success) return authErrorResponse(auth);

  try {
    const body = await request.json();
    const { videoId, visible } = body as { videoId?: string; visible?: boolean };
    if (!videoId || typeof visible !== 'boolean') {
      return NextResponse.json({ success: false, error: 'بيانات غير مكتملة' }, { status: 400 });
    }

    const { data: video } = await supabaseServer
      .from('subject_videos')
      .select('id, uploaded_by, subject_id')
      .eq('id', videoId)
      .maybeSingle();
    if (!video) {
      return NextResponse.json({ success: false, error: 'الفيديو غير موجود' }, { status: 404 });
    }

    const row = video as { uploaded_by: string; subject_id: string | null };
    const role = await getUserRole(auth.user.id);
    let allowed = row.uploaded_by === auth.user.id || role === 'admin' || role === 'superadmin';

    // A co-teacher of the course may hide its videos too.
    if (!allowed && row.subject_id && role === 'teacher') {
      const { data: owner } = await supabaseServer
        .from('subjects').select('id').eq('id', row.subject_id).eq('teacher_id', auth.user.id).maybeSingle();
      const { data: coTeacher } = await supabaseServer
        .from('subject_teachers').select('id').eq('subject_id', row.subject_id).eq('teacher_id', auth.user.id).maybeSingle();
      allowed = Boolean(owner || coTeacher);
    }
    if (!allowed) {
      return NextResponse.json({ success: false, error: 'غير مصرح بتغيير ظهور هذا الفيديو' }, { status: 403 });
    }

    const { error } = await supabaseServer
      .from('subject_videos')
      .update({ is_visible: visible, updated_at: new Date().toISOString() })
      .eq('id', videoId);

    if (error) {
      console.error('[videos/visibility] update failed:', error.message);
      return NextResponse.json({ success: false, error: 'تعذّر تحديث ظهور الفيديو' }, { status: 500 });
    }

    return NextResponse.json({ success: true, is_visible: visible });
  } catch (error) {
    console.error('[videos/visibility] unexpected:', error);
    return NextResponse.json({ success: false, error: 'حدث خطأ غير متوقع' }, { status: 500 });
  }
}

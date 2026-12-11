import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { authenticateRequest, authErrorResponse, getUserRole } from '@/lib/auth-helpers';

/**
 * POST /api/videos/assign
 *
 * Puts a library video inside a course by assigning it to a lesson. This is the
 * only way a video reaches a course: until it is assigned it belongs to nobody but
 * its uploader, and no student sees it.
 *
 * Any account that can teach the course may assign (its own teacher or a
 * co-teacher), not admins only. The lesson is required and must be one of that
 * course's own lessons.
 */
export async function POST(request: NextRequest) {
  const auth = await authenticateRequest(request);
  if (!auth.success) return authErrorResponse(auth);

  try {
    const body = await request.json();
    const { videoId, subjectId, lessonId } = body as {
      videoId?: string;
      subjectId?: string;
      lessonId?: string;
    };

    if (!videoId || !subjectId || !lessonId) {
      return NextResponse.json(
        { success: false, error: 'اختر المقرر والدرس قبل الإسناد' },
        { status: 400 },
      );
    }

    const role = await getUserRole(auth.user.id);
    if (!role || (role !== 'teacher' && role !== 'admin' && role !== 'superadmin')) {
      return NextResponse.json({ success: false, error: 'الإسناد متاح لحسابات المدرسين فقط' }, { status: 403 });
    }

    // The caller must be able to teach this course.
    if (role === 'teacher') {
      const { data: owner } = await supabaseServer
        .from('subjects').select('id').eq('id', subjectId).eq('teacher_id', auth.user.id).maybeSingle();
      const { data: coTeacher } = await supabaseServer
        .from('subject_teachers').select('id').eq('subject_id', subjectId).eq('teacher_id', auth.user.id).maybeSingle();
      if (!owner && !coTeacher) {
        return NextResponse.json({ success: false, error: 'غير مصرح بإسناد فيديوهات في هذا المقرر' }, { status: 403 });
      }
    }

    // The video must be the caller's own library video, or already in this course.
    const { data: video } = await supabaseServer
      .from('subject_videos')
      .select('id, uploaded_by, subject_id, lesson_id')
      .eq('id', videoId)
      .maybeSingle();
    if (!video) {
      return NextResponse.json({ success: false, error: 'الفيديو غير موجود' }, { status: 404 });
    }
    const row = video as { uploaded_by: string; subject_id: string | null };
    const mine = row.uploaded_by === auth.user.id;
    if (!mine && row.subject_id !== subjectId) {
      return NextResponse.json({ success: false, error: 'غير مصرح بإسناد هذا الفيديو' }, { status: 403 });
    }

    // The lesson must belong to the same course.
    const { data: lesson } = await supabaseServer
      .from('lessons')
      .select('id')
      .eq('id', lessonId)
      .eq('subject_id', subjectId)
      .maybeSingle();
    if (!lesson) {
      return NextResponse.json({ success: false, error: 'الدرس المختار غير موجود في هذا المقرر' }, { status: 400 });
    }

    // A lesson holds several videos as parts; the new one goes last.
    const { data: lastPart } = await supabaseServer
      .from('subject_videos')
      .select('sort_order')
      .eq('lesson_id', lessonId)
      .order('sort_order', { ascending: false })
      .limit(1)
      .maybeSingle();
    const nextOrder = Number((lastPart as { sort_order?: number } | null)?.sort_order ?? -1) + 1;

    const { error } = await supabaseServer
      .from('subject_videos')
      .update({
        subject_id: subjectId,
        lesson_id: lessonId,
        sort_order: nextOrder,
        assigned_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq('id', videoId);

    if (error) {
      console.error('[videos/assign] update failed:', error.message);
      return NextResponse.json({ success: false, error: 'تعذّر إسناد الفيديو' }, { status: 500 });
    }

    return NextResponse.json({ success: true, lesson_id: lessonId, sort_order: nextOrder });
  } catch (error) {
    console.error('[videos/assign] unexpected:', error);
    return NextResponse.json({ success: false, error: 'حدث خطأ غير متوقع' }, { status: 500 });
  }
}

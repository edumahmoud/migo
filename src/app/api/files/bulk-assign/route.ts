import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { authenticateRequest, authErrorResponse, verifyOwnership } from '@/lib/auth-helpers';

/**
 * Bulk assign user files to courses (subjects) without re-uploading.
 * Creates subject_files records by referencing existing user_file data.
 */
export async function POST(request: NextRequest) {
  const authResult = await authenticateRequest(request);
  if (!authResult.success) return authErrorResponse(authResult);

  try {
    const body = await request.json();
    const { fileIds, subjectIds, userId, lessonBySubject } = body as {
      fileIds: string[];
      subjectIds: string[];
      userId: string;
      /** Course id -> lesson id. Required for a video: a video reaches a course only through a lesson. */
      lessonBySubject?: Record<string, string>;
    };

    if (!fileIds?.length || !subjectIds?.length || !userId) {
      return NextResponse.json(
        { success: false, error: 'معرفات الملفات والمقررات ومعرف المستخدم مطلوبة' },
        { status: 400 }
      );
    }

    // Verify that the authenticated user matches the requested userId
    const ownershipError = verifyOwnership(authResult.user.id, userId);
    if (ownershipError) return authErrorResponse(ownershipError);

    // Fetch all user_files by IDs
    const { data: userFiles, error: fetchError } = await supabaseServer
      .from('user_files')
      .select('*')
      .in('id', fileIds);

    if (fetchError || !userFiles?.length) {
      return NextResponse.json(
        { success: false, error: 'لم يتم العثور على الملفات' },
        { status: 404 }
      );
    }

    // Only allow public files to be assigned
    const publicFiles = userFiles.filter((f: Record<string, unknown>) => f.visibility === 'public');
    if (publicFiles.length === 0) {
      return NextResponse.json(
        { success: false, error: 'فقط الملفات العامة يمكن إسنادها للمقررات' },
        { status: 400 }
      );
    }

    // Check for existing assignments to avoid duplicates
    const { data: existingAssignments } = await supabaseServer
      .from('subject_files')
      .select('user_file_id, subject_id')
      .in('user_file_id', publicFiles.map((f: Record<string, unknown>) => f.id))
      .in('subject_id', subjectIds);

    const existingSet = new Set(
      (existingAssignments || []).map((a: Record<string, unknown>) => `${a.user_file_id}||${a.subject_id}`)
    );

    let created = 0;
    let skipped = 0;
    const errors: string[] = [];

    for (const file of publicFiles) {
      for (const subjectId of subjectIds) {
        const key = `${file.id}||${subjectId}`;
        if (existingSet.has(key)) {
          skipped++;
          continue;
        }

        const insertData: Record<string, unknown> = {
          subject_id: subjectId,
          uploaded_by: userId,
          file_name: file.file_name,
          file_type: file.file_type,
          file_size: file.file_size,
          file_url: file.file_url,
          visibility: 'public',
          user_file_id: file.id,
        };

        // A video is only in a course through a lesson: the videos tab reads subject_videos, so the
        // same storage object gets a row there with the lesson it belongs to. Nothing is re-uploaded;
        // file_url is the user_files object that already exists.
        const fileType = String(file.file_type ?? '').toLowerCase();
        const isVideo = fileType === 'video' || fileType.startsWith('video/');
        if (isVideo) {
          const lessonId = lessonBySubject?.[subjectId];
          if (!lessonId) {
            errors.push(`فيديو بلا درس: ${file.file_name}`);
            continue;
          }
          const { data: lesson } = await supabaseServer
            .from('lessons')
            .select('id')
            .eq('id', lessonId)
            .eq('subject_id', subjectId)
            .maybeSingle();
          if (!lesson) {
            errors.push(`الدرس المختار لا يخص هذا المقرر: ${file.file_name}`);
            continue;
          }
          const { data: lastPart } = await supabaseServer
            .from('subject_videos')
            .select('sort_order')
            .eq('lesson_id', lessonId)
            .order('sort_order', { ascending: false })
            .limit(1)
            .maybeSingle();
          const nextOrder = Number((lastPart as { sort_order?: number } | null)?.sort_order ?? -1) + 1;
          const { error: videoError } = await supabaseServer
            .from('subject_videos')
            .insert({
              subject_id: subjectId,
              uploaded_by: userId,
              title: file.file_name,
              video_url: file.file_url,
              video_type: file.file_type || 'video/mp4',
              video_size: Number(file.file_size) || 0,
              // subject_videos.chk_video_source allows only 'upload' or 'external'.
              video_source: 'upload',
              lesson_id: lessonId,
              sort_order: nextOrder,
              assigned_at: new Date().toISOString(),
            });
          if (videoError) {
            errors.push(`فشل ربط الفيديو بالدرس ${file.file_name}: ${videoError.message}`);
            continue;
          }
        }

        const { error: insertError } = await supabaseServer
          .from('subject_files')
          .insert(insertData);

        if (insertError) {
          // Try without visibility/user_file_id if columns don't exist yet
          if (insertError.message?.includes('does not exist') || insertError.message?.includes('schema cache')) {
            const basicData: Record<string, unknown> = {
              subject_id: subjectId,
              uploaded_by: userId,
              file_name: file.file_name,
              file_type: file.file_type,
              file_size: file.file_size,
              file_url: file.file_url,
            };
            const { error: basicError } = await supabaseServer
              .from('subject_files')
              .insert(basicData);
            if (basicError) {
              errors.push(`فشل إسناد ${file.file_name}: ${basicError.message}`);
            } else {
              created++;
            }
          } else {
            errors.push(`فشل إسناد ${file.file_name}: ${insertError.message}`);
          }
        } else {
          created++;
        }
      }
    }

    return NextResponse.json({
      success: true,
      data: { created, skipped, errors: errors.length > 0 ? errors : undefined },
    });
  } catch (error) {
    console.error('Bulk assign error:', error);
    return NextResponse.json(
      { success: false, error: 'حدث خطأ غير متوقع' },
      { status: 500 }
    );
  }
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as GET, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as HEAD, apiNotFound as OPTIONS };

import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { authenticateRequest, authErrorResponse } from '@/lib/auth-helpers';

// =====================================================
// GET /api/lessons/[id]/notes
//   Returns the current user's notes for this lesson.
//   Teachers get nothing (notes are student-only).
// =====================================================
// POST /api/lessons/[id]/notes
//   Body: { content: string, position_seconds?: number }
//   Upserts the user's note for this lesson (one per student per lesson).
// =====================================================

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function GET(request: NextRequest, { params }: RouteParams) {
  try {
    const authResult = await authenticateRequest(request);
    if (!authResult.success) return authErrorResponse(authResult);

    const userId = authResult.user.id;
    const { id: lessonId } = await params;

    if (!lessonId) return NextResponse.json({ error: API_ERRORS.LESSON_ID_REQUIRED, code: 'LESSON_ID_REQUIRED' }, { status: 400 });

    const { data: note, error } = await supabaseServer
      .from('lesson_notes')
      .select('id, content, position_seconds, updated_at')
      .eq('lesson_id', lessonId)
      .eq('student_id', userId)
      .maybeSingle();

    if (error) {
      console.error('[Lesson Notes GET] error:', error.message);
      return NextResponse.json({ error: API_ERRORS.NOTE_FETCH_FAILED, code: 'NOTE_FETCH_FAILED' }, { status: 500 });
    }

    return NextResponse.json({ note: note || null });
  } catch (err) {
    console.error('[Lesson Notes GET] unexpected:', err);
    return NextResponse.json({ error: API_ERRORS.INTERNAL_ERROR, code: 'INTERNAL_ERROR' }, { status: 500 });
  }
}

export async function POST(request: NextRequest, { params }: RouteParams) {
  try {
    const authResult = await authenticateRequest(request);
    if (!authResult.success) return authErrorResponse(authResult);

    const userId = authResult.user.id;
    const { id: lessonId } = await params;

    if (!lessonId) return NextResponse.json({ error: API_ERRORS.LESSON_ID_REQUIRED, code: 'LESSON_ID_REQUIRED' }, { status: 400 });

    let body: { content?: string; position_seconds?: number | null };
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: API_ERRORS.INVALID_JSON, code: 'INVALID_JSON' }, { status: 400 });
    }

    if (!body.content || typeof body.content !== 'string' || body.content.trim().length === 0) {
      return NextResponse.json({ error: API_ERRORS.CONTENT_REQUIRED, code: 'CONTENT_REQUIRED' }, { status: 400 });
    }

    // Upsert: one note per student per lesson (UNIQUE constraint)
    const upsertPayload = {
      lesson_id: lessonId,
      student_id: userId,
      content: body.content.trim(),
      position_seconds: body.position_seconds ?? null,
    };

    const { data: note, error: upsertErr } = await supabaseServer
      .from('lesson_notes')
      .upsert(upsertPayload, { onConflict: 'lesson_id,student_id' })
      .select('id, content, position_seconds, updated_at')
      .single();

    if (upsertErr) {
      console.error('[Lesson Notes POST] upsert error:', upsertErr.message);
      return NextResponse.json(
        { error: API_ERRORS.NOTE_SAVE_FAILED, code: 'NOTE_SAVE_FAILED' },
        { status: 500 },
      );
    }

    return NextResponse.json({ note });
  } catch (err) {
    console.error('[Lesson Notes POST] unexpected:', err);
    return NextResponse.json({ error: API_ERRORS.INTERNAL_ERROR, code: 'INTERNAL_ERROR' }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest, { params }: RouteParams) {
  try {
    const authResult = await authenticateRequest(request);
    if (!authResult.success) return authErrorResponse(authResult);

    const userId = authResult.user.id;
    const { id: lessonId } = await params;

    if (!lessonId) return NextResponse.json({ error: API_ERRORS.LESSON_ID_REQUIRED, code: 'LESSON_ID_REQUIRED' }, { status: 400 });

    const { error } = await supabaseServer
      .from('lesson_notes')
      .delete()
      .eq('lesson_id', lessonId)
      .eq('student_id', userId);

    if (error) {
      console.error('[Lesson Notes DELETE] error:', error.message);
      return NextResponse.json({ error: API_ERRORS.NOTE_DELETE_FAILED, code: 'NOTE_DELETE_FAILED' }, { status: 500 });
    }

    return NextResponse.json({ success: true });
  } catch (err) {
    console.error('[Lesson Notes DELETE] unexpected:', err);
    return NextResponse.json({ error: API_ERRORS.INTERNAL_ERROR, code: 'INTERNAL_ERROR' }, { status: 500 });
  }
}

import { apiNotFound } from '@/lib/api-not-found';
import { API_ERRORS } from '@/lib/api-errors';
export { apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as OPTIONS };

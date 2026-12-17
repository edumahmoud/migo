import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { authenticateRequest, authErrorResponse, getUserRole } from '@/lib/auth-helpers';

/**
 * POST /api/lesson-units/reorder
 *
 * Reorder units within a subject.
 * Body: { subject_id, ordered_unit_ids: string[] }
 *
 * Updates order_index for each unit to match its position in the array.
 */
export async function POST(request: NextRequest) {
  try {
    const authResult = await authenticateRequest(request);
    if (!authResult.success) return authErrorResponse(authResult);

    const userId = authResult.user.id;
    const body = await request.json();
    const { subject_id, ordered_unit_ids } = body;

    if (!subject_id) {
      return NextResponse.json({ error: API_ERRORS.SUBJECT_ID_REQUIRED, code: 'SUBJECT_ID_REQUIRED' }, { status: 400 });
    }
    if (!Array.isArray(ordered_unit_ids) || ordered_unit_ids.some((id) => typeof id !== 'string')) {
      return NextResponse.json({ error: API_ERRORS.ORDERED_UNIT_IDS_INVALID, code: 'ORDERED_UNIT_IDS_INVALID' }, { status: 400 });
    }

    const role = await getUserRole(userId);
    const isAdmin = role === 'admin' || role === 'superadmin';

    // Verify access
    if (!isAdmin) {
      const { data: subject } = await supabaseServer
        .from('subjects')
        .select('teacher_id')
        .eq('id', subject_id)
        .maybeSingle();

      if (!subject) {
        return NextResponse.json({ error: API_ERRORS.SUBJECT_NOT_FOUND, code: 'SUBJECT_NOT_FOUND' }, { status: 404 });
      }
      if (subject.teacher_id !== userId) {
        const { data: coTeacher } = await supabaseServer
          .from('subject_teachers')
          .select('id')
          .eq('subject_id', subject_id)
          .eq('teacher_id', userId)
          .maybeSingle();
        if (!coTeacher) {
          return NextResponse.json({ error: API_ERRORS.SUBJECT_ACCESS_FORBIDDEN, code: 'SUBJECT_ACCESS_FORBIDDEN' }, { status: 403 });
        }
      }
    }

    // Update each unit's order_index
    const updates = ordered_unit_ids.map((unitId: string, index: number) =>
      supabaseServer
        .from('lesson_units')
        .update({ order_index: index, updated_at: new Date().toISOString() })
        .eq('id', unitId)
        .eq('subject_id', subject_id),
    );

    const results = await Promise.all(updates);
    const failed = results.find((r) => r.error);
    if (failed?.error) {
      console.error('[LessonUnits Reorder API] Update error:', failed.error.message);
      return NextResponse.json({ error: API_ERRORS.UNITS_REORDER_FAILED, code: 'UNITS_REORDER_FAILED' }, { status: 500 });
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('[LessonUnits Reorder API] POST unexpected error:', error);
    return NextResponse.json({ error: API_ERRORS.INTERNAL_ERROR, code: 'INTERNAL_ERROR' }, { status: 500 });
  }
}

import { apiNotFound } from '@/lib/api-not-found';
import { API_ERRORS } from '@/lib/api-errors';
export { apiNotFound as GET, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as HEAD, apiNotFound as OPTIONS };

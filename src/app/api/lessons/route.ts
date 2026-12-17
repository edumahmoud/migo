import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { authenticateRequest, authErrorResponse, getUserRole } from '@/lib/auth-helpers';
import type { Lesson } from '@/lib/types';
import { loadStudentLocks, lessonLockReason } from '@/lib/quiz-gate-server';

/**
 * GET /api/lessons?subject_id=xxx
 *
 * List lessons for a subject.
 * - Students: only see published lessons in enrolled subjects
 * - Teachers/admins: see all lessons in their subjects
 */
export async function GET(request: NextRequest) {
  try {
    const authResult = await authenticateRequest(request);
    if (!authResult.success) return authErrorResponse(authResult);

    const userId = authResult.user.id;
    const { searchParams } = new URL(request.url);
    const subjectId = searchParams.get('subject_id');

    if (!subjectId) {
      return NextResponse.json(
        { error: API_ERRORS.SUBJECT_ID_REQUIRED, code: 'SUBJECT_ID_REQUIRED' },
        { status: 400 },
      );
    }

    // Get user role from DB (source of truth)
    const role = await getUserRole(userId);
    const isTeacherOrAdmin = role === 'teacher' || role === 'admin' || role === 'superadmin';

    // Verify user has access to this subject
    if (isTeacherOrAdmin) {
      // Check if user is teacher of this subject (owner or co-teacher)
      const { data: subject } = await supabaseServer
        .from('subjects')
        .select('teacher_id')
        .eq('id', subjectId)
        .single();

      const isOwner = subject?.teacher_id === userId;

      // Also check co-teacher access
      let isCoTeacher = false;
      if (!isOwner) {
        const { data: coTeacherEntry } = await supabaseServer
          .from('subject_teachers')
          .select('id')
          .eq('subject_id', subjectId)
          .eq('teacher_id', userId)
          .maybeSingle();
        isCoTeacher = !!coTeacherEntry;
      }

      // Admins can access any subject
      const isAdmin = role === 'admin' || role === 'superadmin';

      if (!isOwner && !isCoTeacher && !isAdmin) {
        return NextResponse.json(
          { error: API_ERRORS.SUBJECT_ACCESS_FORBIDDEN, code: 'SUBJECT_ACCESS_FORBIDDEN' },
          { status: 403 },
        );
      }

      // Teachers/admins see all lessons
      const { data: lessons, error } = await supabaseServer
        .from('lessons')
        .select('*')
        .eq('subject_id', subjectId)
        .order('order_index', { ascending: true });

      if (error) {
        console.error('[Lessons API] Fetch error:', error.message);
        return NextResponse.json(
          { error: API_ERRORS.LESSONS_FETCH_FAILED, code: 'LESSONS_FETCH_FAILED' },
          { status: 500 },
        );
      }

      return NextResponse.json({ lessons: lessons as Lesson[] });
    } else {
      // Student: check enrollment — use maybeSingle() (returns null if no row, not an error)
      const { data: enrollment } = await supabaseServer
        .from('subject_students')
        .select('status')
        .eq('subject_id', subjectId)
        .eq('student_id', userId)
        .maybeSingle();

      if (!enrollment || enrollment.status !== 'approved') {
        return NextResponse.json(
          { error: API_ERRORS.SUBJECT_ENROLLMENT_MISSING, code: 'SUBJECT_ENROLLMENT_MISSING' },
          { status: 403 },
        );
      }

      // Students only see published lessons
      const { data: lessons, error } = await supabaseServer
        .from('lessons')
        .select('*')
        .eq('subject_id', subjectId)
        .eq('status', 'published')
        .order('order_index', { ascending: true });

      if (error) {
        console.error('[Lessons API] Fetch error:', error.message);
        return NextResponse.json(
          { error: API_ERRORS.LESSONS_FETCH_FAILED, code: 'LESSONS_FETCH_FAILED' },
          { status: 500 },
        );
      }

      // A lesson the student's gates or prerequisites hold is still listed, so the path shows where it
      // sits, but it says it is locked and its body is not sent. The same rule the screens draw decides
      // this, so the browser and the API cannot disagree.
      const rows = (lessons ?? []) as Lesson[];
      const locks = await loadStudentLocks(supabaseServer, {
        studentId: userId,
        subjectId,
        lessons: rows.map((l) => ({ id: l.id, unit_id: l.unit_id ?? null, prerequisite_lesson_id: (l as { prerequisite_lesson_id?: string | null }).prerequisite_lesson_id ?? null })),
      });
      const marked = rows.map((l) => {
        const reason = lessonLockReason(locks, { id: l.id, unit_id: l.unit_id ?? null });
        if (!reason) return { ...l, locked: false };
        const { content_json: _cj, content_html: _ch, published_json: _pj, ...rest } = l as Lesson & Record<string, unknown>;
        return { ...rest, locked: true, locked_reason: reason };
      });
      return NextResponse.json({ lessons: marked });
    }
  } catch (error) {
    console.error('[Lessons API] GET unexpected error:', error);
    return NextResponse.json(
      { error: API_ERRORS.INTERNAL_ERROR, code: 'INTERNAL_ERROR' },
      { status: 500 },
    );
  }
}

/**
 * POST /api/lessons
 *
 * Create a new lesson.
 * Only teachers/admins can create lessons.
 * Lesson is created with status='draft' and order_index = max+1.
 *
 * Body: { subject_id: string, title: string }
 */
export async function POST(request: NextRequest) {
  try {
    const authResult = await authenticateRequest(request);
    if (!authResult.success) return authErrorResponse(authResult);

    const userId = authResult.user.id;
    const body = await request.json();
    const { subject_id, title, unit_id, pass_threshold } = body;

    if (!subject_id) {
      return NextResponse.json(
        { error: API_ERRORS.SUBJECT_ID_REQUIRED, code: 'SUBJECT_ID_REQUIRED' },
        { status: 400 },
      );
    }

    if (!title || typeof title !== 'string' || title.trim().length === 0) {
      return NextResponse.json(
        { error: API_ERRORS.TITLE_REQUIRED, code: 'TITLE_REQUIRED' },
        { status: 400 },
      );
    }

    // v63: validate pass_threshold if provided
    if (
      pass_threshold !== undefined &&
      pass_threshold !== null &&
      (typeof pass_threshold !== 'number' || pass_threshold < 0 || pass_threshold > 100)
    ) {
      return NextResponse.json(
        { error: API_ERRORS.PASS_THRESHOLD_INVALID, code: 'PASS_THRESHOLD_INVALID' },
        { status: 400 },
      );
    }

    // v63: validate unit_id exists in this subject if provided
    if (unit_id) {
      const { data: unit } = await supabaseServer
        .from('lesson_units')
        .select('id, subject_id')
        .eq('id', unit_id)
        .eq('subject_id', subject_id)
        .maybeSingle();
      if (!unit) {
        return NextResponse.json(
          { error: API_ERRORS.UNIT_SUBJECT_MISMATCH, code: 'UNIT_SUBJECT_MISMATCH' },
          { status: 400 },
        );
      }
    }

    // Verify user is teacher/admin
    const role = await getUserRole(userId);
    if (role !== 'teacher' && role !== 'admin' && role !== 'superadmin') {
      return NextResponse.json(
        { error: API_ERRORS.LESSON_CREATE_ROLE_FORBIDDEN, code: 'LESSON_CREATE_ROLE_FORBIDDEN' },
        { status: 403 },
      );
    }

    // Verify the subject exists and belongs to this teacher (or user is admin)
    const { data: subject, error: subjectError } = await supabaseServer
      .from('subjects')
      .select('id, teacher_id')
      .eq('id', subject_id)
      .single();

    if (subjectError || !subject) {
      return NextResponse.json(
        { error: API_ERRORS.SUBJECT_NOT_FOUND, code: 'SUBJECT_NOT_FOUND' },
        { status: 404 },
      );
    }

    const isAdmin = role === 'admin' || role === 'superadmin';

    // Check if teacher owns this subject or is co-teacher
    if (subject.teacher_id !== userId && !isAdmin) {
      // Check co-teacher access
      const { data: coTeacherEntry } = await supabaseServer
        .from('subject_teachers')
        .select('id')
        .eq('subject_id', subject_id)
        .eq('teacher_id', userId)
        .maybeSingle();

      if (!coTeacherEntry) {
        return NextResponse.json(
          { error: API_ERRORS.LESSON_CREATE_FORBIDDEN, code: 'LESSON_CREATE_FORBIDDEN' },
          { status: 403 },
        );
      }
    }

    // Get the current max order_index for this subject
    const { data: maxOrderResult } = await supabaseServer
      .from('lessons')
      .select('order_index')
      .eq('subject_id', subject_id)
      .order('order_index', { ascending: false })
      .limit(1)
      .maybeSingle();

    const nextOrderIndex = (maxOrderResult?.order_index ?? -1) + 1;

    // v63: compute order_within_unit when assigned to a unit
    let orderWithinUnit = 0;
    if (unit_id) {
      const { data: maxUnitOrderResult } = await supabaseServer
        .from('lessons')
        .select('order_within_unit')
        .eq('subject_id', subject_id)
        .eq('unit_id', unit_id)
        .order('order_within_unit', { ascending: false })
        .limit(1)
        .maybeSingle();
      orderWithinUnit = (maxUnitOrderResult?.order_within_unit ?? -1) + 1;
    }

    // Create the lesson (v63: include unit_id, order_within_unit, pass_threshold)
    // v101: auto-publish new lessons so students can see them immediately.
    // Teachers can unpublish via the kebab menu → 'إلغاء النشر' if they want a draft.
    const insertPayload: Record<string, unknown> = {
      subject_id,
      title: title.trim(),
      status: 'published',
      published_at: new Date().toISOString(),
      order_index: nextOrderIndex,
      created_by: userId,
    };
    if (unit_id) {
      insertPayload.unit_id = unit_id;
      insertPayload.order_within_unit = orderWithinUnit;
    }
    if (pass_threshold !== undefined) {
      insertPayload.pass_threshold = pass_threshold;
    }

    const { data: lesson, error: insertError } = await supabaseServer
      .from('lessons')
      .insert(insertPayload)
      .select()
      .single();

    if (insertError) {
      console.error('[Lessons API] Insert error:', insertError.message);
      return NextResponse.json(
        { error: API_ERRORS.LESSON_CREATE_FAILED, code: 'LESSON_CREATE_FAILED' },
        { status: 500 },
      );
    }

    return NextResponse.json({ lesson: lesson as Lesson }, { status: 201 });
  } catch (error) {
    console.error('[Lessons API] POST unexpected error:', error);
    return NextResponse.json(
      { error: API_ERRORS.INTERNAL_ERROR, code: 'INTERNAL_ERROR' },
      { status: 500 },
    );
  }
}

import { apiNotFound } from '@/lib/api-not-found';
import { API_ERRORS } from '@/lib/api-errors';
export { apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as OPTIONS };

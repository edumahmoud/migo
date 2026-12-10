import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { requireEligibleStudent, authErrorResponse } from '@/lib/auth-helpers';
import { getShowAllPublishedTeachers } from '@/lib/platform/teacher-visibility';

/**
 * GET /api/student/activation/me
 *
 * Returns the calling PENDING student's:
 *   - student_code (existing Student Code from v64)
 *   - account_status
 *   - linked teachers (from teacher_student_links where status='approved')
 *   - available courses (subscription_open=true, is_paused=false) with their real
 *     price (server-side source of truth). With the platform switch
 *     show_all_published_teachers ON, that is every published course, not only
 *     the courses of the teachers this student is linked to — the same rule the
 *     dashboard's teacher list follows. Listing writes nothing.
 *
 * Used by the activation page to render the whole flow.
 */
export async function GET(request: NextRequest) {
  const auth = await requireEligibleStudent(request);
  if (!auth.success) return authErrorResponse(auth);

  const studentId = auth.user.id;

  // 1. Student's own profile (student_code + account_status).
  const { data: profile, error: profileErr } = await supabaseServer
    .from('users')
    .select('id, email, name, student_code, account_status')
    .eq('id', studentId)
    .maybeSingle();

  if (profileErr || !profile) {
    return NextResponse.json(
      { success: false, error: 'تعذّر تحميل بيانات الطالب' },
      { status: 500 }
    );
  }

  // 2. Linked teachers (auto-approved links from the activation flow).
  const { data: links } = await supabaseServer
    .from('teacher_student_links')
    .select('teacher_id, status, created_at, teacher:users!teacher_id(id, name, teacher_code)')
    .eq('student_id', studentId)
    .in('status', ['approved', 'prospect']);

  const teacherIds = ((links ?? []) as Array<{ teacher_id: string }>).map((l) => l.teacher_id);

  // 3. Available courses for those teachers.
  let courses: Array<{
    id: string;
    name: string;
    description: string | null;
    level: string | null;
    sub_level: string | null;
    price: number;
    currency: string;
    join_code: string | null;
    teacher_id: string;
    teacher_name: string | null;
  }> = [];
  // The admin switch decides whether a student browses every published course or
  // only the courses of teachers they are linked to. It never writes a link.
  const showAllPublished = await getShowAllPublishedTeachers();
  if (teacherIds.length > 0 || showAllPublished) {
    const subjectSelect = 'id, name, description, level, sub_level, price, currency, join_code, teacher_id, is_paused, subscription_open';
    let subjectQuery = supabaseServer
      .from('subjects')
      .select(subjectSelect)
      .eq('is_paused', false)
      .eq('subscription_open', true);
    if (!showAllPublished) subjectQuery = subjectQuery.in('teacher_id', teacherIds);
    const { data: subjectRows, error: subjectErr } = await subjectQuery;

    if (subjectErr) {
      console.error('[activation/me] subjects query error:', subjectErr);
    }

    const teacherNameById = new Map<string, string | null>();
    for (const l of (links ?? []) as unknown as Array<{
      teacher: { id: string; name: string | null } | null;
      teacher_id: string;
    }>) {
      if (l.teacher) {
        teacherNameById.set(l.teacher_id, l.teacher.name);
      }
    }
    // Courses found through the switch belong to teachers with no link row, so
    // their names are looked up directly.
    const courseTeacherIds = [...new Set(((subjectRows ?? []) as Array<{ teacher_id: string | null }>)
      .map((s) => s.teacher_id)
      .filter((id): id is string => Boolean(id)))];
    const missingNameIds = courseTeacherIds.filter((id) => !teacherNameById.has(id));
    if (missingNameIds.length > 0) {
      const { data: teacherRows } = await supabaseServer
        .from('users')
        .select('id, name')
        .in('id', missingNameIds);
      for (const t of (teacherRows ?? []) as Array<{ id: string; name: string | null }>) {
        teacherNameById.set(t.id, t.name);
      }
    }

    courses = ((subjectRows ?? []) as Array<{
      id: string;
      name: string;
      description: string | null;
      level: string | null;
      sub_level: string | null;
      price: number;
      currency: string;
      join_code: string | null;
      teacher_id: string;
      is_paused: boolean;
      subscription_open: boolean;
    }>).map((s) => ({
      id: s.id,
      name: s.name,
      description: s.description,
      level: s.level,
      sub_level: s.sub_level,
      price: Number(s.price),
      currency: s.currency,
      join_code: s.join_code,
      teacher_id: s.teacher_id,
      teacher_name: teacherNameById.get(s.teacher_id) ?? null,
    }));
  }

  // 4. Active orders + payment status.
  //    Include checkout_session_id so the activation page can distinguish
  //    between orders that are part of a multi-subject checkout session
  //    (should be paid via the grouped button, NOT individual buttons)
  //    and standalone pending orders (individual "استكمال الدفع" button).
  // v128: fetch orders WITHOUT subject JOIN (RLS on subjects may block
  // the JOIN for students with pending orders but no enrollment yet).
  // Fetch subject data SEPARATELY in a follow-up query (same pattern
  // as student-subscription-history-section.tsx which works correctly).
  const { data: pendingOrdersData } = await supabaseServer
    .from('orders')
    .select('id, subject_id, amount, currency, provider, status, created_at, paid_at, checkout_session_id, provider_order_ref, plan_id, plan_duration_days')
    .eq('student_id', studentId)
    .eq('status', 'pending')
    .order('created_at', { ascending: false })
    .limit(50);

  const { data: recentPaidOrders } = await supabaseServer
    .from('orders')
    .select('id, subject_id, amount, currency, provider, status, created_at, paid_at, checkout_session_id, provider_order_ref, plan_id, plan_duration_days')
    .eq('student_id', studentId)
    .in('status', ['paid', 'failed', 'cancelled'])
    .order('created_at', { ascending: false })
    .limit(20);

  // Combine: pending first, then recent paid
  const rawOrders = [...(pendingOrdersData ?? []), ...(recentPaidOrders ?? [])];

  // v128: fetch subject names SEPARATELY (bypasses RLS via service role)
  const orderSubjectIds = Array.from(new Set(
    rawOrders.map((o: any) => o.subject_id).filter(Boolean)
  ));
  let subjectNameMap: Record<string, { name: string; price: number }> = {};
  if (orderSubjectIds.length > 0) {
    const { data: subjectRows } = await supabaseServer
      .from('subjects')
      .select('id, name, price')
      .in('id', orderSubjectIds);
    for (const s of (subjectRows ?? []) as Array<{ id: string; name: string; price: number }>) {
      subjectNameMap[s.id] = { name: s.name, price: Number(s.price) };
    }
  }

  // Merge: attach subject_name + subject_price to each order
  const orders = rawOrders.map((o: any) => ({
    ...o,
    subject_name: subjectNameMap[o.subject_id]?.name ?? null,
    subject_price: subjectNameMap[o.subject_id]?.price ?? null,
  }));

  // 5. Existing subscriptions (for showing period/expiry on the activation page).
  const { data: subscriptions } = await supabaseServer
    .from('subject_students')
    .select('subject_id, status, enrollment_method, current_period_start, current_period_end, next_billing_at, monthly_price, enrolled_at')
    .eq('student_id', studentId)
    .eq('enrollment_method', 'self_paid')
    .order('current_period_end', { ascending: false, nullsFirst: false });

  // Every course this student already owns, whatever put them there: a paid
  // subscription, an activation, or a grant. The subscribe button keys off this,
  // so a granted course never offers itself for sale again.
  const { data: ownedRows } = await supabaseServer
    .from('subject_students')
    .select('subject_id, status, current_period_end, grant_expires_at')
    .eq('student_id', studentId);
  const now = Date.now();
  const ownedSubjectIds = ((ownedRows ?? []) as Array<{ subject_id: string; status?: string | null; current_period_end?: string | null; grant_expires_at?: string | null }>)
    .filter((row) => {
      if (!row.subject_id) return false;
      if (row.status && ['withdrawn', 'removed', 'cancelled', 'inactive'].includes(row.status)) return false;
      const end = row.grant_expires_at ?? row.current_period_end;
      return !end || new Date(end).getTime() > now;
    })
    .map((row) => row.subject_id);

  return NextResponse.json({
    success: true,
    student: profile,
    linked_teachers: (links ?? []) as Array<unknown>,
    available_courses: courses,
    owned_subject_ids: ownedSubjectIds,
    recent_orders: orders ?? [],
    subscriptions: subscriptions ?? [],
  });
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as POST, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as OPTIONS };

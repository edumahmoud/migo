import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { durationLabelFromDays, monthlyPrice, monthsFromDays } from '@/lib/subscriptions/duration';
import { requireEligibleStudent, authErrorResponse } from '@/lib/auth-helpers';
import { getShowAllPublishedTeachers } from '@/lib/platform/teacher-visibility';

/**
 * GET /api/student/teachers/visible
 *
 * The teachers a student may browse right now. Which ones depends on the
 * platform switch:
 *   OFF (default) → only the teachers the student is linked to (approved).
 *   ON            → every published teacher: at least one course that is not
 *                   paused and is open for subscription.
 *
 * This is a browse list only. Teacher-code and course-code search do not go
 * through it, and it never writes a link or a prospect.
 */
export async function GET(request: NextRequest) {
  const auth = await requireEligibleStudent(request);
  if (!auth.success) return authErrorResponse(auth);

  const showAll = await getShowAllPublishedTeachers();

  // The teacher list depends on the switch. A student's own seats never do: the
  // «مشترك فيها فقط» tab must list them whether the platform switch is on or off,
  // so the seats are read below in every branch instead of only in the ON path.
  let teacherIds: string[] = [];
  if (showAll) {
    const { data: published, error: subjectError } = await supabaseServer
      .from('subjects')
      .select('teacher_id')
      .eq('is_paused', false)
      .eq('subscription_open', true);
    if (subjectError) {
      console.error('[teachers/visible] subject lookup failed:', subjectError.message);
      return NextResponse.json({ success: false, error: 'تعذّر تحميل المدرسين' }, { status: 500 });
    }
    teacherIds = [...new Set(((published ?? []) as Array<{ teacher_id: string | null }>)
      .map((s) => s.teacher_id)
      .filter((id): id is string => Boolean(id)))];
  } else {
    const { data: links, error } = await supabaseServer
      .from('teacher_student_links')
      .select('teacher_id')
      .eq('student_id', auth.user.id)
      .eq('status', 'approved');
    if (error) {
      console.error('[teachers/visible] link lookup failed:', error.message);
      return NextResponse.json({ success: false, error: 'تعذّر تحميل المدرسين' }, { status: 500 });
    }
    teacherIds = ((links ?? []) as Array<{ teacher_id: string }>).map((l) => l.teacher_id);
  }

  const { data: teachers, error: teacherError } = teacherIds.length === 0
    ? { data: [] as Array<{ id: string; name: string | null; avatar_url: string | null; teacher_code: string | null }>, error: null }
    : await supabaseServer
      .from('users')
      .select('id, name, avatar_url, teacher_code, title_id')
      .in('id', teacherIds)
      .eq('role', 'teacher');
  if (teacherError) {
    console.error('[teachers/visible] teacher lookup failed:', teacherError.message);
    return NextResponse.json({ success: false, error: 'تعذّر تحميل المدرسين' }, { status: 500 });
  }

  // The «كل المعلمين» tab shows each teacher's own courses, so they ride along
  // with the teacher row instead of a second round-trip per teacher.
  const { data: courseRows } = teacherIds.length === 0 ? { data: [] } : await supabaseServer
    .from('subjects')
    .select('id, name, price, currency, join_code, teacher_id, description, thumbnail_url, color, term_label, category_id')
    .in('teacher_id', teacherIds)
    .eq('is_paused', false)
    .eq('subscription_open', true);

  // A seat the student already holds is not for sale again: those chips read
  // «مشترك», or «منتهي» with a renewal button once the access has run out.
  const { data: heldRows } = await supabaseServer
    .from('subject_students')
    .select('subject_id, grant_expires_at, current_period_end')
    .eq('student_id', auth.user.id)
    .eq('status', 'approved');
  // An order that still owes money is a state of the course, not a hidden row:
  // the card has to show «استكمال الدفع» instead of offering a second purchase.
  // A zero-amount order owes nothing and is ignored here.
  const { data: pendingRows } = await supabaseServer
    .from('orders')
    .select('subject_id, amount')
    .eq('student_id', auth.user.id)
    .eq('status', 'pending')
    .gt('amount', 0);
  const pendingIds = new Set(
    ((pendingRows ?? []) as Array<{ subject_id: string | null; amount: number | string | null }>)
      .filter((o) => o.subject_id && Number(o.amount ?? 0) > 0)
      .map((o) => o.subject_id as string),
  );

  const held = new Map<string, string | null>();
  const nowMs = Date.now();
  const expiredIds = new Set<string>();
  for (const row of ((heldRows ?? []) as Array<{ subject_id: string | null; grant_expires_at: string | null; current_period_end: string | null }>)) {
    if (!row.subject_id) continue;
    held.set(row.subject_id, row.grant_expires_at ?? row.current_period_end ?? null);
    const endsAt = row.grant_expires_at ?? row.current_period_end;
    if (endsAt && new Date(endsAt).getTime() < nowMs) expiredIds.add(row.subject_id);
  }

  type CourseRow = {
    id: string;
    name: string;
    price: number;
    currency: string;
    join_code: string | null;
    teacher_id: string | null;
    description: string | null;
    thumbnail_url: string | null;
    color: string | null;
    term_label: string | null;
    category_id: string | null;
  };
  const rows = (courseRows ?? []) as CourseRow[];

  // A course the student holds that its teacher paused or closed is still
  // theirs: «مشترك فيها فقط» must never hide a course they paid for.
  const publishedIds = new Set(rows.map((row) => row.id));
  const heldOnlyIds = [...held.keys()].filter((id) => !publishedIds.has(id));
  let heldOnlyRows: CourseRow[] = [];
  if (heldOnlyIds.length > 0) {
    const { data: mineRows } = await supabaseServer
      .from('subjects')
      .select('id, name, price, currency, join_code, teacher_id, description, thumbnail_url, color, term_label, category_id')
      .in('id', heldOnlyIds);
    heldOnlyRows = (mineRows ?? []) as CourseRow[];
  }
  const allRows = [...rows, ...heldOnlyRows];

  // What a browsing student wants on the card before deciding: how much
  // material is inside and how many students already sit in it. Two grouped
  // reads beat one round-trip per course.
  const courseIds = [...new Set(allRows.map((row) => row.id))];
  const lessonCounts = new Map<string, number>();
  const studentCounts = new Map<string, number>();
  if (courseIds.length > 0) {
    const [lessonRows, enrollRows] = await Promise.all([
      supabaseServer.from('lectures').select('subject_id, title').in('subject_id', courseIds),
      supabaseServer.from('subject_students').select('subject_id').in('subject_id', courseIds).eq('status', 'approved'),
    ]);
    for (const row of ((lessonRows.data ?? []) as Array<{ subject_id: string | null; title: string | null }>)) {
      // Titles starting with __ are internal markers, not lessons a student sees.
      if (!row.subject_id || (row.title ?? '').startsWith('__')) continue;
      lessonCounts.set(row.subject_id, (lessonCounts.get(row.subject_id) ?? 0) + 1);
    }
    for (const row of ((enrollRows.data ?? []) as Array<{ subject_id: string | null }>)) {
      if (!row.subject_id) continue;
      studentCounts.set(row.subject_id, (studentCounts.get(row.subject_id) ?? 0) + 1);
    }
  }

  // The plans a course really sells. The details card shows these instead of
  // inventing a price ladder; a course with none keeps its single price.
  const plansBySubject = new Map<string, Array<{ id: string; label: string | null; periodType: string | null; durationDays: number | null; price: number; currency: string; months: number | null; durationLabel: string; monthlyPrice: number | null }>>();
  if (courseIds.length > 0) {
    const { data: planRows } = await supabaseServer
      .from('subject_subscription_plans')
      .select('id, subject_id, period_type, period_label, duration_days, price, currency, sort_order')
      .in('subject_id', courseIds)
      .eq('is_active', true)
      .order('sort_order', { ascending: true });
    for (const plan of ((planRows ?? []) as Array<{ id: string; subject_id: string | null; period_type: string | null; period_label: string | null; duration_days: number | null; price: number; currency: string }>)) {
      if (!plan.subject_id) continue;
      const list = plansBySubject.get(plan.subject_id) ?? [];
      list.push({
        id: plan.id,
        label: plan.period_label,
        periodType: plan.period_type,
        durationDays: plan.duration_days,
        price: Number(plan.price),
        // Days are the source of truth for length; months are derived (30 = 1 month).
        months: monthsFromDays(plan.duration_days),
        durationLabel: durationLabelFromDays(plan.duration_days),
        monthlyPrice: monthlyPrice(Number(plan.price), plan.duration_days),
        currency: plan.currency,
      });
      plansBySubject.set(plan.subject_id, list);
    }
  }

  // Category chips list the categories teachers actually used on these
  // courses, never a fixed list: the rows come from subjects.category_id.
  const categoryIds = [...new Set(allRows.map((row) => row.category_id).filter((id): id is string => Boolean(id)))];
  const categoryById = new Map<string, { nameAr: string | null; nameEn: string | null; color: string | null }>();
  if (categoryIds.length > 0) {
    const { data: categoryRows } = await supabaseServer
      .from('categories')
      .select('id, name_ar, name_en, color')
      .in('id', categoryIds);
    for (const category of ((categoryRows ?? []) as Array<{ id: string; name_ar: string | null; name_en: string | null; color: string | null }>)) {
      categoryById.set(category.id, { nameAr: category.name_ar, nameEn: category.name_en, color: category.color });
    }
  }

  const toCard = (row: CourseRow) => {
    const category = row.category_id ? categoryById.get(row.category_id) : undefined;
    // A course that sells by plan carries its real price on the plan, not on the
    // subject row (which often stays 0). Reading the subject price alone made a
    // 500-EGP course look free and its chip read as the confirm-join fallback.
    const plans = plansBySubject.get(row.id) ?? [];
    const planPrice = plans.length ? Math.min(...plans.map((p) => p.price)) : 0;
    const subjectPrice = Number(row.price);
    const price = subjectPrice > 0 ? subjectPrice : planPrice;
    return {
      id: row.id,
      name: row.name,
      price,
      currency: row.currency,
      code: row.join_code,
      owned: held.has(row.id),
      pending: pendingIds.has(row.id),
      expired: expiredIds.has(row.id),
      description: row.description,
      thumbnailUrl: row.thumbnail_url,
      color: row.color,
      termLabel: row.term_label,
      categoryId: row.category_id,
      categoryNameAr: category?.nameAr ?? null,
      categoryNameEn: category?.nameEn ?? null,
      categoryColor: category?.color ?? null,
      lessonsCount: lessonCounts.get(row.id) ?? 0,
      studentsCount: studentCounts.get(row.id) ?? 0,
      plans: plansBySubject.get(row.id) ?? [],
    };
  };

  const coursesByTeacher = new Map<string, Array<ReturnType<typeof toCard>>>();
  for (const row of rows) {
    if (!row.teacher_id) continue;
    const list = coursesByTeacher.get(row.teacher_id) ?? [];
    list.push(toCard(row));
    coursesByTeacher.set(row.teacher_id, list);
  }

  // «مشترك فيها فقط»: every seat the student holds, each with its teacher's
  // name so the card reads the same in both views.
  const myCourseRows = allRows.filter((row) => held.has(row.id));
  const myTeacherIds = [...new Set(myCourseRows.map((row) => row.teacher_id).filter((id): id is string => Boolean(id)))];
  const teacherNameById = new Map<string, string>();
  const teacherTitleById = new Map<string, string | null>();
  if (myTeacherIds.length > 0) {
    const { data: myTeachers } = await supabaseServer
      .from('users')
      .select('id, name, title_id')
      .in('id', myTeacherIds);
    for (const teacher of ((myTeachers ?? []) as Array<{ id: string; name: string | null; title_id?: string | null }>)) {
      teacherNameById.set(teacher.id, teacher.name ?? '');
      teacherTitleById.set(teacher.id, teacher.title_id ?? null);
    }
  }
  const myCourses = myCourseRows.map((row) => ({
    ...toCard(row),
    teacherId: row.teacher_id,
    teacherName: row.teacher_id ? (teacherNameById.get(row.teacher_id) ?? '') : '',
    teacherTitleId: row.teacher_id ? (teacherTitleById.get(row.teacher_id) ?? null) : null,
  }));

  return NextResponse.json({
    success: true,
    show_all_published_teachers: showAll,
    teachers: showAll ? ((teachers ?? []) as Array<{ id: string }>).map((teacher) => ({
      ...teacher,
      courses: coursesByTeacher.get(teacher.id) ?? [],
    })) : [],
    my_courses: myCourses,
  });
}

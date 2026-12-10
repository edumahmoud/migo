import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { requireTeacher, authErrorResponse } from '@/lib/auth-helpers';
import { isTeacherVisibleOrder } from '@/lib/teacher/order-visibility';

/**
 * GET /api/teacher/orders
 *
 * Returns all pending orders for the calling teacher's subjects.
 * Used by the teacher's "Pending Orders" sidebar section.
 *
 * Returns orders where:
 *   - status = 'pending'
 *   - subject.teacher_id = caller's user ID
 *
 * The response includes:
 *   - order id, amount, currency, created_at
 *   - subject name + id
 *   - student name, email, student_code
 *
 * Authorization:
 *   - Caller must be a teacher/admin/superadmin
 *   - RLS doesn't allow teachers to read orders directly, so this
 *     uses supabaseServer (service role) + filters by subject.teacher_id
 */

interface OrderRow {
  id: string;
  student_id: string;
  subject_id: string;
  amount: number;
  base_amount?: number | null;
  fees_total?: number | null;
  grand_total?: number | null;
  currency: string;
  status: string;
  provider?: string | null;
  payment_attempt_at?: string | null;
  provider_order_ref: string | null;
  checkout_session_id: string | null;
  created_at: string;
  plan_id?: string | null;
  plan_duration_days?: number | null;
  subjects: { id: string; name: string; teacher_id: string } | null;
  users: { id: string; name: string | null; email: string; student_code: string | null } | null;
}

export async function GET(request: NextRequest) {
  const auth = await requireTeacher(request);
  if (!auth.success) return authErrorResponse(auth);

  const teacherId = auth.user.id;

  // Fetch all pending orders for this teacher's subjects
  // Use a join via supabase's nested select syntax
  const { data: orders, error: ordersErr } = await supabaseServer
    .from('orders')
    .select(`
      id, student_id, subject_id, amount, currency, status,
      provider, payment_attempt_at,
      base_amount, fees_total, grand_total,
      provider_order_ref, checkout_session_id, created_at,
      plan_id, plan_duration_days,
      subjects:subject_id ( id, name, teacher_id ),
      users:student_id ( id, name, email, student_code )
    `)
    .eq('status', 'pending')
    .order('created_at', { ascending: false })
    .limit(200);

  if (ordersErr) {
    return NextResponse.json(
      { success: false, error: 'تعذّر جلب الطلبات' },
      { status: 500 },
    );
  }

  // Filter to only orders whose subject belongs to this teacher
  // (the supabase query can't filter on nested fields, so we do it here)
  const allOrders = (orders ?? []) as unknown as OrderRow[];
  const teacherOrders = allOrders.filter(
    (o) => o.subjects?.teacher_id === teacherId,
  );

  // Latest manual-activation request per order, so the row can show
  // «قيد المراجعة» or the rejection reason instead of offering the button again.
  const requestByOrder = new Map<string, { id: string; status: string; review_note: string | null; created_at: string }>();
  if (teacherOrders.length > 0) {
    const { data: reqRows } = await supabaseServer
      .from('manual_activation_requests')
      .select('id, order_id, status, review_note, created_at')
      .in('order_id', teacherOrders.map((o) => o.id))
      .order('created_at', { ascending: false });
    for (const r of (reqRows ?? []) as Array<{ id: string; order_id: string; status: string; review_note: string | null; created_at: string }>) {
      if (!requestByOrder.has(r.order_id)) {
        requestByOrder.set(r.order_id, { id: r.id, status: r.status, review_note: r.review_note, created_at: r.created_at });
      }
    }
  }

  // A pending order is a request the teacher has to act on only once the
  // student actually started paying. An order created by a tap on «اشتراك»
  // that never reached the gateway stays out of this list; a free order is a
  // real request from the start, and so is one the student asked to activate
  // manually.
  const visibleOrders = teacherOrders.filter((o) =>
    isTeacherVisibleOrder(o, requestByOrder.has(o.id)),
  );

  // Seats this teacher handed over themselves (`teacher_add`). They carry no
  // order, so without this the teacher's own list stayed empty after a grant
  // while the request sat in the administrator's queue. Status is the seat's
  // own status: pending until an administrator approves or rejects it.
  const { data: grantRows } = await supabaseServer
    .from('subject_students')
    .select('id, subject_id, student_id, status, enrollment_method, enrolled_at, grant_expires_at, subjects:subject_id ( id, name, teacher_id ), users:student_id ( id, name, student_code )')
    .eq('enrollment_method', 'teacher_add')
    .order('enrolled_at', { ascending: false })
    .limit(100);
  const grants = ((grantRows ?? []) as unknown as Array<{
    id: string; subject_id: string; student_id: string; status: string;
    enrolled_at: string | null; grant_expires_at: string | null;
    subjects: { id: string; name: string; teacher_id: string } | null;
    users: { id: string; name: string | null; student_code: string | null } | null;
  }>)
    .filter((g) => g.subjects?.teacher_id === teacherId)
    .map((g) => ({
      id: g.id,
      subject_id: g.subject_id,
      student_id: g.student_id,
      status: g.status,
      created_at: g.enrolled_at,
      grant_expires_at: g.grant_expires_at,
      subject: g.subjects ? { id: g.subjects.id, name: g.subjects.name } : null,
      student: g.users ? { id: g.users.id, name: g.users.name, student_code: g.users.student_code } : null,
    }));

  return NextResponse.json({
    success: true,
    grants,
    orders: visibleOrders.map((o) => ({
      id: o.id,
      student_id: o.student_id,
      subject_id: o.subject_id,
      amount: Number(o.amount),
      // v126: expose v88 + plan fields
      base_amount: o.base_amount !== null && o.base_amount !== undefined ? Number(o.base_amount) : null,
      fees_total: o.fees_total !== null && o.fees_total !== undefined ? Number(o.fees_total) : null,
      grand_total: o.grand_total !== null && o.grand_total !== undefined ? Number(o.grand_total) : null,
      plan_duration_days: o.plan_duration_days ?? null,
      currency: o.currency,
      status: o.status,
      provider_order_ref: o.provider_order_ref,
      checkout_session_id: o.checkout_session_id,
      created_at: o.created_at,
      activation_request: requestByOrder.get(o.id) ?? null,
      subject: o.subjects
        ? { id: o.subjects.id, name: o.subjects.name }
        : null,
      student: o.users
        ? {
            id: o.users.id,
            name: o.users.name,
            email: o.users.email,
            student_code: o.users.student_code,
          }
        : null,
    })),
    count: visibleOrders.length,
    grants_count: grants.length,
  });
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as POST, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as OPTIONS };

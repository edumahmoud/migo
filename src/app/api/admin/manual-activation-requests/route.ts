import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';

/**
 * GET /api/admin/manual-activation-requests
 *
 * Pending requests first (oldest first — they are a queue), then the last
 * decided ones so the admin can see what happened.
 */
export async function GET(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (!auth.success) return authErrorResponse(auth);

  const { data, error } = await supabaseServer
    .from('manual_activation_requests')
    .select('id, order_id, student_id, subject_id, teacher_id, reason, status, review_note, reviewed_at, created_at')
    .order('created_at', { ascending: true })
    .limit(200);

  if (error) return NextResponse.json({ success: false, error: 'تعذّر تحميل الطلبات' }, { status: 500 });
  const rows = (data ?? []) as Array<{
    id: string; order_id: string; student_id: string; subject_id: string;
    teacher_id: string; reason: string; status: string;
    review_note: string | null; reviewed_at: string | null; created_at: string;
  }>;

  if (rows.length === 0) return NextResponse.json({ success: true, requests: [] });

  const orderIds = Array.from(new Set(rows.map(r => r.order_id)));
  const subjectIds = Array.from(new Set(rows.map(r => r.subject_id)));
  const userIds = Array.from(new Set(rows.flatMap(r => [r.student_id, r.teacher_id])));

  const [ordersRes, subjectsRes, usersRes] = await Promise.all([
    supabaseServer.from('orders').select('id, amount, currency, status, created_at').in('id', orderIds),
    supabaseServer.from('subjects').select('id, name, join_code').in('id', subjectIds),
    supabaseServer.from('users').select('id, name, email').in('id', userIds),
  ]);

  const orderMap = new Map<string, { amount: number; currency: string; status: string; created_at: string }>();
  for (const o of (ordersRes.data ?? []) as Array<{ id: string; amount: number; currency: string; status: string; created_at: string }>) {
    orderMap.set(o.id, o);
  }
  const subjectMap = new Map<string, { name: string; join_code: string | null }>();
  for (const s of (subjectsRes.data ?? []) as Array<{ id: string; name: string; join_code: string | null }>) {
    subjectMap.set(s.id, s);
  }
  const userMap = new Map<string, { name: string | null; email: string | null }>();
  for (const u of (usersRes.data ?? []) as Array<{ id: string; name: string | null; email: string | null }>) {
    userMap.set(u.id, u);
  }

  const requests = rows.map((r) => {
    const order = orderMap.get(r.order_id);
    const subject = subjectMap.get(r.subject_id);
    const student = userMap.get(r.student_id);
    const teacher = userMap.get(r.teacher_id);
    return {
      ...r,
      order_amount: order ? Number(order.amount) : null,
      order_currency: order?.currency ?? 'EGP',
      order_status: order?.status ?? null,
      subject_name: subject?.name ?? null,
      subject_code: subject?.join_code ?? null,
      student_name: student?.name ?? null,
      student_email: student?.email ?? null,
      teacher_name: teacher?.name ?? null,
      teacher_email: teacher?.email ?? null,
    };
  });

  return NextResponse.json({ success: true, requests });
}

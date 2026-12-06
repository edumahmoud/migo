import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';

/** GET /api/admin/refund-requests — open student refund requests for review. */
export async function GET(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (!auth.success) return authErrorResponse(auth);

  const { data, error } = await supabaseServer
    .from('refund_requests')
    .select('id, order_id, student_id, subject_id, teacher_id, reason, status, created_at, reviewed_at, review_note')
    .eq('status', 'pending')
    .order('created_at', { ascending: true })
    .limit(100);

  if (error) return NextResponse.json({ success: false, error: 'تعذر تحميل الطلبات' }, { status: 500 });
  const rows = (data ?? []) as Array<{ student_id: string; subject_id: string | null; order_id: string }>;

  const studentIds = [...new Set(rows.map((r) => r.student_id))];
  const subjectIds = [...new Set(rows.map((r) => r.subject_id).filter(Boolean))] as string[];
  const orderIds = [...new Set(rows.map((r) => r.order_id))];

  const [students, subjects, orders] = await Promise.all([
    studentIds.length ? supabaseServer.from('users').select('id, name').in('id', studentIds) : Promise.resolve({ data: [] }),
    subjectIds.length ? supabaseServer.from('subjects').select('id, name').in('id', subjectIds) : Promise.resolve({ data: [] }),
    orderIds.length ? supabaseServer.from('orders').select('id, amount, currency').in('id', orderIds) : Promise.resolve({ data: [] }),
  ]);

  const studentName = new Map(((students.data ?? []) as Array<{ id: string; name: string }>).map((s) => [s.id, s.name]));
  const subjectName = new Map(((subjects.data ?? []) as Array<{ id: string; name: string }>).map((s) => [s.id, s.name]));
  const orderAmount = new Map(((orders.data ?? []) as Array<{ id: string; amount: number; currency: string }>).map((o) => [o.id, o]));

  return NextResponse.json({
    success: true,
    requests: rows.map((r) => ({
      ...r,
      student_name: studentName.get(r.student_id) ?? null,
      subject_name: r.subject_id ? subjectName.get(r.subject_id) ?? null : null,
      amount: orderAmount.get(r.order_id)?.amount ?? null,
      currency: orderAmount.get(r.order_id)?.currency ?? null,
    })),
  });
}

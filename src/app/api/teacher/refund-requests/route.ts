import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { requireTeacher, authErrorResponse } from '@/lib/auth-helpers';

/**
 * GET /api/teacher/refund-requests — open refund requests for THIS teacher's
 * own courses only (refund_requests.teacher_id is set from the ledger row).
 */
export async function GET(request: NextRequest) {
  const auth = await requireTeacher(request);
  if (!auth.success) return authErrorResponse(auth);

  const { data, error } = await supabaseServer
    .from('refund_requests')
    .select('id, order_id, student_id, subject_id, reason, status, created_at')
    .eq('status', 'pending')
    .eq('teacher_id', auth.user.id)
    .order('created_at', { ascending: true })
    .limit(100);

  if (error) return NextResponse.json({ success: false, error: 'تعذر تحميل الطلبات' }, { status: 500 });
  const rows = (data ?? []) as Array<{ student_id: string; subject_id: string | null; order_id: string }>;
  if (rows.length === 0) return NextResponse.json({ success: true, requests: [] });

  const studentIds = [...new Set(rows.map((r) => r.student_id))];
  const subjectIds = [...new Set(rows.map((r) => r.subject_id).filter(Boolean))] as string[];
  const orderIds = [...new Set(rows.map((r) => r.order_id))];
  const [students, subjects, orders] = await Promise.all([
    supabaseServer.from('users').select('id, name').in('id', studentIds),
    subjectIds.length ? supabaseServer.from('subjects').select('id, name').in('id', subjectIds) : Promise.resolve({ data: [] }),
    supabaseServer.from('orders').select('id, amount, currency').in('id', orderIds),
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

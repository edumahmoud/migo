import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { requireTeacher, authErrorResponse } from '@/lib/auth-helpers';
import { enrichRefundRequests, type RefundRequestBase } from '@/lib/finance/refund-request-details';

/**
 * GET /api/teacher/refund-requests — open refund requests for THIS teacher's
 * own courses only (refund_requests.teacher_id is set from the ledger row).
 *
 * Each row comes back with the purchase it belongs to: the gateway transaction
 * number the student sees on their receipt, the course and student codes, the
 * amount, the payment method, the payment and activation dates and the plan
 * length. No card data is read.
 *
 * Open means pending, or approved with the refund still to be run: an approved
 * request whose gateway call was refused stays in the teacher's list so the
 * refusal and the retry are in one place.
 */
export async function GET(request: NextRequest) {
  const auth = await requireTeacher(request);
  if (!auth.success) return authErrorResponse(auth);

  const { data, error } = await supabaseServer
    .from('refund_requests')
    .select('id, order_id, student_id, subject_id, teacher_id, ledger_id, reason, status, created_at, reviewed_at, review_note, execution_status, execution_error, last_execution_at')
    .in('status', ['pending', 'approved'])
    .eq('teacher_id', auth.user.id)
    .order('created_at', { ascending: true })
    .limit(100);

  if (error) return NextResponse.json({ success: false, error: 'تعذر تحميل الطلبات' }, { status: 500 });
  const rows = (data ?? []) as unknown as RefundRequestBase[];
  if (rows.length === 0) return NextResponse.json({ success: true, requests: [] });

  return NextResponse.json({ success: true, requests: await enrichRefundRequests(rows) });
}

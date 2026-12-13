import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';
import { enrichRefundRequests, type RefundRequestBase } from '@/lib/finance/refund-request-details';

/**
 * GET /api/admin/refund-requests — open student refund requests for review.
 * Same detail payload as the teacher route, across every course.
 */
export async function GET(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (!auth.success) return authErrorResponse(auth);

  const { data, error } = await supabaseServer
    .from('refund_requests')
    .select('id, order_id, student_id, subject_id, teacher_id, ledger_id, reason, status, created_at, reviewed_at, review_note, execution_status, execution_error, last_execution_at')
    .eq('status', 'pending')
    .order('created_at', { ascending: true })
    .limit(100);

  if (error) return NextResponse.json({ success: false, error: 'تعذر تحميل الطلبات' }, { status: 500 });
  const rows = (data ?? []) as unknown as RefundRequestBase[];
  if (rows.length === 0) return NextResponse.json({ success: true, requests: [] });

  return NextResponse.json({ success: true, requests: await enrichRefundRequests(rows) });
}

import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { requireCapability, requireAdmin, authErrorResponse } from '@/lib/auth-helpers';
import { enrichRefundRequests, type RefundRequestBase } from '@/lib/finance/refund-request-details';

/**
 * GET /api/admin/refund-requests — open student refund requests for review.
 * Same detail payload as the teacher route, across every course.
 *
 * "Open" means the request still needs an admin hand: either nobody has decided
 * yet (pending), or it was approved and the refund has not gone through yet
 * (approved, with or without a failed attempt). An approved request whose
 * gateway call was refused must stay visible here — it is the one place where
 * the refusal reason and the retry live.
 */
export async function GET(request: NextRequest) {
  const auth = await requireCapability(request, 'refunds.read');
  if (!auth.success) return authErrorResponse(auth);

  const { data, error } = await supabaseServer
    .from('refund_requests')
    .select('id, order_id, student_id, subject_id, teacher_id, ledger_id, reason, status, created_at, reviewed_at, review_note, execution_status, execution_error, last_execution_at')
    .in('status', ['pending', 'approved'])
    .order('created_at', { ascending: true })
    .limit(100);

  if (error) return NextResponse.json({ success: false, error: 'تعذر تحميل الطلبات' }, { status: 500 });
  const rows = (data ?? []) as unknown as RefundRequestBase[];
  if (rows.length === 0) return NextResponse.json({ success: true, requests: [] });

  return NextResponse.json({ success: true, requests: await enrichRefundRequests(rows) });
}

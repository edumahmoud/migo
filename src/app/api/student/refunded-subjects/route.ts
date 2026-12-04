import { NextRequest, NextResponse } from 'next/server';
import { requireStudent, authErrorResponse } from '@/lib/auth-helpers';
import { supabaseServer } from '@/lib/supabase-server';

/** GET /api/student/refunded-subjects — ids of the student's courses that were refunded in full. */
export async function GET(request: NextRequest) {
  const auth = await requireStudent(request);
  if (!auth.success) return authErrorResponse(auth);
  const { data } = await supabaseServer
    .from('refunds').select('subject_id, ledger_id, status')
    .eq('student_id', auth.user.id).eq('status', 'completed');
  const ids = [...new Set(((data ?? []) as { subject_id: string }[]).map((r) => r.subject_id))];
  return NextResponse.json({ success: true, subject_ids: ids });
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as POST, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as HEAD, apiNotFound as OPTIONS };

import { NextRequest, NextResponse } from 'next/server';
import { requireTeacher, authErrorResponse } from '@/lib/auth-helpers';
import { listRefunds } from '@/lib/finance/refunds';

/** GET /api/teacher/refunds — the teacher's own refunds only. */
export async function GET(request: NextRequest) {
  const auth = await requireTeacher(request);
  if (!auth.success) return authErrorResponse(auth);
  const refunds = await listRefunds({ teacherId: auth.user.id, limit: 200 });
  const sum = (f: (r: (typeof refunds)[number]) => number) => Math.round(refunds.reduce((s, r) => s + f(r), 0) * 100) / 100;
  return NextResponse.json({
    success: true,
    data: refunds.map(({ gateway_fee: _gf, platform_part: _pp, error_message: _e, ...r }) => r),
    summary: {
      count: refunds.length,
      total: sum((r) => r.amount),
      teacher_part: sum((r) => r.teacher_part),
      teacher_recovered: sum((r) => r.teacher_recovered),
      teacher_pending_deduction: sum((r) => r.teacher_remaining),
    },
  });
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as POST, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as OPTIONS };

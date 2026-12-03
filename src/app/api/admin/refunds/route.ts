import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';
import { listRefunds } from '@/lib/finance/refunds';

/** GET /api/admin/refunds — every refund with who bears what. Admin only. */
export async function GET(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (!auth.success) return authErrorResponse(auth);
  const refunds = await listRefunds({ limit: 300 });
  const sum = (f: (r: (typeof refunds)[number]) => number) => Math.round(refunds.reduce((s, r) => s + f(r), 0) * 100) / 100;
  return NextResponse.json({
    success: true,
    data: refunds,
    summary: {
      count: refunds.length,
      total: sum((r) => r.amount),
      teacher_part: sum((r) => r.teacher_part),
      platform_part: sum((r) => r.platform_part),
      teacher_pending_deduction: sum((r) => r.teacher_remaining),
    },
  });
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as POST, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as OPTIONS };

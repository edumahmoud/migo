import { NextRequest, NextResponse } from 'next/server';
import { requireTeacher, authErrorResponse } from '@/lib/auth-helpers';
import { z } from 'zod';
import { listRefunds } from '@/lib/finance/refunds';
import { refundSelectedCourses } from '@/lib/finance/refund-batch';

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

const Body = z.object({
  ledger_ids: z.array(z.string().uuid()).min(1).max(25),
  manual: z.boolean().optional(),
  reason: z.string().trim().max(500).optional(),
}).strict();

/** POST /api/teacher/refunds — the teacher refunds ticked courses of one purchase (only their own courses), each in full. */
export async function POST(request: NextRequest) {
  const auth = await requireTeacher(request);
  if (!auth.success) return authErrorResponse(auth);
  let raw: unknown = {};
  try { raw = JSON.parse(await request.text() || '{}'); } catch {
    return NextResponse.json({ success: false, error: 'صيغة JSON غير صالحة' }, { status: 400 });
  }
  const p = Body.safeParse(raw);
  if (!p.success) return NextResponse.json({ success: false, error: 'البيانات غير صالحة' }, { status: 400 });
  const out = await refundSelectedCourses({
    actor: { id: auth.user.id, role: 'teacher' },
    ledgerIds: p.data.ledger_ids, manual: p.data.manual, reason: p.data.reason,
  });
  return NextResponse.json(out.body, { status: out.status });
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as OPTIONS };

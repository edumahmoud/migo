import { NextRequest, NextResponse } from 'next/server';
import {
  getRefundWindowHours,
  setRefundWindowHours,
  REFUND_WINDOW_MIN_HOURS,
  REFUND_WINDOW_MAX_HOURS,
} from '@/lib/finance/refund-window';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';

/**
 * Platform refund window (hours). Teacher shares of a sale stay pending —
 * not settleable — until this many hours have passed since activation, and
 * the student's refund window is the same number.
 *
 * GET  → { refund_window_hours, min, max } for any visitor: the student
 *        payment dialog prints the number.
 * PUT  → admin/superadmin only; body { hours }.
 */
export async function GET() {
  const hours = await getRefundWindowHours();
  return NextResponse.json({
    refund_window_hours: hours,
    min: REFUND_WINDOW_MIN_HOURS,
    max: REFUND_WINDOW_MAX_HOURS,
  });
}

export async function PUT(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (!auth.success) return authErrorResponse(auth);

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'طلب غير صالح' }, { status: 400 });
  }

  const hours = Number((body as { hours?: unknown } | null)?.hours);
  if (!Number.isInteger(hours) || hours < REFUND_WINDOW_MIN_HOURS || hours > REFUND_WINDOW_MAX_HOURS) {
    return NextResponse.json(
      { error: `المدة يجب أن تكون رقماً صحيحاً بين ${REFUND_WINDOW_MIN_HOURS} و${REFUND_WINDOW_MAX_HOURS} ساعة` },
      { status: 400 },
    );
  }

  const saved = await setRefundWindowHours(hours);
  if (!saved.ok) {
    return NextResponse.json({ error: 'تعذر حفظ الإعداد', details: saved.error }, { status: 500 });
  }
  return NextResponse.json({ success: true, refund_window_hours: hours });
}

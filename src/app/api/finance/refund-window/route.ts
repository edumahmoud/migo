import { NextRequest, NextResponse } from 'next/server';
import {
  getRefundWindowHours,
  setRefundWindowHours,
  getRefundRequestWindowHours,
  setRefundRequestWindowHours,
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
  const [holdHours, requestHours] = await Promise.all([
    getRefundWindowHours(),
    getRefundRequestWindowHours(),
  ]);
  return NextResponse.json({
    refund_window_hours: holdHours,
    refund_request_window_hours: requestHours,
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

  const payload = (body ?? {}) as { refund_window_hours?: unknown; refund_request_window_hours?: unknown; hours?: unknown };
  // `hours` is the legacy single-field name; the card sends both keys now.
  const holdRaw = payload.refund_window_hours ?? payload.hours;
  const requestRaw = payload.refund_request_window_hours;

  const parse = (v: unknown): number | null => {
    if (v === undefined || v === null) return null;
    const n = Number(v);
    return Number.isInteger(n) && n >= REFUND_WINDOW_MIN_HOURS && n <= REFUND_WINDOW_MAX_HOURS ? n : NaN;
  };
  const holdHours = parse(holdRaw);
  const requestHours = parse(requestRaw);

  if (Number.isNaN(holdHours) || Number.isNaN(requestHours)) {
    return NextResponse.json(
      { error: `المدة يجب أن تكون رقماً صحيحاً بين ${REFUND_WINDOW_MIN_HOURS} و${REFUND_WINDOW_MAX_HOURS} ساعة` },
      { status: 400 },
    );
  }
  if (holdHours === null && requestHours === null) {
    return NextResponse.json({ error: 'لا يوجد ما يُحفظ' }, { status: 400 });
  }

  if (holdHours !== null) {
    const saved = await setRefundWindowHours(holdHours);
    if (!saved.ok) return NextResponse.json({ error: 'تعذر حفظ الإعداد', details: saved.error }, { status: 500 });
  }
  if (requestHours !== null) {
    const saved = await setRefundRequestWindowHours(requestHours);
    if (!saved.ok) return NextResponse.json({ error: 'تعذر حفظ الإعداد', details: saved.error }, { status: 500 });
  }

  return NextResponse.json({
    success: true,
    refund_window_hours: holdHours ?? (await getRefundWindowHours()),
    refund_request_window_hours: requestHours ?? (await getRefundRequestWindowHours()),
  });
}

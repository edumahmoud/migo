import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';
import {
  getShowAllPublishedTeachers,
  setShowAllPublishedTeachers,
} from '@/lib/platform/teacher-visibility';

/**
 * GET  → { show_all_published_teachers } — the flag only, no private data, so
 *        the student side can read it without a special scope.
 * PUT  → admin/superadmin only; body { show_all_published_teachers: boolean }.
 */
export async function GET() {
  const value = await getShowAllPublishedTeachers();
  return NextResponse.json({ show_all_published_teachers: value });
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

  const raw = (body as { show_all_published_teachers?: unknown } | null)?.show_all_published_teachers;
  if (typeof raw !== 'boolean') {
    return NextResponse.json({ error: 'قيمة غير صالحة' }, { status: 400 });
  }

  const result = await setShowAllPublishedTeachers(raw);
  if (!result.ok) {
    return NextResponse.json({ error: result.error ?? 'تعذّر الحفظ' }, { status: 500 });
  }
  return NextResponse.json({ success: true, show_all_published_teachers: raw });
}

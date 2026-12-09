import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';
import { cairoMonth, isValidMonth } from '@/lib/finance/teacher-monthly';
import { loadTeacherStatement } from '@/lib/finance/teacher-statement-service';
import { statementCsv } from '@/lib/finance/teacher-statement';

interface RouteContext { params: Promise<{ id: string }> }

/**
 * GET /api/admin/teachers/[id]/statement?month=YYYY-MM[&format=csv]
 *
 * The same month the teacher sees on his own statement, for support: opening
 * balance, sales, refunds, payouts, closing balance and any open gateway-fee
 * debit. Read-only; it goes through the same loader as the teacher route so the
 * two views cannot disagree.
 */
export async function GET(request: NextRequest, ctx: RouteContext) {
  const auth = await requireAdmin(request);
  if (!auth.success) return authErrorResponse(auth);

  const { id: teacherId } = await ctx.params;
  if (!teacherId) {
    return NextResponse.json({ success: false, error: 'معرّف المدرس مطلوب' }, { status: 400 });
  }

  const url = new URL(request.url);
  const monthParam = url.searchParams.get('month');
  if (monthParam && !isValidMonth(monthParam)) {
    return NextResponse.json(
      { success: false, error: 'صيغة الشهر غير صحيحة. استخدم YYYY-MM' },
      { status: 400 }
    );
  }
  const month = isValidMonth(monthParam) ? monthParam : cairoMonth();

  const { statement, error } = await loadTeacherStatement(teacherId, month);
  if (error) {
    return NextResponse.json({ success: false, error: 'فشل في قراءة كشف الحساب' }, { status: 500 });
  }

  if (url.searchParams.get('format') === 'csv') {
    const csv = statementCsv(statement, {
      headers: ['التاريخ', 'النوع', 'البيان', 'المبلغ', 'الأثر على رصيدك', 'الرصيد'],
      kinds: { sale: 'بيع', refund: 'مرتجع', payout: 'تسوية' },
      withdraw: 'سحب',
      refHeader: 'مرجع مرتجع المزود',
      netMovement: 'صافي حركة الشهر',
      totals: {
        opening: 'رصيد افتتاحي',
        earned: 'حصتك من المبيعات',
        teacherShare: 'إجمالي حصتي',
        refunds: 'إجمالي المرتجعات',
        payouts: 'إجمالي التسويات',
        closing: 'رصيد الإقفال',
        feeDue: 'مديونية مستحقة عليك',
      },
    });
    return new NextResponse(csv, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="teacher-statement-${month}.csv"`,
        'Cache-Control': 'no-store',
      },
    });
  }

  return NextResponse.json({ success: true, statement });
}

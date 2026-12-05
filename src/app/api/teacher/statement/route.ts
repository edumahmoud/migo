import { NextRequest, NextResponse } from 'next/server';
import { requireTeacher, authErrorResponse } from '@/lib/auth-helpers';
import { cairoMonth, isValidMonth } from '@/lib/finance/teacher-monthly';
import { loadTeacherStatement } from '@/lib/finance/teacher-statement-service';
import { statementCsv } from '@/lib/finance/teacher-statement';

/**
 * GET /api/teacher/statement?month=YYYY-MM[&format=csv]
 *
 * One Cairo calendar month of the authenticated teacher's money, row by row:
 * opening balance, sales, refunds, payouts, closing balance — plus the memo for
 * any gateway fee the teacher still owes.
 *
 * Read-only. The teacher_id always comes from the session, never from the client.
 * `format=csv` returns the same month as an Excel-friendly file.
 */
export async function GET(request: NextRequest) {
  const auth = await requireTeacher(request);
  if (!auth.success) return authErrorResponse(auth);
  const teacherId = auth.user.id;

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
      headers: ['التاريخ', 'النوع', 'البيان', 'المبلغ', 'حصة المدرس', 'التغيير', 'الرصيد'],
      kinds: { sale: 'بيع', refund: 'مرتجع', payout: 'تسوية' },
      totals: [
        'رصيد افتتاحي',
        'المبيعات',
        'المرتجعات',
        'التسويات',
        'رصيد الإقفال',
        'رسوم بوابة مدين بها',
      ],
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

import { NextRequest, NextResponse } from 'next/server';
import { requireTeacher, authErrorResponse } from '@/lib/auth-helpers';
import { cairoMonth, isValidMonth } from '@/lib/finance/teacher-monthly';
import { loadTeacherStatement } from '@/lib/finance/teacher-statement-service';
import { statementCsv } from '@/lib/finance/teacher-statement';
import { buildStatementXlsx } from '@/lib/finance/statement-xlsx';
import { buildStatementPdf } from '@/lib/pdf/statement';
import { supabaseServer } from '@/lib/supabase-server';

/**
 * GET /api/teacher/statement?month=YYYY-MM[&format=csv|xlsx|pdf][&lang=ar|en]
 *
 * One Cairo calendar month of the authenticated teacher's money, row by row:
 * opening balance, sales, refunds, payouts, closing balance — plus the memo for
 * any gateway fee the teacher still owes.
 *
 * Read-only. The teacher_id always comes from the session, never from the client.
 * `format=csv|xlsx|pdf` returns the same month as a file (Excel-friendly CSV,
 * a real .xlsx workbook, or a printable A4 PDF). Every export is the whole
 * month exactly as the server computed it — the on-screen filter never reaches
 * an export.
 */
/** "2026-12" → "ديسمبر 2026" / "December 2026" for the exported header. */
function monthLabelFor(month: string, lang: 'ar' | 'en'): string {
  try {
    const [y, m] = month.split('-').map(Number);
    return new Intl.DateTimeFormat(lang === 'ar' ? 'ar-EG-u-nu-latn' : 'en-US', {
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(new Date(Date.UTC(y, m - 1, 1)));
  } catch {
    return month;
  }
}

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

  const { statement, error, warnings } = await loadTeacherStatement(teacherId, month);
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
        refunds: 'نصيبي من المرتجعات',
        refundsGross: 'إجمالي المبلغ المرتجع للطلاب',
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

  const format = url.searchParams.get('format');
  if (format === 'xlsx' || format === 'pdf') {
    const lang: 'ar' | 'en' = url.searchParams.get('lang') === 'en' ? 'en' : 'ar';
    const monthLabel = monthLabelFor(month, lang);
    const { data: teacherRow } = await supabaseServer
      .from('users')
      .select('name, teacher_code')
      .eq('id', teacherId)
      .maybeSingle();
    const teacher = teacherRow as { name: string | null; teacher_code: string | null } | null;
    const common = {
      statement,
      teacherName: teacher?.name?.trim() || '—',
      teacherCode: teacher?.teacher_code?.trim() || null,
      monthLabel,
      currency: lang === 'ar' ? 'م.ج' : 'EGP',
      lang,
    };

    if (format === 'xlsx') {
      const bytes = await buildStatementXlsx(common);
      return new NextResponse(bytes as unknown as ArrayBuffer, {
        status: 200,
        headers: {
          'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': `attachment; filename="teacher-statement-${month}.xlsx"`,
          'Cache-Control': 'no-store',
        },
      });
    }

    const bytes = await buildStatementPdf({ ...common, issuedAt: new Date().toISOString() });
    return new NextResponse(bytes as unknown as ArrayBuffer, {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="teacher-statement-${month}.pdf"`,
        'Cache-Control': 'no-store',
      },
    });
  }

  return NextResponse.json({ success: true, statement, warnings });
}

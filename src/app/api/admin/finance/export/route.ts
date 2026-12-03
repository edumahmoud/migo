import { NextRequest, NextResponse } from 'next/server';
import ExcelJS from 'exceljs';
import { supabaseServer } from '@/lib/supabase-server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';
import { cairoDay } from '@/lib/finance/statement';
import { fetchOnTopGatewayFees, splitLedgerRowForDisplay } from '@/lib/finance/on-top-fees';
import { GET as overviewGET } from '../overview/route';

/**
 * GET /api/admin/finance/export?period=...&from=&to=&group=
 * Excel workbook for the selected period: income statement, summary cards, expenses and the underlying transactions.
 * The figures come from the overview route itself, so the workbook always matches the dashboard.
 */
export const maxDuration = 60;

type Ov = {
  success: boolean;
  period: { from: string; to: string };
  statement: Record<string, number | { difference: number; ok: boolean } | { orders: number; gross: number }>;
  cards: Record<string, number | Record<string, number>>;
  extras: { byGateway: Array<{ name: string; count: number; gross: number; fees: number }>; byFeeMode: Array<{ mode: string; count: number; gross: number; fees: number }>; topTeachers: Array<{ name: string; count: number; revenue: number; teacherShare: number; platformShare: number }>; topCourses: Array<{ name: string; count: number; revenue: number; teacherShare: number; platformShare: number }> };
  comparison: Record<string, { current: number; previous: number; changePct: number | null }>;
  trend: Array<{ key: string; gross: number; teachers: number; platform: number; fees: number; expenses: number; netProfit: number }>;
};

const CAT_AR: Record<string, string> = { hosting: 'الاستضافة', domain: 'النطاق', sms_otp: 'رسائل التحقق', apis: 'واجهات API', marketing: 'التسويق', salaries: 'الرواتب', other: 'أخرى' };
const REC_AR: Record<string, string> = { none: 'مرة واحدة', monthly: 'شهري', yearly: 'سنوي' };
const STATUS_AR: Record<string, string> = { paid: 'مدفوعة', settled: 'مسوّاة', pending: 'معلّقة', failed: 'فاشلة', refunded: 'مستردة' };
const MODE_AR: Record<string, string> = { on_top: 'فوق السعر', deducted: 'مخصومة من الحصة', none: 'بلا رسوم' };

async function pageAll<T>(build: (a: number, b: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; from < 200_000; from += 1000) {
    const { data, error } = await build(from, from + 999);
    if (error) throw new Error(error.message);
    const rows = (data ?? []) as T[];
    out.push(...rows);
    if (rows.length < 1000) break;
  }
  return out;
}

function header(ws: ExcelJS.Worksheet, cols: Array<{ header: string; key: string; width: number }>) {
  ws.views = [{ rightToLeft: true, state: 'frozen', ySplit: 1 }];
  ws.columns = cols;
  const r = ws.getRow(1);
  r.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  r.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0369A1' } };
  r.alignment = { vertical: 'middle', horizontal: 'center' };
}

export async function GET(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (!auth.success) return authErrorResponse(auth);
  try {
    const res = await overviewGET(request);
    const ov = (await res.json()) as Ov;
    if (!ov.success) return NextResponse.json({ success: false, error: 'تعذر تحميل بيانات التصدير' }, { status: 500 });
    const { from, to } = ov.period;

    const [ledger, expenses] = await Promise.all([
      pageAll<{ id: string; order_id: string | null; status: string; created_at: string; gross_amount: number | string; teacher_share: number | string; platform_share: number | string; gateway_fee: number | string; gateway_fee_mode: string | null }>((a, b) =>
        supabaseServer.from('financial_ledger').select('id, order_id, status, created_at, gross_amount, teacher_share, platform_share, gateway_fee, gateway_fee_mode').order('created_at', { ascending: true }).range(a, b)),
      pageAll<{ title: string; category: string; amount: number | string; expense_date: string; recurrence: string; recurrence_end: string | null; note: string | null }>((a, b) =>
        supabaseServer.from('platform_expenses').select('title, category, amount, expense_date, recurrence, recurrence_end, note').order('expense_date', { ascending: true }).range(a, b)),
    ]);

    const wb = new ExcelJS.Workbook();
    wb.creator = 'AttenDo';
    const st = ov.statement as Record<string, number>;

    const s1 = wb.addWorksheet('قائمة الدخل');
    header(s1, [{ header: 'البند', key: 'a', width: 36 }, { header: 'المبلغ (ج.م)', key: 'b', width: 18 }]);
    s1.addRows([
      ['الفترة', `${from} → ${to}`],
      ['إجمالي المبلغ المحصّل', st.grossCollected], ['(−) رسوم بوابات الدفع', st.gatewayFees], ['(−) المبالغ المستردة', st.refunds],
      ['(=) صافي المستلم', st.netReceived], ['(−) نصيب المعلمين', st.teachersShare], ['(=) إجمالي دخل المنصة', st.platformGrossIncome],
      ['(−) مصروفات المنصة', st.expenses], ['(=) صافي الربح', st.netProfit], ['هامش صافي الربح %', st.marginPct],
    ]);

    const s2 = wb.addWorksheet('ملخص الفترة');
    header(s2, [{ header: 'المؤشر', key: 'a', width: 30 }, { header: 'الحالية', key: 'b', width: 16 }, { header: 'السابقة', key: 'c', width: 16 }, { header: 'التغيير %', key: 'd', width: 12 }]);
    const CMP: Record<string, string> = { revenue: 'إيرادات المقررات', platformShare: 'نصيب المنصة', netProfit: 'صافي الربح', subscriptions: 'الاشتراكات' };
    for (const [k, v] of Object.entries(ov.comparison)) s2.addRow([CMP[k] ?? k, v.current, v.previous, v.changePct ?? '']);
    s2.addRow([]);
    const dRow = s2.addRow(['حسب بوابة الدفع', 'الطلبات', 'المحصّل', 'الرسوم']); dRow.font = { bold: true };
    for (const g of ov.extras.byGateway) s2.addRow([g.name || 'غير محدد', g.count, g.gross, g.fees]);
    s2.addRow([]);
    const mRow = s2.addRow(['حسب نمط الرسوم', 'الطلبات', 'المحصّل', 'الرسوم']); mRow.font = { bold: true };
    for (const g of ov.extras.byFeeMode) s2.addRow([MODE_AR[g.mode] ?? g.mode, g.count, g.gross, g.fees]);
    s2.addRow([]);
    const tRow = s2.addRow(['أعلى المعلمين', 'الطلبات', 'الإيراد', 'نصيب المنصة']); tRow.font = { bold: true };
    for (const g of ov.extras.topTeachers) s2.addRow([g.name, g.count, g.revenue, g.platformShare]);
    s2.addRow([]);
    const cRow = s2.addRow(['أعلى المقررات', 'الطلبات', 'الإيراد', 'نصيب المنصة']); cRow.font = { bold: true };
    for (const g of ov.extras.topCourses) s2.addRow([g.name, g.count, g.revenue, g.platformShare]);

    const s3 = wb.addWorksheet('الاتجاه');
    header(s3, [{ header: 'الفترة', key: 'key', width: 14 }, { header: 'المحصّل', key: 'gross', width: 14 }, { header: 'المعلمون', key: 'teachers', width: 14 }, { header: 'المنصة', key: 'platform', width: 14 }, { header: 'الرسوم', key: 'fees', width: 12 }, { header: 'المصروفات', key: 'expenses', width: 14 }, { header: 'صافي الربح', key: 'netProfit', width: 14 }]);
    s3.addRows(ov.trend);

    const s4 = wb.addWorksheet('المصروفات');
    header(s4, [{ header: 'العنوان', key: 'title', width: 30 }, { header: 'الفئة', key: 'cat', width: 16 }, { header: 'المبلغ (ج.م)', key: 'amount', width: 14 }, { header: 'التاريخ', key: 'date', width: 14 }, { header: 'التكرار', key: 'rec', width: 12 }, { header: 'نهاية التكرار', key: 'end', width: 14 }, { header: 'ملاحظة', key: 'note', width: 30 }]);
    for (const e of expenses) {
      const endsBefore = e.recurrence_end && e.recurrence_end < from;
      const startsAfter = e.expense_date > to;
      if (startsAfter || endsBefore || (e.recurrence === 'none' && (e.expense_date < from))) continue;
      s4.addRow({ title: e.title, cat: CAT_AR[e.category] ?? e.category, amount: Number(e.amount), date: e.expense_date, rec: REC_AR[e.recurrence] ?? e.recurrence, end: e.recurrence_end ?? '', note: e.note ?? '' });
    }

    // Display derivation (v217): on-top gateway fees move out of platform_share
    // into the gateway-fee column — same as the transactions list.
    const onTopMap = await fetchOnTopGatewayFees(ledger.map((r) => r.order_id));

    const s5 = wb.addWorksheet('العمليات');
    header(s5, [{ header: 'التاريخ', key: 'd', width: 14 }, { header: 'رقم الطلب', key: 'o', width: 38 }, { header: 'الحالة', key: 's', width: 12 }, { header: 'المحصّل', key: 'g', width: 14 }, { header: 'نصيب المعلم', key: 't', width: 14 }, { header: 'نصيب المنصة', key: 'p', width: 14 }, { header: 'رسوم البوابة', key: 'f', width: 14 }, { header: 'نمط الرسوم', key: 'm', width: 18 }]);
    for (const r of ledger) {
      const d = cairoDay(r.created_at);
      if (d < from || d > to) continue;
      const split = splitLedgerRowForDisplay(r, onTopMap);
      s5.addRow({ d, o: r.order_id ?? '', s: STATUS_AR[r.status] ?? r.status, g: Number(r.gross_amount), t: Number(r.teacher_share), p: split.platform_share, f: split.gateway_fee, m: MODE_AR[r.gateway_fee_mode ?? ''] ?? (r.gateway_fee_mode ?? '') });
    }

    const buf = await wb.xlsx.writeBuffer();
    return new NextResponse(buf as ArrayBuffer, {
      status: 200,
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="attendo-finance-${from}_${to}.xlsx"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (err) {
    console.error('[admin/finance/export] failed', err instanceof Error ? err.message : String(err));
    return NextResponse.json({ success: false, error: 'تعذر إنشاء ملف Excel' }, { status: 500 });
  }
}

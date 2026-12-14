import { paymobTransactionIdFromReference } from '@/lib/payment/utils';
import { NextRequest, NextResponse } from 'next/server';
import ExcelJS from 'exceljs';
import { supabaseServer } from '@/lib/supabase-server';
import { requireCapability, requireAdmin, authErrorResponse } from '@/lib/auth-helpers';
import { cairoDay } from '@/lib/finance/statement';
import { fetchOnTopGatewayFees, splitLedgerRowForDisplay } from '@/lib/finance/on-top-fees';
import { listRefunds } from '@/lib/finance/refunds';
import { DATE_FMT, MONEY_FMT, dayValue, generatedAt } from '@/lib/finance/xlsx-format';
import { GET as overviewGET } from '../overview/route';

/**
 * GET /api/admin/finance/export?period=...&from=&to=
 * One workbook for the whole financial dashboard: each dashboard tab is its
 * own sheet (نظرة عامة / سجل العمليات / مصروفات المنصة / المستردات), and the
 * sheets are linked — the overview links to each detail sheet, refund rows
 * link to their order in the log, and every detail sheet ends with a live
 * SUM total so the workbook stays internally consistent.
 * The figures come from the overview route itself, so the workbook always
 * matches the dashboard.
 */
export const maxDuration = 60;

type Ov = {
  success: boolean;
  period: { from: string; to: string };
  statement: Record<string, number | { difference: number; ok: boolean } | { orders: number; gross: number }>;
  cards: Record<string, number | Record<string, number>>;
  extras: { byGateway: Array<{ name: string; count: number; refunded: number; gross: number; fees: number }>; byFeeMode: Array<{ mode: string; count: number; refunded: number; gross: number; fees: number }>; topTeachers: Array<{ name: string; count: number; revenue: number; teacherShare: number; platformShare: number }>; topCourses: Array<{ name: string; count: number; revenue: number; teacherShare: number; platformShare: number }> };
  comparison: Record<string, { current: number; previous: number; changePct: number | null }>;
  trend: Array<{ key: string; gross: number; teachers: number; platform: number; fees: number; refunds: number; refundFees: number; expenses: number; netProfit: number }>;
};

const CAT_AR: Record<string, string> = { hosting: 'الاستضافة', domain: 'النطاق', sms_otp: 'رسائل التحقق', apis: 'واجهات API', marketing: 'التسويق', salaries: 'الرواتب', other: 'أخرى' };
const REC_AR: Record<string, string> = { none: 'مرة واحدة', monthly: 'شهري', yearly: 'سنوي' };
const STATUS_AR: Record<string, string> = { paid: 'مدفوعة', settled: 'مسوّاة', pending: 'معلّقة', failed: 'فاشلة', refunded: 'مستردة' };
const MODE_AR: Record<string, string> = { on_top: 'فوق السعر', deducted: 'مخصومة من الحصة', none: 'بلا رسوم' };
const REFUND_STATUS_AR: Record<string, string> = { completed: 'مكتمل', pending: 'معلّق', failed: 'فاشل' };
const REFUND_MODE_AR: Record<string, string> = { gateway: 'عبر البوابة', manual: 'يدوي' };

// Sheet names = the dashboard tab names.
const SHEET_OVERVIEW = 'نظرة عامة';
const SHEET_LOG = 'سجل العمليات';
const SHEET_EXPENSES = 'مصروفات المنصة';
const SHEET_REFUNDS = 'المستردات';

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

function header(
  ws: ExcelJS.Worksheet,
  cols: Array<{ header: string; key: string; width: number }>,
  formats?: { money?: number[]; dates?: number[] },
) {
  ws.views = [{ rightToLeft: true, state: 'frozen', ySplit: 1 }];
  ws.columns = cols;
  // One money format and one date format for the whole column, so every cell
  // reads the same no matter what the row holds.
  for (const c of formats?.money ?? []) ws.getColumn(c).numFmt = MONEY_FMT;
  for (const c of formats?.dates ?? []) ws.getColumn(c).numFmt = DATE_FMT;
  const r = ws.getRow(1);
  r.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  r.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0369A1' } };
  r.alignment = { vertical: 'middle', horizontal: 'center' };
}

function sectionTitle(ws: ExcelJS.Worksheet, text: string) {
  const r = ws.addRow([text]);
  r.font = { bold: true, size: 12, color: { argb: 'FF0369A1' } };
  return r;
}

// Internal link cell: jumps to another sheet inside the same workbook.
function linkCell(text: string, sheet: string, target: string): ExcelJS.CellValue {
  return { text, hyperlink: `#'${sheet}'!${target}` };
}

export async function GET(request: NextRequest) {
  const auth = await requireCapability(request, 'financials.read');
  if (!auth.success) return authErrorResponse(auth);
  try {
    const res = await overviewGET(request);
    const ov = (await res.json()) as Ov;
    if (!ov.success) return NextResponse.json({ success: false, error: 'تعذر تحميل بيانات التصدير' }, { status: 500 });
    const { from, to } = ov.period;

    const [ledger, expenses, refunds] = await Promise.all([
      pageAll<{ id: string; order_id: string | null; status: string; created_at: string; gross_amount: number | string; teacher_share: number | string; platform_share: number | string; gateway_fee: number | string; gateway_fee_mode: string | null; provider_payment_id: string | null }>((a, b) =>
        supabaseServer.from('financial_ledger').select('id, order_id, status, created_at, gross_amount, teacher_share, platform_share, gateway_fee, gateway_fee_mode, provider_payment_id').order('created_at', { ascending: true }).range(a, b)),
      pageAll<{ title: string; category: string; amount: number | string; expense_date: string; recurrence: string; recurrence_end: string | null; note: string | null }>((a, b) =>
        supabaseServer.from('platform_expenses').select('title, category, amount, expense_date, recurrence, recurrence_end, note').order('expense_date', { ascending: true }).range(a, b)),
      listRefunds({ limit: 5000 }),
    ]);

    // Display derivation (v217): on-top gateway fees move out of platform_share
    // into the gateway-fee column — same as the transactions list.
    const onTopMap = await fetchOnTopGatewayFees(ledger.map((r) => r.order_id));

    const wb = new ExcelJS.Workbook();
    wb.creator = 'AttenDo';
    const st = ov.statement as Record<string, number>;

    // ── Sheet: الغلاف — what this workbook is, for which period, made when ──
    // It is its own sheet on purpose: the detail sheets keep their data on row 1
    // so their SUM formulas and deep links stay exactly where they are.
    const cover = wb.addWorksheet('الغلاف', { views: [{ rightToLeft: true }] });
    cover.columns = [{ width: 26 }, { width: 46 }];
    cover.getCell('A1').value = 'التقرير المالي';
    cover.getCell('A1').font = { bold: true, size: 16, color: { argb: 'FF0369A1' } };
    cover.getRow(1).height = 28;
    cover.getCell('A3').value = 'الفترة';
    cover.getCell('B3').value = `${from} → ${to}`;
    cover.getCell('A4').value = 'العملة';
    cover.getCell('B4').value = 'جنيه مصري (ج.م)';
    cover.getCell('A5').value = 'تاريخ الإصدار';
    cover.getCell('B5').value = generatedAt();
    cover.getCell('A7').value = 'الأوراق';
    cover.getCell('A7').font = { bold: true };
    [SHEET_OVERVIEW, SHEET_LOG, SHEET_EXPENSES, SHEET_REFUNDS].forEach((name, i) => {
      const row = cover.getRow(8 + i);
      row.getCell(1).value = { text: name, hyperlink: `#'${name}'!A1` };
      row.getCell(1).font = { color: { argb: 'FF0369A1' }, underline: true };
    });
    for (const r of [3, 4, 5]) cover.getCell(`A${r}`).font = { bold: true, color: { argb: 'FF334155' } };

    // Sheets are CREATED in the dashboard tab order (creation order = tab
    // order in the file); filling happens in dependency order below.
    const s1 = wb.addWorksheet(SHEET_OVERVIEW, { views: [{ rightToLeft: true }] });

    // ── Sheet: سجل العمليات (filled first so refund rows can link to it) ──
    const sLog = wb.addWorksheet(SHEET_LOG);
    header(sLog, [{ header: 'التاريخ', key: 'd', width: 14 }, { header: 'رقم الطلب', key: 'o', width: 38 }, { header: 'الحالة', key: 's', width: 12 }, { header: 'المحصّل', key: 'g', width: 14 }, { header: 'نصيب المعلم', key: 't', width: 14 }, { header: 'نصيب المنصة', key: 'p', width: 14 }, { header: 'رسوم البوابة', key: 'f', width: 14 }, { header: 'نمط الرسوم', key: 'm', width: 18 }, { header: 'رقم عملية البوابة', key: 'x', width: 18 }], { money: [4, 5, 6, 7], dates: [1] });
    // order id (and op id) → worksheet row, so other sheets can deep-link to it.
    const logRowOf = new Map<string, number>();
    let logCount = 0;
    const logSum = { g: 0, t: 0, p: 0, f: 0 };
    for (const r of ledger) {
      const d = cairoDay(r.created_at);
      if (d < from || d > to) continue;
      const split = splitLedgerRowForDisplay(r, onTopMap);
      const row = sLog.addRow({ d: dayValue(d), o: r.order_id ?? '', s: STATUS_AR[r.status] ?? r.status, g: Number(r.gross_amount), t: Number(r.teacher_share), p: split.platform_share, f: split.gateway_fee, m: MODE_AR[r.gateway_fee_mode ?? ''] ?? (r.gateway_fee_mode ?? ''), x: paymobTransactionIdFromReference(r.provider_payment_id) ?? '' });
      if (r.order_id && !logRowOf.has(r.order_id)) logRowOf.set(r.order_id, row.number);
      logSum.g += Number(r.gross_amount); logSum.t += Number(r.teacher_share); logSum.p += split.platform_share; logSum.f += split.gateway_fee;
      logCount++;
    }
    if (logCount > 0) {
      const last = logCount + 1;
      const total = sLog.addRow({ d: 'الإجمالي', o: `${logCount} عملية`, s: '', g: { formula: `SUM(D2:D${last})`, result: logSum.g }, t: { formula: `SUM(E2:E${last})`, result: logSum.t }, p: { formula: `SUM(F2:F${last})`, result: logSum.p }, f: { formula: `SUM(G2:G${last})`, result: logSum.f }, m: '' });
      total.font = { bold: true };
    }

    // ── Sheet: مصروفات المنصة ──
    const sExp = wb.addWorksheet(SHEET_EXPENSES);
    header(sExp, [{ header: 'العنوان', key: 'title', width: 30 }, { header: 'الفئة', key: 'cat', width: 16 }, { header: 'المبلغ (ج.م)', key: 'amount', width: 14 }, { header: 'التاريخ', key: 'date', width: 14 }, { header: 'التكرار', key: 'rec', width: 12 }, { header: 'نهاية التكرار', key: 'end', width: 14 }, { header: 'ملاحظة', key: 'note', width: 30 }], { money: [3], dates: [4, 6] });
    let expCount = 0;
    let expSum = 0;
    for (const e of expenses) {
      const endsBefore = e.recurrence_end && e.recurrence_end < from;
      const startsAfter = e.expense_date > to;
      if (startsAfter || endsBefore || (e.recurrence === 'none' && (e.expense_date < from))) continue;
      sExp.addRow({ title: e.title, cat: CAT_AR[e.category] ?? e.category, amount: Number(e.amount), date: dayValue(e.expense_date), rec: REC_AR[e.recurrence] ?? e.recurrence, end: e.recurrence_end ? dayValue(e.recurrence_end) : '', note: e.note ?? '' });
      expSum += Number(e.amount);
      expCount++;
    }
    if (expCount > 0) {
      const last = expCount + 1;
      const total = sExp.addRow({ title: 'الإجمالي', cat: `${expCount} مصروف`, amount: { formula: `SUM(C2:C${last})`, result: expSum }, date: '', rec: '', end: '', note: '' });
      total.font = { bold: true };
    }

    // ── Sheet: المستردات ──
    const sRef = wb.addWorksheet(SHEET_REFUNDS);
    header(sRef, [
      { header: 'التاريخ', key: 'd', width: 14 }, { header: 'رقم الطلب', key: 'o', width: 38 }, { header: 'الطالب', key: 'student', width: 20 },
      { header: 'المعلم', key: 'teacher', width: 20 }, { header: 'المقرر', key: 'subject', width: 22 }, { header: 'المبلغ (ج.م)', key: 'amount', width: 14 },
      { header: 'نصيب المعلم', key: 'tp', width: 14 }, { header: 'نصيب المنصة', key: 'pp', width: 14 }, { header: 'رسوم البوابة', key: 'f', width: 14 },
      { header: 'الحالة', key: 's', width: 10 }, { header: 'النوع', key: 'mode', width: 12 }, { header: 'السبب', key: 'reason', width: 26 },
    ], { money: [6, 7, 8, 9], dates: [1] });
    let refCount = 0;
    const refSum = { amount: 0, tp: 0, pp: 0, f: 0 };
    for (const r of refunds) {
      const d = cairoDay(r.created_at);
      if (d < from || d > to) continue;
      const logRow = r.order_id ? logRowOf.get(r.order_id) : undefined;
      sRef.addRow({
        d: dayValue(d),
        // Deep link: jump from the refund to its order in the log sheet.
        o: r.order_id ? (logRow ? linkCell(r.order_id, SHEET_LOG, `B${logRow}`) : r.order_id) : '',
        student: r.student_name ?? '', teacher: r.teacher_name ?? '', subject: r.subject_name ?? '',
        amount: r.amount, tp: r.teacher_part, pp: r.platform_part, f: r.gateway_fee,
        s: REFUND_STATUS_AR[r.status] ?? r.status, mode: REFUND_MODE_AR[r.mode] ?? r.mode, reason: r.reason ?? '',
      });
      refSum.amount += r.amount; refSum.tp += r.teacher_part; refSum.pp += r.platform_part; refSum.f += r.gateway_fee;
      refCount++;
    }
    if (refCount > 0) {
      const last = refCount + 1;
      const total = sRef.addRow({ d: 'الإجمالي', o: `${refCount} مسترد`, student: '', teacher: '', subject: '', amount: { formula: `SUM(F2:F${last})`, result: refSum.amount }, tp: { formula: `SUM(G2:G${last})`, result: refSum.tp }, pp: { formula: `SUM(H2:H${last})`, result: refSum.pp }, f: { formula: `SUM(I2:I${last})`, result: refSum.f }, s: '', mode: '', reason: '' });
      total.font = { bold: true };
    }

    // ── Sheet: نظرة عامة (statement + summary, linked to the detail sheets) ──
    s1.columns = [{ width: 36 }, { width: 20 }, { width: 16 }, { width: 16 }, { width: 12 }];
    sectionTitle(s1, `قائمة الدخل — الفترة ${from} → ${to}`);
    const stmtRows: Array<[string, number | string, string?]> = [
      // The linked rows jump to the sheet that holds the underlying rows.
      ['إجمالي المبلغ المحصّل', st.grossCollected, SHEET_LOG],
      ['(−) رسوم بوابات الدفع', st.gatewayFees],
      ['(−) المبالغ المستردة', st.refunds, SHEET_REFUNDS],
      ['(=) صافي المستلم', st.netReceived],
      ['(−) نصيب المعلمين', st.teachersShare],
      ['(=) إجمالي دخل المنصة', st.platformGrossIncome],
      ['(−) رسوم على عمليات مرتجعة', st.refundFees ?? 0],
      ['(−) مصروفات المنصة', st.expenses, SHEET_EXPENSES],
      ['(=) صافي الربح', st.netProfit],
      ['هامش صافي الربح %', st.marginPct ?? '—'],
    ];
    for (const [label, value, target] of stmtRows) {
      const row = s1.addRow([label, value]);
      if (target) row.getCell(1).value = linkCell(label, target, 'A1');
      if (String(label).startsWith('(=)')) row.font = { bold: true };
    }
    s1.addRow([]);

    sectionTitle(s1, 'المقارنة بالفترة السابقة');
    const CMP: Record<string, string> = { revenue: 'إيرادات المقررات', platformShare: 'نصيب المنصة', netProfit: 'صافي الربح', subscriptions: 'الاشتراكات' };
    const cmpHead = s1.addRow(['المؤشر', 'الحالية', 'السابقة', 'التغيير %']); cmpHead.font = { bold: true };
    for (const [k, v] of Object.entries(ov.comparison)) s1.addRow([CMP[k] ?? k, v.current, v.previous, v.changePct ?? '']);
    s1.addRow([]);

    sectionTitle(s1, 'حسب بوابة الدفع');
    const gHead = s1.addRow(['البوابة', 'الطلبات', 'منها مرتجع', 'المحصّل', 'الرسوم']); gHead.font = { bold: true };
    for (const g of ov.extras.byGateway) s1.addRow([g.name || 'غير محدد', g.count, g.refunded, g.gross, g.fees]);
    s1.addRow([]);

    sectionTitle(s1, 'حسب نمط الرسوم');
    const mHead = s1.addRow(['النمط', 'الطلبات', 'منها مرتجع', 'المحصّل', 'الرسوم']); mHead.font = { bold: true };
    for (const g of ov.extras.byFeeMode) s1.addRow([MODE_AR[g.mode] ?? g.mode, g.count, g.refunded, g.gross, g.fees]);
    s1.addRow([]);

    sectionTitle(s1, 'أعلى المعلمين');
    const tHead = s1.addRow(['المعلم', 'الطلبات', 'الإيراد', 'نصيب المنصة']); tHead.font = { bold: true };
    for (const g of ov.extras.topTeachers) s1.addRow([g.name, g.count, g.revenue, g.platformShare]);
    s1.addRow([]);

    sectionTitle(s1, 'أعلى المقررات');
    const cHead = s1.addRow(['المقرر', 'الطلبات', 'الإيراد', 'نصيب المنصة']); cHead.font = { bold: true };
    for (const g of ov.extras.topCourses) s1.addRow([g.name, g.count, g.revenue, g.platformShare]);
    s1.addRow([]);

    sectionTitle(s1, 'الاتجاه الزمني');
    const trHead = s1.addRow(['الفترة', 'المحصّل', 'المعلمون', 'المنصة', 'الرسوم', 'المستردات', 'رسوم على مرتجعة', 'المصروفات', 'صافي الربح']); trHead.font = { bold: true };
    for (const r of ov.trend) s1.addRow([r.key, r.gross, r.teachers, r.platform, r.fees, r.refunds, r.refundFees, r.expenses, r.netProfit]);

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

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as POST, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as OPTIONS };

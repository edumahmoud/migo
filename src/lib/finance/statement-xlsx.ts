/**
 * Teacher monthly statement → .xlsx workbook (exceljs, already a dependency).
 *
 * Same numbers as the CSV and the PDF: the whole month as the server computed
 * it, never the filtered view. Right-to-left sheet, real numeric cells (so
 * totals can be summed in Excel/Sheets), and a totals block under the rows.
 */
import ExcelJS from 'exceljs';
import { cairoDay } from './statement';
import { netMovement, type StatementKind, type TeacherStatement } from './teacher-statement';

export interface StatementXlsxInput {
  statement: TeacherStatement;
  teacherName: string;
  teacherCode?: string | null;
  monthLabel: string;
  currency: string;
  lang?: 'ar' | 'en';
}

const LABELS = {
  ar: {
    title: 'كشف حساب شهري',
    teacher: 'المعلم',
    month: 'الشهر',
    date: 'التاريخ',
    kind: 'النوع',
    label: 'البيان',
    gross: 'المبلغ',
    share: 'حصتي',
    change: 'التغيير',
    impact: 'الأثر على رصيدك',
    withdraw: 'سحب',
    netMovement: 'صافي حركة الشهر',
    balance: 'الرصيد',
    sale: 'بيع',
    refund: 'مرتجع',
    payout: 'تسوية',
    opening: 'رصيد افتتاحي',
    earned: 'حصتك من المبيعات',
    teacherShare: 'إجمالي حصتي',
    refunds: 'إجمالي المرتجعات',
    payouts: 'إجمالي التسويات',
    closing: 'رصيد الإقفال',
    feeDue: 'رسوم بوابة مدين بها',
    note: 'عرض فقط — لا يغيّر أي حساب أو استحقاق.',
  },
  en: {
    title: 'Monthly statement',
    teacher: 'Teacher',
    month: 'Month',
    date: 'Date',
    kind: 'Type',
    label: 'Description',
    gross: 'Amount',
    share: 'My share',
    change: 'Change',
    impact: 'Effect on your balance',
    withdraw: 'Withdrawal',
    netMovement: 'Net movement this month',
    balance: 'Balance',
    sale: 'Sale',
    refund: 'Refund',
    payout: 'Payout',
    opening: 'Opening balance',
    earned: 'Your share of sales',
    teacherShare: 'Total my share',
    refunds: 'Total refunds',
    payouts: 'Total payouts',
    closing: 'Closing balance',
    feeDue: 'Gateway fee owed',
    note: 'Display only — no calculation or payout is changed.',
  },
} as const;

const MONEY_FMT = '#,##0.00';
const t0 = (v: number) => Number(v || 0);

export async function buildStatementXlsx(input: StatementXlsxInput): Promise<Buffer> {
  const lang = input.lang === 'en' ? 'en' : 'ar';
  const T = LABELS[lang];
  const { statement } = input;
  const money = (v: number) => `${Number(v || 0).toFixed(2)} ${input.currency}`;

  const wb = new ExcelJS.Workbook();
  wb.creator = 'AttenDo';
  wb.created = new Date();
  const ws = wb.addWorksheet(T.title, {
    views: [{ rightToLeft: lang === 'ar', state: 'frozen', ySplit: 4 }],
    pageSetup: { paperSize: 9, orientation: 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
  });

  ws.columns = [
    { key: 'date', width: 14 },
    { key: 'kind', width: 12 },
    { key: 'label', width: 52 },
    { key: 'gross', width: 16, style: { numFmt: MONEY_FMT } },
    { key: 'impact', width: 18, style: { numFmt: MONEY_FMT } },
    { key: 'balance', width: 16, style: { numFmt: MONEY_FMT } },
  ];

  const span = 'A1:F1';
  ws.mergeCells(span);
  const titleCell = ws.getCell('A1');
  titleCell.value = `${T.title} — ${input.monthLabel}`;
  titleCell.font = { bold: true, size: 14, color: { argb: 'FF0369A1' } };
  titleCell.alignment = { horizontal: lang === 'ar' ? 'right' : 'left', vertical: 'middle' };
  ws.getRow(1).height = 24;

  ws.mergeCells('A2:F2');
  const whoCell = ws.getCell('A2');
  whoCell.value = `${T.teacher}: ${input.teacherName}${input.teacherCode ? ` (${input.teacherCode})` : ''}   ·   ${T.month}: ${input.monthLabel}`;
  whoCell.font = { size: 10, color: { argb: 'FF475569' } };
  whoCell.alignment = { horizontal: lang === 'ar' ? 'right' : 'left' };

  const headRow = ws.getRow(4);
  headRow.values = [T.date, T.kind, T.label, T.gross, T.impact, T.balance];
  headRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  headRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0369A1' } };
  headRow.alignment = { horizontal: 'center', vertical: 'middle' };
  headRow.height = 20;

  const kindLabel = (k: StatementKind) => T[k] ?? k;
  for (const r of statement.rows) {
    const row = ws.addRow([
      cairoDay(r.date).slice(0, 10),
      kindLabel(r.kind),
      r.label ?? T.withdraw,
      r.gross,
      r.change,
      r.balance,
    ]);
    row.height = 32;
    row.alignment = { vertical: 'middle' };
    row.getCell(3).alignment = { vertical: 'middle', wrapText: true };
    row.getCell(4).numFmt = MONEY_FMT;
    row.getCell(5).numFmt = MONEY_FMT;
    row.getCell(6).numFmt = MONEY_FMT;
  }

  // Closing row under the table: the month's net movement and the closing balance,
  // tinted and bold so it reads as a total and not as another movement.
  const footer = ws.addRow(['', '', T.netMovement, '', netMovement(statement.rows), statement.totals.closing]);
  footer.height = 20;
  footer.getCell(3).font = { bold: true };
  footer.getCell(5).font = { bold: true };
  footer.getCell(6).font = { bold: true };
  footer.getCell(5).numFmt = MONEY_FMT;
  footer.getCell(6).numFmt = MONEY_FMT;
  for (const c of [3, 5, 6]) {
    footer.getCell(c).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE0F2FE' } };
  }

  // Totals block: labels in the description column, amounts in the amount column.
  const t = statement.totals;
  const totalsStart = ws.rowCount + 2;
  const rows: Array<[string, number]> = [
    [T.opening, t.opening],
    [T.earned, t.earned],
    [T.teacherShare, t.teacherShare],
    [T.refunds, t.refunds],
    [T.payouts, t.payouts],
    [T.closing, t.closing],
    [T.feeDue, t.openDebits],
  ];
  rows.forEach(([label, value], i) => {
    const row = ws.getRow(totalsStart + i);
    const isClosing = label === T.closing;
    row.getCell(3).value = label;
    row.getCell(4).value = value;
    row.getCell(4).numFmt = MONEY_FMT;
    row.getCell(3).font = { bold: isClosing };
    row.getCell(4).font = { bold: isClosing };
    if (isClosing) {
      row.getCell(3).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE0F2FE' } };
      row.getCell(4).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE0F2FE' } };
    }
  });

  const noteRow = ws.getRow(totalsStart + rows.length + 1);
  noteRow.getCell(3).value = `${T.note}   ·   ${money(t.closing)}`;
  noteRow.getCell(3).font = { size: 9, italic: true, color: { argb: 'FF64748B' } };

  const buf = await wb.xlsx.writeBuffer();
  return Buffer.from(buf);
}

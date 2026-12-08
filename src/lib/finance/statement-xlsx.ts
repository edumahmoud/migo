/**
 * Teacher monthly statement → .xlsx workbook (exceljs, already a dependency).
 *
 * Same numbers as the CSV and the PDF: the whole month as the server computed
 * it, never the filtered view. Right-to-left sheet, real numeric cells (so
 * totals can be summed in Excel/Sheets).
 *
 * Built to be read cold: a title block that says whose statement it is, which
 * month and when it was produced; a header row that stays put; one money format
 * and one date format; and the month summary as its own labelled block instead
 * of loose cells under the table.
 */
import ExcelJS from 'exceljs';
import { cairoDay } from './statement';
import { netMovement, type StatementKind, type TeacherStatement } from './teacher-statement';
import {
  MONEY_FMT,
  SUMMARY_FILL,
  dayValue,
  generatedAt,
  styleBody,
  styleHeader,
  writeSummaryBlock,
  writeTitleBlock,
} from './xlsx-format';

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
    generated: 'تاريخ الإصدار',
    date: 'التاريخ',
    kind: 'النوع',
    label: 'البيان',
    gross: 'المبلغ',
    change: 'التغيير',
    impact: 'الأثر على رصيدك',
    withdraw: 'سحب',
    netMovement: 'صافي حركة الشهر',
    balance: 'الرصيد',
    sale: 'بيع',
    refund: 'مرتجع',
    payout: 'تسوية',
    summary: 'ملخص الشهر',
    opening: 'رصيد افتتاحي',
    earned: 'حصتك من المبيعات',
    teacherShare: 'إجمالي حصتي',
    refunds: 'نصيبي من المرتجعات',
    refundsGross: 'إجمالي المبلغ المرتجع للطلاب',
    payouts: 'إجمالي التسويات',
    closing: 'رصيد الإقفال',
    feeDue: 'مديونية مستحقة عليك',
    feeDueNote: 'تُخصم من التسويات القادمة.',
    note: 'عرض فقط — لا يغيّر أي حساب أو استحقاق.',
  },
  en: {
    title: 'Monthly statement',
    teacher: 'Teacher',
    month: 'Month',
    generated: 'Generated',
    date: 'Date',
    kind: 'Type',
    label: 'Description',
    gross: 'Amount',
    change: 'Change',
    impact: 'Effect on your balance',
    withdraw: 'Withdrawal',
    netMovement: 'Net movement this month',
    balance: 'Balance',
    sale: 'Sale',
    refund: 'Refund',
    payout: 'Payout',
    summary: 'Month summary',
    opening: 'Opening balance',
    earned: 'Your share of sales',
    teacherShare: 'Total my share',
    refunds: 'My share of refunds',
    refundsGross: 'Total refunded to students',
    payouts: 'Total payouts',
    closing: 'Closing balance',
    feeDue: 'Debt on your account',
    feeDueNote: 'Deducted from upcoming settlements.',
    note: 'Display only — no calculation or payout is changed.',
  },
} as const;

const SPAN = 6;

export async function buildStatementXlsx(input: StatementXlsxInput): Promise<Buffer> {
  const lang = input.lang === 'en' ? 'en' : 'ar';
  const T = LABELS[lang];
  const { statement } = input;

  const wb = new ExcelJS.Workbook();
  wb.creator = 'AttenDo';
  wb.created = new Date();
  const ws = wb.addWorksheet(T.title, {
    views: [{ rightToLeft: lang === 'ar' }],
    pageSetup: { paperSize: 9, orientation: 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
  });

  ws.columns = [
    { key: 'date', width: 14 },
    { key: 'kind', width: 12 },
    { key: 'label', width: 52 },
    { key: 'gross', width: 16 },
    { key: 'impact', width: 18 },
    { key: 'balance', width: 16 },
  ];

  // ── Title block: what this sheet is, whose it is, which month, when made ──
  const headerRowNumber = writeTitleBlock(ws, {
    title: `${T.title} — ${input.monthLabel}`,
    subject: `${T.teacher}: ${input.teacherName}${input.teacherCode ? ` (${input.teacherCode})` : ''}`,
    period: `${T.month}: ${input.monthLabel} · ${input.currency}`,
    generated: `${T.generated}: ${generatedAt()}`,
    lang,
    span: SPAN,
  });

  // ── Header row (frozen above it) ──
  const headRow = ws.getRow(headerRowNumber);
  headRow.values = [T.date, T.kind, T.label, T.gross, T.impact, T.balance];
  styleHeader(ws, headerRowNumber, SPAN);

  // ── Rows: one date format, one money format, real numeric cells ──
  const kindLabel = (k: StatementKind) => T[k] ?? k;
  const firstDataRow = headerRowNumber + 1;
  for (const r of statement.rows) {
    const row = ws.addRow([
      dayValue(cairoDay(r.date)),
      kindLabel(r.kind),
      r.label ?? T.withdraw,
      Number(r.gross ?? 0),
      Number(r.change ?? 0),
      Number(r.balance ?? 0),
    ]);
    row.getCell(3).alignment = { vertical: 'middle', wrapText: true };
  }
  const lastDataRow = ws.rowCount;

  if (lastDataRow >= firstDataRow) {
    styleBody(ws, { fromRow: firstDataRow, toRow: lastDataRow, moneyCols: [4, 5, 6], dateCols: [1], span: SPAN });
  }

  // ── Closing row under the table: the month's net movement and closing balance ──
  const footer = ws.addRow(['', '', T.netMovement, '', Number(netMovement(statement.rows)), Number(statement.totals.closing)]);
  footer.getCell(3).font = { bold: true };
  footer.getCell(5).numFmt = MONEY_FMT;
  footer.getCell(6).numFmt = MONEY_FMT;
  for (const c of [3, 4, 5, 6]) {
    footer.getCell(c).font = { bold: true };
    footer.getCell(c).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: SUMMARY_FILL } };
  }

  // ── Month summary: its own labelled block, values in the amount column ──
  const t = statement.totals;
  writeSummaryBlock(ws, {
    heading: T.summary,
    labelCol: 3,
    valueCol: 4,
    span: SPAN,
    rows: [
      [T.opening, Number(t.opening ?? 0)],
      [T.earned, Number(t.earned ?? 0)],
      [T.teacherShare, Number(t.teacherShare ?? 0)],
      [T.refunds, Number(t.refunds ?? 0)],
      [T.refundsGross, Number(t.refundsGross ?? 0)],
      [T.payouts, Number(t.payouts ?? 0)],
      [T.closing, Number(t.closing ?? 0)],
      [T.feeDue, Number(t.openDebits ?? 0)],
    ],
    boldValues: [6],
    note: `${T.feeDue}: ${T.feeDueNote} · ${T.note}`,
  });

  const buf = await wb.xlsx.writeBuffer();
  return Buffer.from(buf);
}

/**
 * Statement exports (xlsx + pdf) must carry the whole month the server computed —
 * never the filtered view — and stay readable files.
 */
import { describe, expect, test } from 'bun:test';
import ExcelJS from 'exceljs';
import { buildStatementXlsx } from '../statement-xlsx';
import { netMovement } from '../teacher-statement';
import { buildStatementPdf } from '@/lib/pdf/statement';
import type { TeacherStatement } from '../teacher-statement';

const statement: TeacherStatement = {
  month: '2026-12',
  from: '2026-12-01',
  to: '2026-12-31',
  rows: [
    { id: 'r1', kind: 'sale', date: '2026-12-02T09:10:00Z', label: 'دورة ICT — الصف الثالث (ICT-3A)', gross: 400, teacher: 280, change: 280, balance: 1530, status: 'paid' },
    { id: 'r2', kind: 'refund', date: '2026-12-09T16:20:00Z', label: 'دورة ICT — الصف الثالث (ICT-3A)', gross: 400, teacher: -280, change: -280, balance: 1250, status: 'completed' },
    { id: 'r3', kind: 'payout', date: '2026-12-20T10:00:00Z', label: null, gross: 1500, teacher: 0, change: -1500, balance: -250, status: 'completed' },
  ],
  totals: {
    opening: 1250, earned: 280, teacherShare: 0, refunds: -280, refundsGross: 400, payouts: -1500, closing: -250,
    salesCount: 1, refundCount: 1, payoutCount: 1,
    pendingRefunds: 0, heldInWindow: 0, heldNet: 0, openDebits: 96, eligible: -154, payable: -250,
  },
  check: { ok: true, diff: 0, reason: null },
};

const common = {
  statement,
  teacherName: 'أ. محمود رمضان',
  teacherCode: 'T-1042',
  monthLabel: 'ديسمبر 2026',
  currency: 'م.ج',
  lang: 'ar' as const,
};

describe('statement exports', () => {
  test('xlsx has a title block, a frozen header and real numbers, right to left', async () => {
    const buf = await buildStatementXlsx(common);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as unknown as ArrayBuffer);
    const ws = wb.worksheets[0];
    expect(ws.views[0].rightToLeft).toBe(true);
    // The header row stays put while scrolling.
    const view = ws.views[0] as { state?: string; ySplit?: number };
    expect(view.state).toBe('frozen');
    expect(view.ySplit).toBe(5);
    // Title block: what it is, whose it is, which month, when it was generated.
    expect(String(ws.getCell('A1').value)).toContain('كشف حساب شهري');
    expect(String(ws.getCell('A2').value)).toContain('أ. محمود رمضان');
    expect(String(ws.getCell('A3').value)).toContain('ديسمبر 2026');
    expect(String(ws.getCell('A3').value)).toContain('تاريخ الإصدار');
    // header row + 3 data rows, six columns: date, kind, description, amount, effect, balance
    expect(ws.getRow(5).getCell(1).value).toBe('التاريخ');
    expect(ws.getRow(5).getCell(5).value).toBe('الأثر على رصيدك');
    expect(ws.getRow(5).getCell(6).value).toBe('الرصيد');
    expect(ws.getRow(6).getCell(4).value).toBe(400);
    expect(ws.getRow(6).getCell(4).numFmt).toBe('#,##0.00');
    // the date is a real date cell with one format, not a text string
    expect(ws.getRow(6).getCell(1).value instanceof Date).toBe(true);
    expect(ws.getRow(6).getCell(1).numFmt).toBe('dd/mm/yyyy');
    expect(ws.getRow(7).getCell(5).value).toBe(-280);
    // a payout row has no course: it reads سحب
    expect(ws.getRow(8).getCell(3).value).toBe('سحب');
    // closing row: net movement under the effect column, closing balance under the balance column
    expect(ws.getRow(9).getCell(3).value).toBe('صافي حركة الشهر');
    expect(ws.getRow(9).getCell(5).value).toBe(netMovement(statement.rows));
    expect(ws.getRow(9).getCell(6).value).toBe(statement.totals.closing);
    // summary block: its own heading, then the labelled pairs
    expect(ws.getRow(10).getCell(3).value).toBe('ملخص الشهر');
    const labels = [11, 12, 13, 14, 15, 16, 17, 18].map((r) => ws.getRow(r).getCell(3).value);
    expect(labels).toEqual([
      'رصيد افتتاحي', 'حصتك من المبيعات', 'إجمالي حصتي', 'نصيبي من المرتجعات',
      'إجمالي المبلغ المرتجع للطلاب', 'إجمالي التسويات', 'رصيد الإقفال', 'مديونية مستحقة عليك',
    ]);
    expect(ws.getRow(17).getCell(4).value).toBe(-250);
    // the debt line explains itself without the UI around it
    expect(String(ws.getRow(19).getCell(3).value)).toContain('تُخصم من التسويات القادمة');
  });

  test('xlsx totals match the statement totals', async () => {
    const buf = await buildStatementXlsx(common);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as unknown as ArrayBuffer);
    const ws = wb.worksheets[0];
    const values = [11, 12, 13, 14, 15, 16, 17, 18].map((r) => ws.getRow(r).getCell(4).value as number);
    expect(values).toEqual([
      statement.totals.opening,
      statement.totals.earned,
      statement.totals.teacherShare,
      statement.totals.refunds,
      statement.totals.refundsGross,
      statement.totals.payouts,
      statement.totals.closing,
      statement.totals.openDebits,
    ]);
  });

  test('pdf is a real PDF and paginates long months', async () => {
    const short = await buildStatementPdf({ ...common, issuedAt: '2026-12-05T14:00:00Z' });
    expect(new TextDecoder().decode(short.slice(0, 5))).toBe('%PDF-');
    expect(short.length).toBeGreaterThan(5000);

    const many = Array.from({ length: 60 }, (_, i) => ({
      ...statement.rows[0],
      id: `x${i}`,
      date: `2026-12-${String((i % 28) + 1).padStart(2, '0')}T09:00:00Z`,
      label: `دورة تجريبية طويلة الاسم — مستوى ${i + 1} (QA-${i + 1})`,
    }));
    const long = await buildStatementPdf({ ...common, statement: { ...statement, rows: many }, issuedAt: '2026-12-05T14:00:00Z' });
    expect(long.length).toBeGreaterThan(short.length);
    // a 60-row month must not fit on one A4 page
    const { PDFDocument } = await import('pdf-lib');
    const doc = await PDFDocument.load(long);
    expect(doc.getPageCount()).toBeGreaterThan(1);
    const shortDoc = await PDFDocument.load(short);
    expect(shortDoc.getPageCount()).toBe(1);
  });
});

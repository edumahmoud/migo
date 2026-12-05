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
  test('xlsx keeps every row as a real number, right to left', async () => {
    const buf = await buildStatementXlsx(common);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as unknown as ArrayBuffer);
    const ws = wb.worksheets[0];
    expect(ws.views[0].rightToLeft).toBe(true);
    // header row + 3 data rows, six columns: date, kind, description, amount, effect, balance
    expect(ws.getRow(4).getCell(1).value).toBe('التاريخ');
    expect(ws.getRow(4).getCell(5).value).toBe('الأثر على رصيدك');
    expect(ws.getRow(4).getCell(6).value).toBe('الرصيد');
    expect(ws.getRow(5).getCell(4).value).toBe(400);
    expect(ws.getRow(6).getCell(5).value).toBe(-280);
    // a payout row has no course: it reads سحب
    expect(ws.getRow(7).getCell(3).value).toBe('سحب');
    // closing row: net movement under the effect column, closing balance under the balance column
    expect(ws.getRow(8).getCell(3).value).toBe('صافي حركة الشهر');
    expect(ws.getRow(8).getCell(5).value).toBe(netMovement(statement.rows));
    expect(ws.getRow(8).getCell(6).value).toBe(statement.totals.closing);
    // totals block: opening / total sales / total share / total refunds / total payouts / closing / fee due
    const labels = [10, 11, 12, 13, 14, 15, 16].map((r) => ws.getRow(r).getCell(3).value);
    expect(labels).toEqual([
      'رصيد افتتاحي', 'حصتك من المبيعات', 'إجمالي حصتي', 'إجمالي المرتجعات', 'إجمالي التسويات', 'رصيد الإقفال', 'رسوم بوابة مدين بها',
    ]);
    expect(ws.getRow(15).getCell(4).value).toBe(-250);
  });

  test('xlsx totals match the statement totals', async () => {
    const buf = await buildStatementXlsx(common);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as unknown as ArrayBuffer);
    const ws = wb.worksheets[0];
    const values = [10, 11, 12, 13, 14, 15, 16].map((r) => ws.getRow(r).getCell(4).value as number);
    expect(values).toEqual([
      statement.totals.opening,
      statement.totals.earned,
      statement.totals.teacherShare,
      statement.totals.refunds,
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

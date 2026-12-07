import { describe, expect, it } from 'bun:test';
import ExcelJS from 'exceljs';
import { buildExportWorkbook } from '../xlsx-build';
import type { ExportSpec } from '../xlsx-spec';

const spec: ExportSpec = {
  fileName: 'attendance.xlsx',
  title: 'كشف الحضور',
  subject: 'محاضرة تجريبية',
  lang: 'ar',
  sheets: [
    {
      name: 'الحضور',
      headers: ['الطالب', 'المبلغ', 'التاريخ'],
      rows: [
        ['أحمد', 682.5, '2026-12-06'],
        ['منى', 215, '2026-12-07'],
      ],
      moneyCols: [2],
      dateCols: [3],
    },
  ],
};

async function load(specInput: ExportSpec) {
  const buffer = await buildExportWorkbook(specInput);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer as unknown as ArrayBuffer);
  return wb;
}

describe('buildExportWorkbook', () => {
  it('writes the title block on rows 1-3 and the header on row 5', async () => {
    const wb = await load(spec);
    const ws = wb.getWorksheet('الحضور')!;
    expect(ws.getCell('A1').value).toBe('كشف الحضور');
    expect(ws.getCell('A2').value).toBe('محاضرة تجريبية');
    expect(String(ws.getCell('A3').value)).toMatch(/\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}/);
    expect(ws.getCell('A5').value).toBe('الطالب');
    expect(ws.getCell('B5').value).toBe('المبلغ');
  });

  it('freezes the header row', async () => {
    const wb = await load(spec);
    const ws = wb.getWorksheet('الحضور')!;
    const view = ws.views?.[0] as { state?: string; ySplit?: number } | undefined;
    expect(view?.state).toBe('frozen');
    expect(view?.ySplit).toBe(5);
  });

  it('keeps the value and applies the money format', async () => {
    const wb = await load(spec);
    const ws = wb.getWorksheet('الحضور')!;
    expect(ws.getCell('B6').value).toBe(682.5);
    expect(ws.getCell('B6').numFmt).toBe('#,##0.00');
  });

  it('turns a day string into a real date cell', async () => {
    const wb = await load(spec);
    const ws = wb.getWorksheet('الحضور')!;
    expect(ws.getCell('C6').value).toBeInstanceOf(Date);
    expect(ws.getCell('C6').numFmt).toBe('dd/mm/yyyy');
  });

  it('sets a column width for every column', async () => {
    const wb = await load(spec);
    const ws = wb.getWorksheet('الحضور')!;
    expect(ws.getColumn(1).width).toBeGreaterThan(9);
    expect(ws.getColumn(3).width).toBeGreaterThan(9);
  });
});

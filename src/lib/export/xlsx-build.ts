import ExcelJS from 'exceljs';
import { dayValue, generatedAt, styleBody, styleHeader, writeTitleBlock } from '@/lib/finance/xlsx-format';
import type { ExportSpec, SheetSpec } from './xlsx-spec';

const isDay = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value);

function fittedWidth(sheet: SheetSpec, index: number): number {
  const given = sheet.widths?.[index];
  if (given) return given;
  const longest = sheet.rows.reduce((max, row) => {
    const value = row[index];
    return Math.max(max, value === null || value === undefined ? 0 : String(value).length);
  }, (sheet.headers[index] ?? '').length);
  return Math.min(44, Math.max(10, longest + 3));
}

/**
 * Builds the workbook for a spec. Formatting only: every cell keeps the value
 * the browser sent, except a date column, whose 'YYYY-MM-DD' text becomes a
 * real date cell.
 */
export async function buildExportWorkbook(spec: ExportSpec): Promise<Buffer> {
  const lang = spec.lang === 'en' ? 'en' : 'ar';
  const wb = new ExcelJS.Workbook();
  wb.creator = 'AttenDo';

  for (const sheet of spec.sheets) {
    const ws = wb.addWorksheet((sheet.name || 'ورقة').slice(0, 31));
    const span = Math.max(1, sheet.headers.length);
    const headerRow = writeTitleBlock(ws, {
      title: sheet.title ?? spec.title,
      subject: sheet.subject ?? spec.subject ?? '',
      period: sheet.period ?? spec.period ?? '',
      generated: generatedAt(),
      lang,
      span,
    });

    const header = ws.getRow(headerRow);
    sheet.headers.forEach((label, i) => {
      header.getCell(i + 1).value = label;
    });
    styleHeader(ws, headerRow, span);

    const dates = new Set(sheet.dateCols ?? []);
    sheet.rows.forEach((row, r) => {
      const target = ws.getRow(headerRow + 1 + r);
      for (let c = 1; c <= span; c++) {
        const raw = row[c - 1];
        target.getCell(c).value = (dates.has(c) && isDay(raw) ? dayValue(raw) : raw) as ExcelJS.CellValue;
      }
    });

    if (sheet.rows.length > 0) {
      styleBody(ws, {
        fromRow: headerRow + 1,
        toRow: headerRow + sheet.rows.length,
        moneyCols: sheet.moneyCols,
        dateCols: sheet.dateCols,
        span,
      });
    }

    for (let i = 0; i < span; i++) ws.getColumn(i + 1).width = fittedWidth(sheet, i);
  }

  return (await wb.xlsx.writeBuffer()) as unknown as Buffer;
}

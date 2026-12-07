/**
 * One look for every .xlsx the platform produces.
 *
 * The sheets are read by people who did not build them: a title block that says
 * who and which period and when it was generated, a header row that stays put
 * while scrolling, one money format, one date format, real column widths and a
 * thin border so rows do not run together.
 *
 * Formatting only. Nothing here reads or changes a figure.
 */
import type ExcelJS from 'exceljs';

/** Money: two decimals and thousands separators, always. */
export const MONEY_FMT = '#,##0.00';
/** Dates: one shape everywhere (day first, as the app shows them). */
export const DATE_FMT = 'dd/mm/yyyy';

export const HEADER_FILL = 'FF0369A1';
export const HEADER_TEXT = 'FFFFFFFF';
export const BAND_FILL = 'FFF1F5F9';
export const SUMMARY_FILL = 'FFE0F2FE';
export const BORDER_COLOR = 'FFCBD5E1';

/** A 'YYYY-MM-DD' day (Cairo) as a real date cell. */
export function dayValue(day: string): Date {
  return new Date(`${day.slice(0, 10)}T00:00:00Z`);
}

/** The stamp printed in the title block. */
export function generatedAt(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(now.getDate())}/${pad(now.getMonth() + 1)}/${now.getFullYear()} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

export interface TitleBlockInput {
  /** Sheet title, e.g. «كشف حساب شهري». */
  title: string;
  /** Who the sheet is about. */
  subject: string;
  /** The period it covers. */
  period: string;
  /** When it was produced. */
  generated: string;
  lang: 'ar' | 'en';
  /** How many columns the block spans. */
  span: number;
}

/**
 * Writes the three title rows at the top of a sheet and returns the row number
 * the header row should sit on.
 */
export function writeTitleBlock(ws: ExcelJS.Worksheet, input: TitleBlockInput): number {
  const align = input.lang === 'ar' ? 'right' : 'left';
  const lastCol = String.fromCharCode(64 + input.span);
  const merge = (row: number) => ws.mergeCells(`A${row}:${lastCol}${row}`);

  merge(1);
  const title = ws.getCell('A1');
  title.value = input.title;
  title.font = { bold: true, size: 14, color: { argb: HEADER_FILL } };
  title.alignment = { horizontal: align, vertical: 'middle' };
  ws.getRow(1).height = 26;

  merge(2);
  const subject = ws.getCell('A2');
  subject.value = input.subject;
  subject.font = { size: 10, color: { argb: 'FF334155' } };
  subject.alignment = { horizontal: align };

  merge(3);
  const meta = ws.getCell('A3');
  meta.value = input.period ? `${input.period} · ${input.generated}` : input.generated;
  meta.font = { size: 9, color: { argb: 'FF64748B' } };
  meta.alignment = { horizontal: align };

  return 5;
}

/** Header row: dark fill, white bold, centred, frozen above it. */
export function styleHeader(ws: ExcelJS.Worksheet, rowNumber: number, span: number) {
  const row = ws.getRow(rowNumber);
  row.height = 22;
  row.font = { bold: true, color: { argb: HEADER_TEXT } };
  row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: HEADER_FILL } };
  row.alignment = { horizontal: 'center', vertical: 'middle' };
  for (let c = 1; c <= span; c++) {
    row.getCell(c).border = {
      top: { style: 'thin', color: { argb: BORDER_COLOR } },
      left: { style: 'thin', color: { argb: BORDER_COLOR } },
      bottom: { style: 'thin', color: { argb: BORDER_COLOR } },
      right: { style: 'thin', color: { argb: BORDER_COLOR } },
    };
  }
  ws.views = [{ rightToLeft: ws.views?.[0]?.rightToLeft ?? false, state: 'frozen', ySplit: rowNumber }];
}

/** Money / date / thin border for a block of data rows. */
export function styleBody(
  ws: ExcelJS.Worksheet,
  opts: { fromRow: number; toRow: number; moneyCols?: number[]; dateCols?: number[]; span: number; band?: boolean },
) {
  const money = new Set(opts.moneyCols ?? []);
  const dates = new Set(opts.dateCols ?? []);
  for (let r = opts.fromRow; r <= opts.toRow; r++) {
    const row = ws.getRow(r);
    const banded = opts.band !== false && (r - opts.fromRow) % 2 === 1;
    for (let c = 1; c <= opts.span; c++) {
      const cell = row.getCell(c);
      if (money.has(c)) cell.numFmt = MONEY_FMT;
      if (dates.has(c)) cell.numFmt = DATE_FMT;
      cell.border = {
        top: { style: 'hair', color: { argb: BORDER_COLOR } },
        left: { style: 'hair', color: { argb: BORDER_COLOR } },
        bottom: { style: 'hair', color: { argb: BORDER_COLOR } },
        right: { style: 'hair', color: { argb: BORDER_COLOR } },
      };
      if (banded) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BAND_FILL } };
    }
  }
}

/** A labelled summary block: heading row, then label/amount pairs in two columns. */
export function writeSummaryBlock(
  ws: ExcelJS.Worksheet,
  opts: {
    heading: string;
    labelCol: number;
    valueCol: number;
    span: number;
    rows: Array<[string, number]>;
    boldValues?: number[];
    note?: string;
  },
) {
  const headingRow = ws.addRow([]);
  const headingCell = headingRow.getCell(opts.labelCol);
  headingCell.value = opts.heading;
  headingCell.font = { bold: true, size: 11, color: { argb: HEADER_FILL } };
  for (let c = opts.labelCol; c <= opts.valueCol; c++) {
    headingRow.getCell(c).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: SUMMARY_FILL } };
  }

  opts.rows.forEach(([label, value], i) => {
    const row = ws.addRow([]);
    const l = row.getCell(opts.labelCol);
    l.value = label;
    const v = row.getCell(opts.valueCol);
    v.value = value;
    v.numFmt = MONEY_FMT;
    if (opts.boldValues?.includes(i)) {
      l.font = { bold: true };
      v.font = { bold: true };
      l.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: SUMMARY_FILL } };
      v.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: SUMMARY_FILL } };
    }
  });

  if (opts.note) {
    const noteRow = ws.addRow([]);
    const cell = noteRow.getCell(opts.labelCol);
    cell.value = opts.note;
    cell.font = { size: 9, color: { argb: 'FF64748B' } };
  }
}

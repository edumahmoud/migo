/**
 * The same look for the workbooks the browser builds with SheetJS.
 *
 * SheetJS in this project writes plain values: no fills, no borders and no
 * frozen panes (those need the paid build). What it does carry is column
 * widths, number formats and a real cover sheet — so a reader opening the file
 * cold still sees what it is, whose it is, when it was made, and numbers that
 * all read the same way.
 */
import * as XLSX from 'xlsx';

export const MONEY_FMT = '#,##0.00';
export const DATE_FMT = 'dd/mm/yyyy';

/** dd/mm/yyyy hh:mm — the stamp on the cover sheet. */
export function stamp(now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(now.getDate())}/${p(now.getMonth() + 1)}/${now.getFullYear()} ${p(now.getHours())}:${p(now.getMinutes())}`;
}

/**
 * Put a cover sheet first: title, the lines that say what the file holds, and
 * an index of the sheets. The data sheets are untouched.
 */
export function addCoverSheet(
  wb: XLSX.WorkBook,
  opts: { title: string; lines: string[]; index?: boolean },
): void {
  const rows: Array<[string]> = [[opts.title], ...opts.lines.map((l) => [l] as [string])];
  if (opts.index !== false) {
    rows.push(['']);
    rows.push(['الأوراق']);
    for (const name of wb.SheetNames) rows.push([name]);
  }
  const ws = XLSX.utils.aoa_to_sheet(rows);
  ws['!cols'] = [{ wch: 46 }];
  ws['!merges'] = rows.map((_, i) => ({ s: { r: i, c: 0 }, e: { r: i, c: 3 } }));
  const name = 'الغلاف';
  wb.Sheets[name] = ws;
  wb.SheetNames.unshift(name);
}

/**
 * Column widths and one number format per column, applied to the cells that
 * already hold numbers. Nothing is added, moved or recalculated.
 */
/** Widths that fit the text in each column, clamped so nothing is a sliver or a canyon. */
export function autoWidths(ws: XLSX.WorkSheet): number[] {
  if (!ws['!ref']) return [];
  const range = XLSX.utils.decode_range(ws['!ref']);
  const widths: number[] = [];
  for (let c = range.s.c; c <= range.e.c; c++) {
    let widest = 8;
    for (let r = range.s.r; r <= range.e.r; r++) {
      const cell = ws[XLSX.utils.encode_cell({ r, c })] as XLSX.CellObject | undefined;
      if (!cell) continue;
      const text = cell.w ?? (cell.t === 'n' ? (cell.z === MONEY_FMT ? '0,000,000.00' : String(cell.v ?? '')) : String(cell.v ?? ''));
      widest = Math.max(widest, text.length + 2);
    }
    widths.push(Math.min(widest, 44));
  }
  return widths;
}

export function formatSheet(
  ws: XLSX.WorkSheet,
  opts: { widths?: number[]; moneyCols?: number[]; dateCols?: number[] } = {},
): void {
  const widths = opts.widths?.length ? opts.widths : ws['!cols']?.length ? null : autoWidths(ws);
  if (widths?.length) ws['!cols'] = widths.map((wch) => ({ wch }));
  if (!ws['!ref']) return;
  const range = XLSX.utils.decode_range(ws['!ref']);
  const money = new Set(opts.moneyCols ?? []);
  const dates = new Set(opts.dateCols ?? []);
  for (let r = range.s.r; r <= range.e.r; r++) {
    for (let c = range.s.c; c <= range.e.c; c++) {
      const cell = ws[XLSX.utils.encode_cell({ r, c })] as XLSX.CellObject | undefined;
      if (!cell || cell.t !== 'n') continue;
      const col = c + 1;
      if (money.has(col)) cell.z = MONEY_FMT;
      else if (dates.has(col)) cell.z = DATE_FMT;
    }
  }
}

/** Write the workbook so the number formats survive the round trip. */
export function writeWorkbook(wb: XLSX.WorkBook, filename: string): void {
  XLSX.writeFile(wb, filename, { cellStyles: true });
}

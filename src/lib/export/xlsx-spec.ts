/**
 * What a server-built workbook is made of.
 *
 * The browser no longer styles sheets itself: it sends the rows it already has
 * in memory, and the server writes the file with the same title block, frozen
 * header, money and date formats and borders as the teacher statement.
 */
export type Cell = string | number | null;

export interface SheetSpec {
  /** Sheet tab name. */
  name: string;
  /** Title line; falls back to the workbook title. */
  title?: string;
  /** Who the sheet is about. */
  subject?: string;
  /** The period it covers. */
  period?: string;
  headers: string[];
  rows: Cell[][];
  /** 1-based column numbers that hold money. */
  moneyCols?: number[];
  /** 1-based column numbers whose values are 'YYYY-MM-DD'. */
  dateCols?: number[];
  /** Optional explicit widths, one per column. */
  widths?: number[];
}

export interface ExportSpec {
  fileName: string;
  title: string;
  subject?: string;
  period?: string;
  lang?: 'ar' | 'en';
  sheets: SheetSpec[];
}

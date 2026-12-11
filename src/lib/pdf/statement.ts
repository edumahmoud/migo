/**
 * Teacher monthly statement → printable A4 PDF.
 *
 * The teacher can print the statement or send it to someone. The numbers are
 * the ones the server already computed for the whole month (`TeacherStatement`),
 * never the filtered view on screen: this is the same rule the CSV export uses.
 *
 * Arabic: pdf-lib + an embedded Cairo TTF (fontkit shapes it), with the
 * bidi run splitting shared with the receipt generator (`./rtl`). Tables run
 * right to left, headers repeat on every page and every page carries
 * "صفحة X من Y".
 */
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { CAIRO_BOLD_B64, CAIRO_REGULAR_B64 } from './fonts/cairo';
import { MIRROR, splitRuns } from './rtl';
import { cairoDay } from '../finance/statement';
import { netMovement, type StatementKind, type TeacherStatement } from '../finance/teacher-statement';

export type StatementPdfLang = 'ar' | 'en';

export interface StatementPdfInput {
  statement: TeacherStatement;
  /** Teacher's display name, printed in the header. */
  teacherName: string;
  teacherCode?: string | null;
  /** Month already formatted for display, e.g. "ديسمبر 2026". */
  monthLabel: string;
  /** Currency label as the UI shows it ("م.ج" / "EGP"). */
  currency: string;
  lang?: StatementPdfLang;
  issuedAt?: string;
}

const LABELS: Record<StatementPdfLang, Record<string, string>> = {
  ar: {
    title: 'كشف حساب شهري',
    teacher: 'المدرس',
    month: 'الشهر',
    issued: 'تاريخ الإصدار',
    opening: 'رصيد افتتاحي',
    earned: 'حصتك من المبيعات',
    teacherShare: 'إجمالي حصتي',
    refunds: 'نصيبي من المرتجعات',
    refundsGross: 'إجمالي المبلغ المرتجع للطلاب',
    payouts: 'إجمالي التسويات',
    closing: 'رصيد الإقفال',
    available: 'متاح للصرف',
    held: 'رصيد معلق',
    feeDue: 'مديونية مستحقة عليك',
    date: 'التاريخ',
    kind: 'النوع',
    label: 'البيان',
    gross: 'المبلغ',
    share: 'حصتي',
    change: 'التغيير',
    balance: 'الرصيد',
    impact: 'الأثر على رصيدك',
    withdraw: 'سحب',
    netMovement: 'صافي حركة الشهر',
    sale: 'بيع',
    refund: 'مرتجع',
    payout: 'تسوية',
    page: 'صفحة {n} من {total}',
    note: 'عرض فقط — لا يغيّر أي حساب أو استحقاق.',
    pending: 'مرتجعات قيد التنفيذ: {amount} لم تُخفض بعد.',
    mismatch: 'تنبيه: رصيد الإقفال لا يطابق أهلية الصرف بفرق {diff}. أبلغ الدعم قبل طلب أي تسوية.',
    empty: 'لا توجد حركة على الحساب في هذا الشهر.',
    providerRefundRef: 'مرجع المرتجع من المزود:',
    footer: 'تم إنشاء هذا الكشف تلقائياً بواسطة AttenDo.',
  },
  en: {
    title: 'Monthly statement',
    teacher: 'Teacher',
    month: 'Month',
    issued: 'Issued',
    opening: 'Opening balance',
    earned: 'Your share of sales',
    teacherShare: 'Total my share',
    refunds: 'My share of refunds',
    refundsGross: 'Total refunded to students',
    payouts: 'Total payouts',
    closing: 'Closing balance',
    available: 'Available to withdraw',
    held: 'Held balance',
    feeDue: 'You owe (deducted from upcoming settlements)',
    date: 'Date',
    kind: 'Type',
    label: 'Description',
    gross: 'Amount',
    share: 'My share',
    change: 'Change',
    balance: 'Balance',
    impact: 'Effect on your balance',
    withdraw: 'Withdrawal',
    netMovement: 'Net movement this month',
    sale: 'Sale',
    refund: 'Refund',
    payout: 'Payout',
    page: 'Page {n} of {total}',
    note: 'Display only — no calculation or payout is changed.',
    pending: 'Refunds in progress: {amount}, not deducted yet.',
    mismatch: 'Warning: the closing balance does not match payout eligibility by {diff}. Contact support before requesting a payout.',
    empty: 'No movement on the account this month.',
    providerRefundRef: 'Provider refund ref:',
    footer: 'This statement was generated automatically by AttenDo.',
  },
};

const COLOR_SKY = rgb(0.024, 0.412, 0.631);      // sky-700
const COLOR_SKY_SOFT = rgb(0.902, 0.965, 0.996); // sky-50
const COLOR_TEXT = rgb(0.11, 0.13, 0.16);
const COLOR_MUTED = rgb(0.42, 0.45, 0.5);
const COLOR_AMBER = rgb(0.71, 0.45, 0.06); // amber-700
const COLOR_AMBER_SOFT = rgb(1, 0.976, 0.929); // amber-50
const COLOR_BORDER = rgb(0.87, 0.9, 0.93);
const COLOR_ZEBRA = rgb(0.976, 0.988, 1);
const COLOR_EMERALD = rgb(0.02, 0.47, 0.34);
const COLOR_ROSE = rgb(0.7, 0.11, 0.25);
const COLOR_EMERALD_SOFT = rgb(0.937, 0.988, 0.953); // emerald-50
const COLOR_ROSE_SOFT = rgb(0.996, 0.945, 0.949);    // rose-50
const WHITE = rgb(1, 1, 1);

const PAGE_W = 595.28;   // A4 portrait, points
const PAGE_H = 841.89;
const M = 40;
const CW = PAGE_W - M * 2;
const FOOTER_H = 34;

interface Col { key: 'date' | 'label' | 'gross' | 'impact' | 'balance'; w: number }

export async function buildStatementPdf(input: StatementPdfInput): Promise<Uint8Array> {
  const lang: StatementPdfLang = input.lang === 'en' ? 'en' : 'ar';
  const rtl = lang === 'ar';
  const T = LABELS[lang];
  const { statement } = input;
  const money = (v: number) =>
    `${Number(v || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${input.currency}`;

  const pdfDoc = await PDFDocument.create();
  pdfDoc.registerFontkit(fontkit);
  pdfDoc.setTitle(`${T.title} — ${input.monthLabel}`);
  pdfDoc.setAuthor('AttenDo');
  pdfDoc.setSubject(T.title);
  pdfDoc.setProducer('AttenDo PDF Generator');
  pdfDoc.setCreator('AttenDo');

  const helv = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const helvBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const latinOk = new Set(helv.getCharacterSet());
  const arabicCache: { regular?: PDFFont; bold?: PDFFont } = {};
  const getArabic = async (bold: boolean): Promise<PDFFont> => {
    const key = bold ? 'bold' : 'regular';
    if (!arabicCache[key]) {
      arabicCache[key] = await pdfDoc.embedFont(
        Buffer.from(bold ? CAIRO_BOLD_B64 : CAIRO_REGULAR_B64, 'base64'),
        { subset: true },
      );
    }
    return arabicCache[key]!;
  };

  type Piece = { text: string; font: PDFFont };
  const prepared = async (text: string, bold: boolean): Promise<Piece[]> => {
    const raw = (text ?? '').replace(/\s+/g, ' ').trim();
    const runs = splitRuns(raw.length > 0 ? raw : '-', rtl);
    const groups: Piece[][] = [];
    for (const r of runs) {
      const out: Piece[] = [];
      groups.push(out);
      if (r.neutral) {
        out.push({ text: r.text, font: await getArabic(bold) });
      } else if (r.arabic || rtl) {
        const f = await getArabic(bold);
        if (r.arabic) {
          out.push({ text: Array.from(r.text).map((c) => MIRROR[c] ?? c).join(''), font: f });
        } else {
          // Numbers and Latin inside an Arabic line: one token at a time, so fontkit
          // never reorders a number group ("-1,500.00").
          r.text.split(/( |\+)/).filter((t) => t !== '').forEach((t) => out.push({ text: t, font: f }));
        }
      } else {
        const t = Array.from(r.text).filter((c) => latinOk.has(c.codePointAt(0)!) || c === ' ').join('');
        if (t) out.push({ text: t, font: bold ? helvBold : helv });
      }
    }
    const flat = (rtl ? groups.reverse() : groups).flat();
    if (flat.length === 0) flat.push({ text: '-', font: bold ? helvBold : helv });
    return flat;
  };
  const widthOf = (parts: Piece[], size: number) =>
    parts.reduce((w, p) => w + p.font.widthOfTextAtSize(p.text, size), 0);

  /** Draw one line inside the box [x, x+boxW], aligned to the reading start (right in RTL) by default. */
  const line = async (
    page: PDFPage,
    text: string,
    opts: { x: number; y: number; boxW: number; size: number; bold?: boolean; color?: ReturnType<typeof rgb>; align?: 'start' | 'end' | 'center' },
  ) => {
    const parts = await prepared(text, opts.bold ?? false);
    const total = widthOf(parts, opts.size);
    const align = opts.align ?? 'start';
    let cx = align === 'center'
      ? opts.x + (opts.boxW - total) / 2
      : (align === 'start') === rtl
        ? opts.x + opts.boxW - total
        : opts.x;
    for (const p of parts) {
      page.drawText(p.text, { x: cx, y: opts.y, size: opts.size, font: p.font, color: opts.color ?? COLOR_TEXT });
      cx += p.font.widthOfTextAtSize(p.text, opts.size);
    }
  };

  const wrap = async (text: string, size: number, bold: boolean, maxW: number): Promise<string[]> => {
    const fits = async (t: string) => widthOf(await prepared(t, bold), size) <= maxW;
    const words = (text ?? '').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
    if (words.length === 0) return ['-'];
    const lines: string[] = [];
    let cur = '';
    for (const w of words) {
      const trial = cur ? `${cur} ${w}` : w;
      if (await fits(trial)) { cur = trial; continue; }
      if (cur) { lines.push(cur); cur = ''; }
      if (await fits(w)) { cur = w; continue; }
      let piece = '';
      for (const ch of Array.from(w)) {
        if (await fits(piece + ch)) piece += ch;
        else { lines.push(piece); piece = ch; }
      }
      cur = piece;
    }
    if (cur) lines.push(cur);
    return lines;
  };

  const pages: PDFPage[] = [];
  let page!: PDFPage;
  let y = 0;

  const headerBand = async (first: boolean) => {
    const h = first ? 86 : 58;
    page.drawRectangle({ x: 0, y: PAGE_H - h, width: PAGE_W, height: h, color: COLOR_SKY });
    const wordmark = await getArabic(true);
    page.drawText('AttenDo', { x: M, y: PAGE_H - (first ? 34 : 26), size: first ? 20 : 15, font: wordmark, color: WHITE });
    await line(page, T.title, { x: M, y: PAGE_H - (first ? 56 : 46), boxW: CW, size: first ? 15 : 11, bold: true, color: WHITE });
    if (first) {
      const who = input.teacherCode ? `${input.teacherName} (${input.teacherCode})` : input.teacherName;
      await line(page, who, { x: M, y: PAGE_H - 74, boxW: CW, size: 9, color: WHITE });
    }
    // meta line under the band
    const metaY = PAGE_H - h - 14;
    const issued = new Date(input.issuedAt ?? Date.now()).toLocaleString('en-GB', {
      timeZone: 'Africa/Cairo', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
    });
    await line(page, `${T.month}: ${input.monthLabel}`, { x: M + CW / 2, y: metaY, boxW: CW / 2, size: 8.5, color: COLOR_MUTED });
    await line(page, `${T.issued}: ${issued}`, { x: M, y: metaY, boxW: CW / 2, size: 8.5, color: COLOR_MUTED, align: 'end' });
    y = metaY - 16;
  };

  const newPage = async (first = false) => {
    page = pdfDoc.addPage([PAGE_W, PAGE_H]);
    pages.push(page);
    await headerBand(first);
  };

  const figures = async () => {
    const t = statement.totals;
    const cells: Array<{
      label: string; value: number; accent?: ReturnType<typeof rgb>; strong?: boolean; soft?: ReturnType<typeof rgb>;
    }> = [
      { label: T.opening, value: t.opening },
      { label: T.earned, value: t.earned, accent: COLOR_EMERALD },
      { label: T.teacherShare, value: t.teacherShare, accent: COLOR_SKY },
      { label: T.refunds, value: t.refunds, accent: COLOR_ROSE },
      { label: T.refundsGross, value: t.refundsGross ?? 0, accent: COLOR_ROSE },
      { label: T.payouts, value: t.payouts },
      { label: T.feeDue, value: t.openDebits, accent: t.openDebits > 0 ? COLOR_ROSE : COLOR_MUTED },
      { label: T.closing, value: t.closing, strong: true },
      { label: T.available, value: Math.max(0, t.payable), accent: COLOR_EMERALD, soft: COLOR_EMERALD_SOFT },
      {
        // Gross held, not net of a debt: the teacher sees what he just earned.
        label: T.held, value: t.heldInWindow,
        accent: t.heldInWindow > 0 ? COLOR_AMBER : COLOR_MUTED,
        soft: t.heldInWindow > 0 ? COLOR_AMBER_SOFT : undefined,
      },
    ];
    const gap = 8;
    const perRow = 3;
    const cw = (CW - gap * (perRow - 1)) / perRow;
    const ch = 42;
    for (let i = 0; i < cells.length; i += perRow) {
      const rowY = y - ch;
      for (let j = 0; j < perRow; j++) {
        const cell = cells[i + j];
        if (!cell) continue;
        const cx = M + j * (cw + gap);
        page.drawRectangle({
          x: cx, y: rowY, width: cw, height: ch,
          color: cell.soft ?? (cell.strong ? COLOR_SKY_SOFT : WHITE),
          borderColor: cell.soft ? COLOR_EMERALD : COLOR_BORDER, borderWidth: cell.strong || cell.soft ? 1.2 : 0.6,
        });
        await line(page, cell.label, { x: cx + 8, y: rowY + ch - 14, boxW: cw - 16, size: 7.5, color: COLOR_MUTED });
        await line(page, money(cell.value), {
          x: cx + 8, y: rowY + 10, boxW: cw - 16, size: cell.strong ? 12 : 10.5,
          bold: true, color: cell.accent ?? COLOR_TEXT,
        });
      }
      y = rowY - gap;
    }

  };

  // Four money columns and the description take the full width: the description
  // grows by whatever the fixed columns do not use.
  const cols: Col[] = [
    { key: 'date', w: 54 },
    { key: 'label', w: CW - (54 + 60 + 66 + 62) },
    { key: 'gross', w: 60 },
    { key: 'impact', w: 66 },
    { key: 'balance', w: 62 },
  ];
  // Columns run right to left: the first column sits at the right edge.
  const colX = (index: number) => {
    let right = M + CW;
    for (let i = 0; i < index; i++) right -= cols[i].w;
    return { x: right - cols[index].w, w: cols[index].w };
  };

  const tableHead = async () => {
    const h = 22;
    page.drawRectangle({ x: M, y: y - h, width: CW, height: h, color: COLOR_SKY });
    const keys = [T.date, T.label, T.gross, T.impact, T.balance];
    for (let i = 0; i < cols.length; i++) {
      const { x, w } = colX(i);
      await line(page, keys[i], {
        x: x + 4, y: y - h + 7, boxW: w - 8, size: 8, bold: true, color: WHITE,
        align: cols[i].key === 'date' ? 'center' : 'start',
      });
    }
    y -= h;
  };

  const kindColor = (k: StatementKind) => (k === 'sale' ? COLOR_EMERALD : k === 'refund' ? COLOR_ROSE : COLOR_SKY);
  const kindLabel = (k: StatementKind) => T[k] ?? k;

  /** "دورة ICT — الصف الثالث (ICT-3A)" → name + the code in brackets. */
  const splitLabel = (label: string): { name: string; code: string | null } => {
    const m = label.match(/^(.*?)\s*\(([^()]{1,24})\)\s*$/);
    return m ? { name: m[1].trim(), code: m[2].trim() } : { name: label, code: null };
  };
  const badgeBg = (k: StatementKind) =>
    k === 'sale' ? COLOR_EMERALD_SOFT : k === 'refund' ? COLOR_ROSE_SOFT : COLOR_SKY_SOFT;

  const row = async (r: TeacherStatement['rows'][number], zebra: boolean) => {
    const { name, code } = r.label ? splitLabel(r.label) : { name: T.withdraw, code: null };
    const badgeText = kindLabel(r.kind);
    const badgeW = widthOf(await prepared(badgeText, true), 6.5) + 11;
    const labelW = cols[1].w - badgeW - 16;
    const labelLines = await wrap(name, 8, false, labelW);
    const refundRefLine = r.kind === 'refund' && r.refund_ref ? `${T.providerRefundRef} ${r.refund_ref}` : null;
    const h = Math.max(22, labelLines.length * 10 + (code ? 9 : 0) + (refundRefLine ? 9 : 0) + 12);
    if (y - h < M + FOOTER_H) {
      await newPage(false);
      await tableHead();
    }
    if (zebra) page.drawRectangle({ x: M, y: y - h, width: CW, height: h, color: COLOR_ZEBRA });
    page.drawLine({ start: { x: M, y: y - h }, end: { x: M + CW, y: y - h }, thickness: 0.4, color: COLOR_BORDER });

    const cells: Array<{ i: number; text: string; color?: ReturnType<typeof rgb>; align?: 'start' | 'center'; bold?: boolean }> = [
      { i: 0, text: cairoDay(r.date).slice(0, 10), align: 'center' },
      { i: 2, text: money(r.gross), color: COLOR_MUTED },
      { i: 3, text: `${r.change >= 0 ? '+' : ''}${money(r.change)}`, color: r.change >= 0 ? COLOR_EMERALD : COLOR_ROSE, bold: true },
      { i: 4, text: money(r.balance) },
    ];
    for (const c of cells) {
      const { x, w } = colX(c.i);
      await line(page, c.text, {
        x: x + 4, y: y - 12, boxW: w - 8, size: 8, bold: c.bold, color: c.color ?? COLOR_TEXT, align: c.align ?? 'start',
      });
    }

    // Description cell: the type chip sits at the right edge of the first line, the
    // course name next to it, and the course code on its own small line below.
    const lab = colX(1);
    const chipX = lab.x + lab.w - badgeW - 5;
    page.drawRectangle({ x: chipX, y: y - 15, width: badgeW, height: 11, color: badgeBg(r.kind) });
    await line(page, badgeText, {
      x: chipX, y: y - 13, boxW: badgeW, size: 6.5, bold: true, color: kindColor(r.kind), align: 'center',
    });
    let ly = y - 12;
    for (const l of labelLines) {
      await line(page, l, { x: lab.x + 5, y: ly, boxW: labelW, size: 8 });
      ly -= 10;
    }
    if (code) await line(page, code, { x: lab.x + 5, y: ly + 1, boxW: labelW, size: 6.5, color: COLOR_MUTED });
    if (refundRefLine) {
      if (code) ly -= 9;
      await line(page, refundRefLine, { x: lab.x + 5, y: ly + 1, boxW: labelW, size: 6.5, color: COLOR_MUTED });
    }
    y -= h;
  };

  await newPage(true);
  await figures();

  y -= 12;
  if (statement.rows.length === 0) {
    await line(page, T.empty, { x: M, y: y - 12, boxW: CW, size: 9, color: COLOR_MUTED });
    y -= 26;
  } else {
    await tableHead();
    for (let i = 0; i < statement.rows.length; i++) await row(statement.rows[i], i % 2 === 1);
  }

  // Closing row under the table: the month's net movement and the closing balance,
  // tinted and bold so it reads as a total and not as another movement.
  {
    const h = 24;
    if (y - h < M + FOOTER_H) {
      await newPage(false);
      await tableHead();
    }
    page.drawRectangle({ x: M, y: y - h, width: CW, height: h, color: COLOR_SKY_SOFT });
    page.drawLine({ start: { x: M, y: y - h }, end: { x: M + CW, y: y - h }, thickness: 0.8, color: COLOR_SKY });
    const labelCell = colX(1);
    await line(page, T.netMovement, { x: labelCell.x + 5, y: y - h + 8, boxW: labelCell.w - 10, size: 8.5, bold: true, color: COLOR_SKY });
    const movement = netMovement(statement.rows);
    const impactCell = colX(3);
    await line(page, money(movement), {
      x: impactCell.x + 4, y: y - h + 8, boxW: impactCell.w - 8, size: 8.5, bold: true,
      color: movement < 0 ? COLOR_ROSE : COLOR_EMERALD,
    });
    const balanceCell = colX(4);
    await line(page, money(statement.totals.closing), {
      x: balanceCell.x + 4, y: y - h + 8, boxW: balanceCell.w - 8, size: 8.5, bold: true, color: COLOR_SKY,
    });
    y -= h;
  }

  // Memos + warning under the table.
  // One line, and only when it is true: refunds still in flight. The gateway fee and
  // the closing balance already have their own figures in the box above.
  const notes: string[] = [];
  if (statement.totals.pendingRefunds > 0) notes.push(T.pending.replace('{amount}', money(statement.totals.pendingRefunds)));
  if (!statement.check.ok) notes.push(T.mismatch.replace('{diff}', money(statement.check.diff)));
  if (notes.length > 0) {
    y -= 10;
    for (const n of notes) {
      const lines = await wrap(n, 7.5, false, CW);
      if (y - lines.length * 10 < M + FOOTER_H) await newPage(false);
      for (const l of lines) {
        y -= 10;
        await line(page, l, { x: M, y, boxW: CW, size: 7.5, color: COLOR_MUTED });
      }
    }
  }

  // Footers last: the page count is only known now.
  const total = pages.length;
  for (let idx = 0; idx < pages.length; idx++) {
    const p = pages[idx];
    const fy = M + 10;
    p.drawLine({ start: { x: M, y: fy + 10 }, end: { x: M + CW, y: fy + 10 }, thickness: 0.4, color: COLOR_BORDER });
    await line(p, T.footer, { x: M, y: fy, boxW: CW * 0.6, size: 6.5, color: COLOR_MUTED });
    await line(p, T.page.replace('{n}', String(idx + 1)).replace('{total}', String(total)), {
      x: M + CW * 0.6, y: fy, boxW: CW * 0.4, size: 6.5, color: COLOR_MUTED, align: 'end',
    });
  }

  return pdfDoc.save();
}

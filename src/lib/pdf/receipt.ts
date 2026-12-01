/**
 * PDF Receipt Generator — G5
 *
 * Generates PDF receipts for:
 *   - Student order receipts (after a successful payment)
 *   - Teacher payout receipts (after a settlement/payout completes)
 *   - Admin financial transaction receipts (one per ledger row)
 *
 * Uses pdf-lib — pure JS, no native dependencies, runs in the Vercel
 * serverless environment.
 *
 * Layout: simple, A4 portrait, with:
 *   - Header (platform name + "إيصال دفع" or "إيصال تسوية")
 *   - Receipt metadata (receipt ID, date, transaction code)
 *   - Parties (payer + payee)
 *   - Line items (one row per ledger entry covered by this receipt)
 *   - Totals (gross, platform share, teacher share)
 *   - Footer (signature line + small print)
 *
 * RTL: the receipts are Arabic-first. pdf-lib doesn't ship with an
 * Arabic-shaped font, so we fall back to Helvetica + Latin digits.
 * The Arabic strings are still rendered (just left-to-right for the
 * line content). For a fully-shaped RTL PDF, swap the font to a
 * Noto Sans Arabic TTF (not bundled here to keep the package small).
 */

import {
  PDFDocument, StandardFonts, rgb, type PDFFont,
  pushGraphicsState, popGraphicsState, moveTo, appendBezierCurve, closePath, clip, endPath,
} from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { NOTO_ARABIC_BOLD_B64, NOTO_ARABIC_REGULAR_B64 } from './fonts/noto-arabic';

// ─── Color palette ───
const COLOR_PRIMARY = rgb(0.13, 0.40, 0.96);    // sky-600
const COLOR_SECONDARY = rgb(0.05, 0.61, 0.34); // emerald-700
const COLOR_TEXT = rgb(0.10, 0.10, 0.10);
const COLOR_MUTED = rgb(0.45, 0.45, 0.45);
const COLOR_BORDER = rgb(0.85, 0.85, 0.85);

export interface ReceiptLineItem {
  description: string;
  amount: number;
}

export interface ReceiptLogo {
  bytes: Uint8Array;
  kind: 'png' | 'jpg';
}

export interface ReceiptData {
  /** Institution logo (institution_settings.logo_url at the time the receipt is issued). Optional. */
  logo?: ReceiptLogo | null;
  // ── Receipt metadata ──
  receiptType: 'student_payment' | 'teacher_payout' | 'admin_transaction';
  receiptId: string;          // Internal UUID or short code
  transactionCode: string;     // Paymob transaction id (only when a payment was made) or a TX-YYYYMMDD-XXXX settlement code; '-' when none
  status?: 'paid' | 'settled'; // shown in the header block
  /** Student receipts show only the total (no platform/teacher split). */
  totalOnly?: boolean;
  lang?: ReceiptLang;          // 'ar' (default app language) or 'en'
  orderId?: string;            // Paymob order id (exists even when the payment failed)
  issuedAt: string;           // ISO timestamp
  currency: string;            // 'EGP'

  // ── Parties ──
  payer: { name: string; email?: string; phone?: string; id?: string };
  payee: { name: string; email?: string; id?: string };

  // ── Line items ──
  lineItems: ReceiptLineItem[];

  // ── Totals (already calculated) ──
  grossAmount: number;
  platformShare: number;
  teacherShare: number;

  // ── Optional notes ──
  notes?: string;
}

export type ReceiptLang = 'ar' | 'en';

/** Receipt language from `?lang=ar|en` (the account's current UI language). Defaults to the app default, Arabic. */
export function parseReceiptLang(url: string): ReceiptLang {
  try {
    return new URL(url).searchParams.get('lang') === 'en' ? 'en' : 'ar';
  } catch {
    return 'ar';
  }
}

const LABELS: Record<ReceiptLang, Record<string, string>> = {
  en: {
    student_payment: 'Payment Receipt — Student',
    teacher_payout: 'Payout Receipt — Teacher',
    admin_transaction: 'Transaction Receipt — Admin',
    phone: 'Phone',
    date: 'Date', txId: 'Transaction ID', orderId: 'Order ID', status: 'Status',
    paid: 'Paid', settled: 'Paid (settled)',
    payer: 'Payer', payee: 'Payee', description: 'Description', amount: 'Amount',
    total: 'Total', gross: 'Gross amount', platform: 'Platform share', teacher: 'Teacher share', notes: 'Notes:',
    footer1: 'This receipt was generated automatically by AttenDo.',
    footer2: 'For questions, contact support@attendo.local',
  },
  ar: {
    student_payment: 'إيصال دفع - الطالب',
    teacher_payout: 'إيصال تسوية - المعلم',
    admin_transaction: 'إيصال معاملة - الإدارة',
    phone: 'رقم الهاتف',
    date: 'التاريخ', txId: 'رقم العملية', orderId: 'رقم الطلب', status: 'الحالة',
    paid: 'مدفوع', settled: 'مدفوع (تمت التسوية)',
    payer: 'الدافع', payee: 'المستفيد', description: 'الوصف', amount: 'المبلغ',
    total: 'الإجمالي', gross: 'المبلغ الإجمالي', platform: 'حصة المنصة', teacher: 'حصة المعلم', notes: 'ملاحظات:',
    footer1: 'تم إنشاء هذا الإيصال تلقائياً بواسطة AttenDo.',
    footer2: 'للاستفسار تواصل معنا على support@attendo.local',
  },
};

// ── Minimal bidi: split a string into Arabic and Latin runs ──
const isArabicChar = (c: string) => /[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/.test(c);
const isLatinChar = (c: string) => /[A-Za-z0-9]/.test(c);
const MIRROR: Record<string, string> = { '(': ')', ')': '(' };

interface Run { text: string; arabic: boolean }

function splitRuns(text: string, baseRtl: boolean): Run[] {
  const chars = Array.from(text);
  const cls = chars.map((c, i) => (isArabicChar(c) ? 'A' : isLatinChar(c) || (c === '+' && /[0-9]/.test(chars[i + 1] ?? '')) ? 'L' : 'N'));
  for (let i = 0; i < chars.length; i++) {
    if (cls[i] !== 'N') continue;
    let j = i;
    while (j < chars.length && cls[j] === 'N') j++;
    const prev = i > 0 ? cls[i - 1] : null;
    const next = j < chars.length ? cls[j] : null;
    const fill = prev && next && prev === next ? prev : baseRtl ? 'A' : 'L';
    for (let k = i; k < j; k++) cls[k] = fill;
    i = j - 1;
  }
  const runs: Run[] = [];
  chars.forEach((c, i) => {
    const arabic = cls[i] === 'A';
    const last = runs[runs.length - 1];
    if (last && last.arabic === arabic) last.text += c;
    else runs.push({ text: c, arabic });
  });
  return runs;
}

/**
 * Build a PDF receipt. Returns a Uint8Array of the PDF bytes.
 * `data.lang` ('ar' | 'en') picks labels, direction and alignment. Arabic text uses an embedded
 * Noto Sans Arabic (shaped by fontkit); Latin text and numbers stay left-to-right inside Arabic lines.
 */
export async function buildReceiptPdf(data: ReceiptData): Promise<Uint8Array> {
  const lang: ReceiptLang = data.lang === 'en' ? 'en' : 'ar';
  const rtl = lang === 'ar';
  const T = LABELS[lang];

  const pdfDoc = await PDFDocument.create();
  pdfDoc.registerFontkit(fontkit);
  pdfDoc.setTitle(`AttenDo Receipt ${data.receiptId.slice(0, 18)}`);
  pdfDoc.setAuthor('AttenDo');
  pdfDoc.setSubject(LABELS.en[data.receiptType]);
  pdfDoc.setKeywords(['attendo', 'receipt', data.receiptType]);
  pdfDoc.setProducer('AttenDo PDF Generator');
  pdfDoc.setCreator('AttenDo');

  const helv = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const helvBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const latinOk = new Set(helv.getCharacterSet());
  const arabicFonts: { regular?: PDFFont; bold?: PDFFont } = {};
  const getArabic = async (bold: boolean): Promise<PDFFont> => {
    const key = bold ? 'bold' : 'regular';
    if (!arabicFonts[key]) {
      arabicFonts[key] = await pdfDoc.embedFont(
        Buffer.from(bold ? NOTO_ARABIC_BOLD_B64 : NOTO_ARABIC_REGULAR_B64, 'base64'),
        { subset: true },
      );
    }
    return arabicFonts[key]!;
  };
  // In Arabic receipts everything (Latin too) uses Noto so the lines look uniform; in English
  // receipts Helvetica is kept and Noto is only used for Arabic runs (e.g. Arabic course names).
  type Style = { size: number; bold?: boolean; color: ReturnType<typeof rgb> };
  const prepared = async (text: string, bold: boolean) => {
    const raw = (text ?? '').replace(/\s+/g, ' ').trim();
    const baseText = raw.length > 0 ? raw : '-';
    const runs = splitRuns(baseText, rtl);
    type Piece = { text: string; font: PDFFont };
    const groups: Piece[][] = [];
    let out: Piece[] = [];
    for (const r of runs) {
      out = [];
      groups.push(out);
      if (r.arabic) {
        const f = await getArabic(bold);
        const chars = Array.from(r.text);
        const text = chars.map((c) => MIRROR[c] ?? c).join("");
        out.push({ text, font: f });
      } else if (rtl) {
        // Draw each space-separated token on its own: fontkit may reverse number groups when a
        // run has no letters (e.g. "+20 100 000 0000").
        const f = await getArabic(bold);
        r.text.split(/( |\+)/).filter((t) => t !== '').forEach((t) => out.push({ text: t, font: f }));
      } else {
        const t = Array.from(r.text).filter((c) => latinOk.has(c.codePointAt(0)!) || c === ' ').join('');
        if (t) out.push({ text: t, font: bold ? helvBold : helv });
      }
    }
    const ordered = rtl ? groups.reverse() : groups;
    const flat = ordered.flat();
    if (flat.length === 0) flat.push({ text: '-', font: bold ? helvBold : helv });
    return flat;
  };

  let page = pdfDoc.addPage([595.28, 841.89]); // A4 portrait in points
  const { width, height } = page.getSize();
  const margin = 50;

  /**
   * Draws text anchored at x. side 'start' = the reading-start edge (left for English, right for
   * Arabic); 'end' = the opposite edge. Returns nothing; y is the baseline.
   */
  const draw = async (text: string, anchorX: number, y: number, st: Style, side: 'start' | 'end' = 'start') => {
    const parts = await prepared(text, !!st.bold);
    const total = parts.reduce((w, p) => w + p.font.widthOfTextAtSize(p.text, st.size), 0);
    const alignLeft = (side === 'start') !== rtl;
    let cx = alignLeft ? anchorX : anchorX - total;
    for (const p of parts) {
      page.drawText(p.text, { x: cx, y, size: st.size, font: p.font, color: st.color });
      cx += p.font.widthOfTextAtSize(p.text, st.size);
    }
  };
  // Logical offset from the start edge -> absolute x for 'start' anchoring.
  const sx = (offset: number) => (rtl ? width - margin - offset : margin + offset);
  const ex = rtl ? margin : width - margin; // end edge

  let y = height - margin;

  // ── Header band ──
  page.drawRectangle({ x: 0, y: height - 80, width, height: 80, color: COLOR_PRIMARY });
  // Logo (round) + "AttenDo" always sit at the top-left, in Arabic and English receipts alike.
  let brandX = margin;
  if (data.logo) {
    try {
      const img = data.logo.kind === 'png' ? await pdfDoc.embedPng(data.logo.bytes) : await pdfDoc.embedJpg(data.logo.bytes);
      const d = 52;
      const r = d / 2;
      const cx = margin + r;
      const cy = height - 40;
      page.drawCircle({ x: cx, y: cy, size: r, color: rgb(1, 1, 1) });
      const scale = Math.min(d / img.width, d / img.height);
      const w = img.width * scale;
      const h = img.height * scale;
      // Clip the image to the circle.
      const k = 0.5522847498 * r;
      page.pushOperators(
        pushGraphicsState(),
        moveTo(cx + r, cy),
        appendBezierCurve(cx + r, cy + k, cx + k, cy + r, cx, cy + r),
        appendBezierCurve(cx - k, cy + r, cx - r, cy + k, cx - r, cy),
        appendBezierCurve(cx - r, cy - k, cx - k, cy - r, cx, cy - r),
        appendBezierCurve(cx + k, cy - r, cx + r, cy - k, cx + r, cy),
        closePath(),
        clip(),
        endPath(),
      );
      page.drawImage(img, { x: cx - w / 2, y: cy - h / 2, width: w, height: h });
      page.pushOperators(popGraphicsState());
      brandX = margin + d + 14;
    } catch {
      // unreadable logo: fall back to text-only header
    }
  }
  page.drawText('AttenDo', { x: brandX, y: height - 48, size: 24, font: helvBold, color: rgb(1, 1, 1) });

  y = height - 120;

  // ── Receipt title ──
  await draw(T[data.receiptType], sx(0), y, { size: 18, bold: true, color: COLOR_PRIMARY });
  y -= 28;

  // ── Receipt metadata ──
  const drawMeta = async (label: string, value: string, offset: number) => {
    await draw(label, sx(offset), y, { size: 8, color: COLOR_MUTED });
    await draw(value, sx(offset), y - 12, { size: 10, bold: true, color: COLOR_TEXT });
  };

  y -= 8;
  await drawMeta(T.date, new Date(data.issuedAt).toLocaleString('en-GB'), 0);
  await drawMeta(T.txId, data.transactionCode, 180);
  if (data.orderId) await drawMeta(T.orderId, data.orderId, 360);
  if (data.status) {
    y -= 30;
    await drawMeta(T.status, T[data.status] ?? data.status, 0);
  }
  y -= 30;

  // ── Parties ──
  page.drawLine({ start: { x: margin, y }, end: { x: width - margin, y }, thickness: 0.5, color: COLOR_BORDER });
  y -= 18;

  const half = (width - 2 * margin) / 2;
  for (const [i, who, label] of [[0, data.payer, T.payer], [half, data.payee, T.payee]] as const) {
    await draw(label, sx(i), y, { size: 8, color: COLOR_MUTED });
    await draw(who.name, sx(i), y - 12, { size: 11, bold: true, color: COLOR_TEXT });
    if (who.email) await draw(who.email, sx(i), y - 26, { size: 9, color: COLOR_MUTED });
    if ('phone' in who && who.phone !== undefined) await draw(`${T.phone}: ${who.phone || '-'}`, sx(i), y - 40, { size: 9, color: COLOR_MUTED });
  }
  y -= data.payer.phone !== undefined ? 64 : 50;

  // ── Line items table ──
  page.drawLine({ start: { x: margin, y }, end: { x: width - margin, y }, thickness: 0.5, color: COLOR_BORDER });
  y -= 20;

  await draw(T.description, sx(0), y, { size: 9, bold: true, color: COLOR_MUTED });
  await draw(`${T.amount} (${data.currency})`, ex, y, { size: 9, bold: true, color: COLOR_MUTED }, 'end');
  y -= 18;

  for (const item of data.lineItems) {
    if (y < 200) {
      page = pdfDoc.addPage([595.28, 841.89]);
      y = 841.89 - margin;
    }
    const rawDesc = (item.description ?? '').trim();
    const desc = rawDesc.length > 70 ? rawDesc.slice(0, 67) + '...' : rawDesc;
    await draw(desc, sx(0), y, { size: 10, color: COLOR_TEXT });
    await draw(item.amount.toFixed(2), ex, y, { size: 10, bold: true, color: COLOR_TEXT }, 'end');
    y -= 18;
  }

  y -= 10;
  page.drawLine({ start: { x: margin, y }, end: { x: width - margin, y }, thickness: 0.5, color: COLOR_BORDER });
  y -= 22;

  // ── Totals ──
  const drawTotal = async (label: string, value: number, color: ReturnType<typeof rgb>, bold = false) => {
    await draw(label, sx(0), y, { size: 11, bold, color: COLOR_TEXT });
    await draw(`${value.toFixed(2)} ${data.currency}`, ex, y, { size: 11, bold, color }, 'end');
    y -= 22;
  };

  if (data.totalOnly) {
    await drawTotal(T.total, data.grossAmount, COLOR_SECONDARY, true);
  } else {
    await drawTotal(T.gross, data.grossAmount, COLOR_TEXT);
    await drawTotal(T.platform, data.platformShare, COLOR_PRIMARY);
    await drawTotal(T.teacher, data.teacherShare, COLOR_SECONDARY, true);
  }

  y -= 12;
  page.drawLine({ start: { x: margin, y }, end: { x: width - margin, y }, thickness: 1, color: COLOR_SECONDARY });

  // ── Notes (optional) ──
  if (data.notes) {
    y -= 30;
    await draw(T.notes, sx(0), y, { size: 9, bold: true, color: COLOR_MUTED });
    y -= 14;
    const noteText = data.notes.length > 200 ? data.notes.slice(0, 197) + '...' : data.notes;
    await draw(noteText, sx(0), y, { size: 9, color: COLOR_MUTED });
  }

  // ── Footer ──
  await draw(T.footer1, sx(0), 40, { size: 8, color: COLOR_MUTED });
  await draw(T.footer2, sx(0), 28, { size: 8, color: COLOR_MUTED });

  return pdfDoc.save();
}

/**
 * Helper: format an amount string for display (Latin digits + currency
 * code). Used by callers that want to embed pre-formatted amounts in
 * line items.
 */
export function formatAmountForPdf(amount: number, currency: string): string {
  return `${amount.toFixed(2)} ${currency}`;
}

/**
 * Loads the institution logo at issue time. Returns null when none is set or
 * the format cannot be embedded (pdf-lib supports PNG and JPEG only).
 */
export async function loadInstitutionLogo(
  logoUrl: string | null | undefined,
): Promise<ReceiptLogo | null> {
  if (!logoUrl || !/^https:\/\//i.test(logoUrl)) return null;
  try {
    const res = await fetch(logoUrl, { signal: AbortSignal.timeout(4000) });
    if (!res.ok) return null;
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.length === 0 || buf.length > 2_000_000) return null;
    if (buf[0] === 0x89 && buf[1] === 0x50) return { bytes: buf, kind: 'png' };
    if (buf[0] === 0xff && buf[1] === 0xd8) return { bytes: buf, kind: 'jpg' };
    return null;
  } catch {
    return null;
  }
}

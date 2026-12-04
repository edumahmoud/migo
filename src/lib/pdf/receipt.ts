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

  // ── Optional gateway-fee breakdown (admin transaction receipts, deducted mode) ──
  // When present the totals section shows the full split: price, gateway fee
  // (and who bears it), platform commission, and each side's net — the rows
  // then visibly sum: gross = teacherShare + platformShare + gatewayFee.total.
  gatewayFee?: { total: number; teacher: number; platform: number };
  /** The platform's commission (percentage + fixed) before its fee share is netted out. */
  platformCommission?: number;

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
    gatewayFee: 'Gateway fee', feeTeacher: 'of it borne by the teacher', feePlatform: 'of it borne by the platform',
    commission: 'Platform commission', platformNet: 'Platform net', teacherNet: 'Teacher net',
    refundNote: 'The standard window to request a refund is 48 hours from subscription activation, without prejudice to consumer rights under applicable law.',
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
    gatewayFee: 'رسوم بوابة الدفع', feeTeacher: 'منها يتحملها المعلم', feePlatform: 'منها تتحملها المنصة',
    commission: 'عمولة المنصة', platformNet: 'صافي المنصة', teacherNet: 'صافي المعلم',
    refundNote: 'المدة المعتادة لطلب استرداد قيمة المقرر 48 ساعة من وقت تفعيل الاشتراك، دون الإخلال بحقوق المستهلك المقررة وفق القانون المعمول به.',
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
    // Neutrals (spaces, brackets) keep the class of their surrounding run. With only
    // one neighbour they follow it — a trailing ")" after Latin text stays Latin, so
    // RTL mirroring no longer turns "Name (CODE)" into "(Name (CODE".
    const fill = prev && next && prev === next ? prev : (prev ?? next) ?? (baseRtl ? 'A' : 'L');
    for (let k = i; k < j; k++) cls[k] = fill;
    i = j - 1;
  }
  // Brackets stick to adjacent Latin text so "(CODE)" keeps its pair inside the Latin
  // run instead of being mirrored apart by RTL shaping ("Name (CODE)" stayed "(Name (CODE").
  for (let i = 0; i < chars.length; i++) {
    if (chars[i] === '(') { let j = i + 1; while (j < chars.length && chars[j] === ' ') j++; if (j < chars.length && isLatinChar(chars[j])) cls[i] = 'L'; }
    else if (chars[i] === ')') { let j = i - 1; while (j >= 0 && chars[j] === ' ') j--; if (j >= 0 && isLatinChar(chars[j])) cls[i] = 'L'; }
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
async function renderReceipt(data: ReceiptData, pageHeight: number): Promise<{ bytes: Uint8Array; used: number }> {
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

  // Thermal roll layout: one 58 mm column (164.4 pt). Prints as is on 58 mm printers and centered
  // or scaled on 80 mm ones. Black on white only (thermal heads have no color, grey dithers badly).
  const W = 164.4;
  const page = pdfDoc.addPage([W, pageHeight]);
  const M = 9; // margin; content width 146 pt
  const CW = W - 2 * M;
  const INK = rgb(0, 0, 0);
  const SOFT = rgb(0.3, 0.3, 0.3);
  let y = pageHeight - M;

  const widthOf = (parts: { text: string; font: PDFFont }[], size: number) =>
    parts.reduce((w, p) => w + p.font.widthOfTextAtSize(p.text, size), 0);

  // Greedy word wrap on the logical text (before shaping); very long words (emails) break by character.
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

  const drawLine1 = async (text: string, size: number, bold: boolean, color: ReturnType<typeof rgb>, side: 'start' | 'end') => {
    const parts = await prepared(text, bold);
    const total = widthOf(parts, size);
    const alignLeft = (side === 'start') !== rtl;
    let cx = alignLeft ? M : W - M - total;
    for (const p of parts) {
      page.drawText(p.text, { x: cx, y, size, font: p.font, color });
      cx += p.font.widthOfTextAtSize(p.text, size);
    }
  };
  /** Wrapped text block at the reading-start edge; advances y. */
  const block = async (text: string, size: number, bold: boolean, color = INK, side: 'start' | 'end' = 'start') => {
    for (const line of await wrap(text, size, bold, CW)) {
      y -= size * 1.35;
      await drawLine1(line, size, bold, color, side);
    }
  };
  const gap = (n: number) => { y -= n; };
  const rule = (th = 0.6) => { gap(5); page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: th, color: INK }); gap(2); };
  const field = async (label: string, value: string, bold = true) => {
    await block(label, 6.5, false, SOFT);
    await block(value, 8.5, bold);
    gap(2);
  };

  // ── Header: logo + name (no filled band: saves thermal head energy) ──
  let brandX = M;
  const topY = y;
  if (data.logo) {
    try {
      const img = data.logo.kind === 'png' ? await pdfDoc.embedPng(data.logo.bytes) : await pdfDoc.embedJpg(data.logo.bytes);
      const d = 30;
      const r = d / 2;
      const cx = M + r;
      const cy = topY - r;
      page.drawCircle({ x: cx, y: cy, size: r, color: rgb(1, 1, 1), borderColor: INK, borderWidth: 0.8 });
      const scale = Math.min(d / img.width, d / img.height);
      const w = img.width * scale;
      const h = img.height * scale;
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
      brandX = M + d + 7;
    } catch {
      // unreadable logo: text-only header
    }
  }
  // Wordmark uses the embedded Noto font (not standard Helvetica): the APK receipt viewer
  // renders with pdf.js disableFontFace, which cannot fall back to system fonts — non-embedded
  // standard fonts render with broken metrics there (stretched "A ttenD o").
  const wordmarkFont = await getArabic(true);
  page.drawText('AttenDo', { x: brandX, y: topY - 20, size: 17, font: wordmarkFont, color: INK });
  y = topY - (data.logo && brandX > M ? 30 : 24);
  rule(1.2);
  gap(3);

  // ── Title ──
  await block(T[data.receiptType], 10.5, true);
  gap(4);

  // ── Metadata (stacked) ──
  // Pin Cairo time: the server runs in UTC, but every user-facing surface shows Africa/Cairo.
  await field(T.date, new Date(data.issuedAt).toLocaleString('en-GB', { timeZone: 'Africa/Cairo' }));
  await field(T.txId, data.transactionCode);
  if (data.status) await field(T.status, T[data.status] ?? data.status);

  // ── Parties ──
  rule();
  for (const [who, label] of [[data.payer, T.payer], [data.payee, T.payee]] as const) {
    await block(label, 6.5, false, SOFT);
    await block(who.name, 9, true);
    if (who.email) await block(who.email, 7, false, SOFT);
    if ('phone' in who && who.phone !== undefined) await block((who.phone || "-"), 7, false, SOFT);
    gap(4);
  }

  // ── Line items ──
  rule();
  await block(`${T.description} / ${T.amount} (${data.currency})`, 6.5, true, SOFT);
  gap(2);
  for (const item of data.lineItems) {
    // No character cap: long names (course + join code) wrap to full lines instead of being cut.
    const desc = (item.description ?? '').trim() || '-';
    await block(desc, 8.5, false);
    await block(item.amount.toFixed(2), 9, true, INK, 'end');
    gap(3);
  }

  // ── Totals ──
  rule();
  const total = async (label: string, value: number, bold = false) => {
    await block(label, 8, bold);
    await block(`${value.toFixed(2)} ${data.currency}`, bold ? 12 : 9, true, INK, 'end');
    gap(2);
  };
  if (data.totalOnly) {
    await total(T.total, data.grossAmount, true);
  } else if (data.gatewayFee) {
    // Full breakdown for deducted-mode rows: the numbers visibly sum to the gross.
    await total(T.gross, data.grossAmount);
    await total(T.gatewayFee, data.gatewayFee.total);
    await total(T.feeTeacher, data.gatewayFee.teacher);
    await total(T.feePlatform, data.gatewayFee.platform);
    if (data.platformCommission !== undefined) await total(T.commission, data.platformCommission);
    await total(T.platformNet, data.platformShare);
    await total(T.teacherNet, data.teacherShare, true);
  } else {
    await total(T.gross, data.grossAmount);
    await total(T.platform, data.platformShare);
    await total(T.teacher, data.teacherShare, true);
  }
  rule(1.2);

  // ── Notes (optional) ──
  if (data.notes) {
    gap(4);
    await block(T.notes, 7, true, SOFT);
    await block(data.notes.length > 200 ? data.notes.slice(0, 197) + '...' : data.notes, 7, false, SOFT);
  }

  // ── Footer ──
  gap(6);
  if (data.receiptType === 'student_payment') await block(T.refundNote, 7, false, SOFT);
  await block(T.footer1, 6.5, false, SOFT);
  await block(T.footer2, 6.5, false, SOFT);

  return { bytes: await pdfDoc.save(), used: pageHeight - y + M };
}

/** 58 mm wide thermal-roll receipt; the page height is measured so no paper is wasted. */
export async function buildReceiptPdf(data: ReceiptData): Promise<Uint8Array> {
  const probe = await renderReceipt(data, 3000);
  const { bytes } = await renderReceipt(data, Math.ceil(probe.used) + 6);
  return bytes;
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

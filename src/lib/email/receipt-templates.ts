/** Receipt emails (purchase + refund). Modern Standard Arabic, RTL, AttenDo sky/teal look. */

/** Refund-window wording; the number is the platform setting (hours). */
export function refundWindowText(hours: number = 48): string {
  const n = Number(hours);
  const h = Number.isFinite(n) && n >= 1 ? Math.round(n) : 48;
  return `المدة المعتادة لطلب استرداد قيمة المقرر ${h} ساعة من وقت تفعيل الاشتراك، دون الإخلال بحقوق المستهلك المقررة وفق القانون المعمول به`;
}

export interface MailContent { subject: string; html: string; text: string }

export interface PurchaseReceiptInput {
  studentName: string;
  courses: Array<{ name: string; amount: number; code?: string | null }>;
  total: number;
  currency: string;
  transactionId: string | null;
  orderCode: string | null;
  paidAt: string;
  baseUrl: string;
  /** Absolute https URL of the institution logo; falls back to the platform icon. */
  logoUrl?: string | null;
  /** Payment method rows (type + masked number); empty or absent when not stored. */
  methodRows?: Array<[string, string]>;
  /** Platform refund window in hours (institution setting); 48 when absent. */
  refundWindowHours?: number;
}

export interface RefundReceiptInput {
  studentName: string;
  courseName: string;
  courseCode?: string | null;
  amount: number;
  currency: string;
  /** Gateway refund = back to the same payment method; manual = recorded by the platform. */
  mode: 'gateway' | 'manual';
  transactionId: string | null;
  refundTransactionId: string | null;
  paidAt: string | null;
  refundedAt: string;
  baseUrl: string;
  logoUrl?: string | null;
  /** Payment method rows (type + masked number); empty or absent when not stored. */
  methodRows?: Array<[string, string]>;
  /** Platform refund window in hours (institution setting); 48 when absent. */
  refundWindowHours?: number;
}

export function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function formatMoney(n: number, cur: string): string {
  return `${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${cur}`;
}

export function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString('ar-EG-u-nu-latn', {
    timeZone: 'Africa/Cairo', year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true,
  });
}

function shell(title: string, intro: string, rows: Array<[string, string]>, notes: string[], baseUrl: string, logoUrl?: string | null): string {
  // The institution's own logo, or nothing: no hardcoded platform icon to stand in for it.
  const logoSrc = (logoUrl ?? '').trim();
  const instName = 'AttenDo';
  const rowsHtml = rows
    .map(([k, v]) => `<tr><td style="padding:10px 0;color:#64748b;font-size:14px;border-bottom:1px solid #e2e8f0;">${esc(k)}</td><td style="padding:10px 0;color:#0f172a;font-size:14px;font-weight:600;text-align:left;border-bottom:1px solid #e2e8f0;" dir="auto">${esc(v)}</td></tr>`)
    .join('');
  const notesHtml = notes.map((n) => `<p style="margin:0 0 10px;color:#475569;font-size:13px;line-height:1.9;">${esc(n)}</p>`).join('');
  return `<!doctype html><html lang="ar" dir="rtl"><body style="margin:0;padding:0;background:#f0f9ff;font-family:Tahoma,Arial,sans-serif;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f0f9ff;padding:24px 12px;"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #bae6fd;">
<tr><td dir="ltr" style="background:#0d9488;padding:14px 24px;text-align:left;"><table role="presentation" cellpadding="0" cellspacing="0" border="0" dir="ltr" style="direction:ltr;"><tr>${logoSrc ? `<td dir="ltr" style="vertical-align:middle;background:#ffffff;border-radius:12px;padding:4px;line-height:0;"><img src="${esc(logoSrc)}" width="44" height="44" alt="${esc(instName)}" style="display:block;border:0;outline:none;width:44px;height:44px;border-radius:8px;object-fit:contain;" /></td>` : ''}<td dir="ltr" style="vertical-align:middle;padding-left:10px;color:#ffffff;font-size:20px;font-weight:700;letter-spacing:0.2px;">${esc(instName)}</td></tr></table></td></tr></table></td></tr>
<tr><td style="padding:24px;">
<h1 style="margin:0 0 8px;font-size:18px;color:#0c4a6e;">${esc(title)}</h1>
<p style="margin:0 0 18px;color:#334155;font-size:14px;line-height:1.9;">${esc(intro)}</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:18px;">${rowsHtml}</table>
${notesHtml}
<p style="margin:14px 0 0;font-size:13px;"><a href="${esc(baseUrl)}/refund" style="color:#0369a1;">سياسة الاسترجاع</a></p>
</td></tr>
<tr><td style="background:#f8fafc;padding:14px 24px;color:#94a3b8;font-size:12px;">هذه رسالة آلية من منصة AttenDo. للاستفسار تواصل مع إدارة المنصة.</td></tr>
</table></td></tr></table></body></html>`;
}

function plain(title: string, intro: string, rows: Array<[string, string]>, notes: string[], baseUrl: string): string {
  return [title, '', intro, '', ...rows.map(([k, v]) => `${k}: ${v}`), '', ...notes, '', `سياسة الاسترجاع: ${baseUrl}/refund`].join('\n');
}

export function buildPurchaseReceipt(i: PurchaseReceiptInput): MailContent {
  const title = 'إيصال اشتراك';
  const intro = `مرحبًا ${i.studentName}، تم استلام دفعتك وتفعيل اشتراكك بنجاح.`;
  const rows: Array<[string, string]> = [];
  i.courses.forEach((c, idx) => {
    const n = i.courses.length > 1 ? ` ${idx + 1}` : '';
    rows.push([`المقرر${n}`, c.name]);
    if (c.code) rows.push([`رمز المقرر${n}`, c.code]);
  });
  rows.push(['المبلغ المدفوع', formatMoney(i.total, i.currency)]);
  rows.push(...(i.methodRows ?? []));
  if (i.transactionId) rows.push(['رقم العملية', i.transactionId]);
  if (i.orderCode) rows.push(['رقم الطلب', i.orderCode]);
  rows.push(['تاريخ الدفع', formatDateTime(i.paidAt)]);
  const notes = [refundWindowText(i.refundWindowHours) + '.', 'احتفظ بهذه الرسالة كإثبات للدفع.'];
  return { subject: 'إيصال اشتراكك في AttenDo', html: shell(title, intro, rows, notes, i.baseUrl, i.logoUrl), text: plain(title, intro, rows, notes, i.baseUrl) };
}

export function buildRefundReceipt(i: RefundReceiptInput): MailContent {
  const title = 'إيصال استرداد';
  const intro = `مرحبًا ${i.studentName}، تم استرداد قيمة اشتراكك في المقرر «${i.courseName}».`;
  const rows: Array<[string, string]> = [
    ['المقرر', i.courseName],
    ...(i.courseCode ? [['رمز المقرر', i.courseCode] as [string, string]] : []),
    ['المبلغ المسترد', formatMoney(i.amount, i.currency)],
  ];
  if (i.transactionId) rows.push(['رقم العملية الأصلية', i.transactionId]);
  if (i.refundTransactionId) rows.push(['رقم عملية الاسترداد', i.refundTransactionId]);
  rows.push(...(i.methodRows ?? []));
  if (i.paidAt) rows.push(['تاريخ الدفع', formatDateTime(i.paidAt)]);
  rows.push(['تاريخ الاسترداد', formatDateTime(i.refundedAt)]);
  const notes = [
    i.mode === 'gateway'
      ? 'يعود المبلغ إلى وسيلة الدفع نفسها التي استخدمتها في الشراء، وقد يستغرق ظهوره عدة أيام عمل حسب البنك أو مُصدر البطاقة.'
      : 'سُجّل الاسترداد في المنصة، وستتواصل معك الإدارة لتسليم المبلغ بالوسيلة المتفق عليها.',
    'تم إغلاق المقرر لديك بعد الاسترداد.',
    refundWindowText(i.refundWindowHours) + '.',
  ];
  return { subject: 'إيصال استرداد من AttenDo', html: shell(title, intro, rows, notes, i.baseUrl, i.logoUrl), text: plain(title, intro, rows, notes, i.baseUrl) };
}

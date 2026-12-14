/**
 * The email a guardian's login is delivered in.
 *
 * Built as a table-based HTML email with inline styles so it survives Gmail and
 * mobile clients: one column, a plain-text twin, and the INSTITUTION's own logo in
 * the header, passed in by the sender at the moment the mail is built. There is no
 * hardcoded asset here on purpose: the mark is whatever the institution had set when
 * this email went out, so a later logo change never rewrites a delivered message.
 * With no logo set, the header degrades to the wordmark alone, never a broken image.
 * The band stays solid teal: the identity is solid sky/teal, no gradients.
 */

export interface GuardianEmailInput {
  /** The guardian login code, e.g. P-000001. */
  code: string;
  /** The one-time password that goes with it. */
  password: string;
  /** Student the guardian belongs to, when known. */
  studentName?: string | null;
  /** Where the guardian signs in. */
  loginUrl?: string;
  /** The institution's display name, used for the wordmark and the image alt text. */
  institutionName?: string | null;
  /**
   * The institution's logo as an absolute https URL, resolved when this email is
   * built. Copied into the message here: the delivered mail keeps the logo that was
   * current at send time.
   */
  logoUrl?: string | null;
}

export interface GuardianEmail {
  subject: string;
  html: string;
  text: string;
}

const TEAL = '#0d9488';
const TEAL_DARK = '#0f766e';
const TEAL_SOFT = '#ecfdf5';
const INK = '#0f172a';
const MUTED = '#64748b';
const LINE = '#e2e8f0';
// The public site address comes from the environment so the same code works on
// any host. The fallback is the current production host.
const SITE = (process.env.NEXT_PUBLIC_APP_URL || 'https://attendo-lms.vercel.app').replace(/\/+$/, '');

const esc = (value: string) =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function guardianCredentialsEmail(input: GuardianEmailInput): GuardianEmail {
  const code = esc(input.code);
  const password = esc(input.password);
  const studentName = input.studentName ? esc(input.studentName) : '';
  const loginUrl = input.loginUrl || `${SITE}/guardian`;
  const logoUrl = (input.logoUrl ?? '').trim();
  const institutionName = (input.institutionName ?? 'AttenDo').trim() || 'AttenDo';

  const subject = 'بيانات الدخول إلى حساب ولي الأمر على AttenDo';

  const text = [
    'AttenDo — بيانات الدخول إلى حساب ولي الأمر',
    '',
    studentName ? `الطالب: ${input.studentName}` : '',
    `رمز ولي الأمر: ${input.code}`,
    `كلمة المرور: ${input.password}`,
    '',
    'خطوات الدخول:',
    '1) افتح منصة AttenDo.',
    '2) اختر «دخول ولي الأمر».',
    '3) أدخل الرمز وكلمة المرور كما هما بالضبط.',
    '',
    `رابط المنصة: ${loginUrl}`,
    '',
    'لأمان الحساب: لا تشارك هذه البيانات، وإذا لم تكن أنت من طلبها فأبلغ الطالب أو المدرس فورًا.',
    '',
    '— فريق AttenDo',
  ].filter((line) => line !== '').join('\n');

  const html = `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<meta name="color-scheme" content="light" />
<title>${subject}</title>
</head>
<body style="margin:0;padding:0;background:#f1f5f9;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">رمز ولي الأمر وكلمة المرور لحساب ${studentName || 'الطالب'} على AttenDo.</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f1f5f9;padding:24px 12px;">
  <tr>
    <td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;background:#ffffff;border-radius:16px;overflow:hidden;border:1px solid ${LINE};font-family:'Segoe UI',Tahoma,Arial,sans-serif;">
        <!-- Header: solid band, the institution's logo on the left and its name to the
             right of it, in that order in every language. No gradient, nothing else. -->
        <tr>
          <td dir="ltr" style="background:${TEAL};padding:14px 24px;text-align:left;">
            <table role="presentation" cellpadding="0" cellspacing="0" border="0" dir="ltr" style="direction:ltr;">
              <tr>
                ${logoUrl ? `<td dir="ltr" style="vertical-align:middle;background:#ffffff;border-radius:12px;padding:4px;line-height:0;"><img src="${esc(logoUrl)}" width="44" height="44" alt="${esc(institutionName)}" style="display:block;border:0;outline:none;width:44px;height:44px;border-radius:8px;object-fit:contain;" /></td>` : ''}
                <td dir="ltr" style="vertical-align:middle;padding-left:10px;color:#ffffff;font-size:20px;font-weight:700;letter-spacing:0.2px;">${esc(institutionName)}</td>
              </tr>
            </table>
          </td>
        </tr>
            </table>
          </td>
        </tr>

        <tr>
          <td style="padding:28px 24px 8px 24px;">
            <h1 style="margin:0 0 8px 0;font-size:20px;line-height:1.5;color:${INK};">بيانات الدخول إلى حساب ولي الأمر</h1>
            <p style="margin:0;font-size:14px;line-height:1.8;color:${MUTED};">
              تم إنشاء حساب ولي أمر${studentName ? ` لمتابعة الطالب <strong style="color:${INK};">${studentName}</strong>` : ''} على منصة AttenDo.
              استخدم البيانات التالية للدخول.
            </p>
          </td>
        </tr>

        <!-- Code: the one thing that must stand out -->
        <tr>
          <td style="padding:18px 24px 0 24px;">
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${TEAL_SOFT};border:1px solid #99f6e4;border-radius:14px;">
              <tr>
                <td align="center" style="padding:16px 12px;">
                  <div style="font-size:12px;color:${TEAL_DARK};margin-bottom:6px;">رمز ولي الأمر</div>
                  <div style="font-family:'Courier New',monospace;font-size:30px;font-weight:700;letter-spacing:4px;color:${TEAL_DARK};direction:ltr;">${code}</div>
                </td>
              </tr>
            </table>
          </td>
        </tr>

        <tr>
          <td style="padding:14px 24px 0 24px;">
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border:1px solid ${LINE};border-radius:12px;">
              <tr>
                <td style="padding:12px 16px;font-size:13px;color:${MUTED};border-bottom:1px solid ${LINE};">كلمة المرور</td>
                <td style="padding:12px 16px;font-size:16px;font-weight:700;color:${INK};direction:ltr;text-align:left;border-bottom:1px solid ${LINE};"><span style="font-family:'Courier New',monospace;letter-spacing:1px;">${password}</span></td>
              </tr>
              <tr>
                <td style="padding:12px 16px;font-size:13px;color:${MUTED};">طريقة الدخول</td>
                <td style="padding:12px 16px;font-size:13px;color:${INK};text-align:left;">الرمز ثم كلمة المرور</td>
              </tr>
            </table>
          </td>
        </tr>

        <tr>
          <td style="padding:20px 24px 0 24px;">
            <div style="font-size:13px;font-weight:700;color:${INK};margin-bottom:8px;">خطوات الدخول</div>
            <ol style="margin:0;padding-inline-start:18px;font-size:13px;line-height:2;color:${MUTED};">
              <li>افتح منصة AttenDo من الرابط أدناه.</li>
              <li>اختر «دخول ولي الأمر» من صفحة الدخول.</li>
              <li>أدخل الرمز وكلمة المرور كما هما بالضبط.</li>
            </ol>
          </td>
        </tr>

        <tr>
          <td align="center" style="padding:22px 24px 6px 24px;">
            <a href="${loginUrl}" style="display:inline-block;background:${TEAL};color:#ffffff;text-decoration:none;font-size:14px;font-weight:700;padding:12px 28px;border-radius:10px;">الدخول إلى المنصة</a>
          </td>
        </tr>

        <tr>
          <td style="padding:16px 24px 0 24px;">
            <div style="background:#fffbeb;border:1px solid #fde68a;border-radius:10px;padding:12px 14px;font-size:12px;line-height:1.8;color:#92400e;">
              لأمان الحساب: لا تشارك هذه البيانات مع أي شخص. إذا لم تكن أنت من طلب إنشاء الحساب، فأبلغ الطالب أو المعلم فورًا.
            </div>
          </td>
        </tr>

        <tr>
          <td style="padding:22px 24px 26px 24px;">
            <div style="border-top:1px solid ${LINE};padding-top:14px;font-size:12px;line-height:1.9;color:${MUTED};text-align:center;">
              <div style="color:${INK};font-weight:700;margin-bottom:4px;">AttenDo</div>
              <div>
                <a href="${SITE}" style="color:${TEAL_DARK};text-decoration:none;">المنصة</a> ·
                <a href="${SITE}/terms" style="color:${TEAL_DARK};text-decoration:none;">شروط الاستخدام</a> ·
                <a href="${SITE}/privacy" style="color:${TEAL_DARK};text-decoration:none;">سياسة الخصوصية</a>
              </div>
              <div style="margin-top:6px;">رسالة آلية من منصة AttenDo، لا ترد عليها.</div>
            </div>
          </td>
        </tr>
      </table>
    </td>
  </tr>
</table>
</body>
</html>`;

  return { subject, html, text };
}

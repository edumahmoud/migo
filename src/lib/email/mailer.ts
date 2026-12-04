/**
 * Minimal SMTP sender (Gmail for now). Credentials come from SMTP_USER / SMTP_PASS
 * (a Google app password). Not configured => every call is a no-op, so nothing breaks.
 * Sender name/address can change later through MAIL_FROM_NAME / MAIL_FROM only.
 */
import nodemailer from 'nodemailer';

export interface MailMessage { to: string; subject: string; html: string; text: string }
export type MailResult = { ok: true; messageId: string } | { ok: false; skipped?: boolean; error: string };

export function isMailConfigured(): boolean {
  return !!(process.env.SMTP_USER && process.env.SMTP_PASS);
}

export async function sendMail(msg: MailMessage): Promise<MailResult> {
  if (!isMailConfigured()) return { ok: false, skipped: true, error: 'not_configured' };
  try {
    const user = process.env.SMTP_USER as string;
    const transport = nodemailer.createTransport({
      host: process.env.SMTP_HOST || 'smtp.gmail.com',
      port: Number(process.env.SMTP_PORT || 465),
      secure: (process.env.SMTP_PORT || '465') === '465',
      auth: { user, pass: process.env.SMTP_PASS as string },
      connectionTimeout: 8000,
      greetingTimeout: 8000,
      socketTimeout: 12000,
    });
    const fromName = process.env.MAIL_FROM_NAME || 'AttenDo';
    const info = await transport.sendMail({
      from: { name: fromName, address: process.env.MAIL_FROM || user },
      to: msg.to,
      subject: msg.subject,
      html: msg.html,
      text: msg.text,
    });
    return { ok: true, messageId: String(info.messageId || '') };
  } catch (e) {
    return { ok: false, error: (e instanceof Error ? e.message : 'send_failed').slice(0, 300) };
  }
}

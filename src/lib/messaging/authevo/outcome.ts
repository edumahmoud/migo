import type { OtpSendResult } from '../otp/provider';

/**
 * What the send route should do with an Authevo answer.
 *
 * Kept apart from the route so the mapping can be tested without HTTP: every
 * failure turns into one of four things the screen can act on — a countdown, an
 * "enter the code you already have", a Telegram fallback, or a plain refusal.
 */
export type SendOutcome =
  | { kind: 'sent' }
  | { kind: 'already_pending'; message: string }
  | { kind: 'rate_limited'; retryAfterSeconds: number; message: string }
  | { kind: 'fallback_telegram'; telegramBotUrl?: string; reason: string }
  | { kind: 'rejected'; status: number; message: string };

export function decideSendOutcome(result: OtpSendResult): SendOutcome {
  if (result.ok) return { kind: 'sent' };

  switch (result.code) {
    case 'OTP_ALREADY_PENDING':
      return { kind: 'already_pending', message: 'فيه كود شغال بالفعل على واتساب — اكتب اللي وصلك، أو استنى لما ينتهي.' };
    case 'RATE_LIMIT_EXCEEDED':
      return {
        kind: 'rate_limited',
        retryAfterSeconds: result.retryAfterSeconds ?? 30,
        message: 'استنى شوية قبل ما تطلب كود جديد.',
      };
    case 'CHANNEL_NOT_LINKED':
    case 'TEMPLATE_NOT_READY':
      // WhatsApp is not available for this number yet. Telegram still works, so the
      // screen offers the bot link instead of dead-ending the student.
      return {
        kind: 'fallback_telegram',
        telegramBotUrl: result.telegramBotUrl,
        reason: result.code === 'TEMPLATE_NOT_READY' ? 'قالب واتساب لسه مش معتمد' : 'واتساب مش متاح للرقم ده',
      };
    case 'INVALID_PHONE':
    case 'VALIDATION_ERROR':
      return { kind: 'rejected', status: 400, message: 'صيغة رقم الهاتف غير صالحة.' };
    case 'INVALID_API_KEY':
    case 'ACCOUNT_SUSPENDED':
    case 'PHONE_PROOF_REQUIRED':
      return { kind: 'rejected', status: 503, message: 'قناة واتساب مش مظبوطة على السيرفر — استخدم تليجرام دلوقتي.' };
    default:
      return { kind: 'rejected', status: 502, message: 'تعذر إرسال الكود على واتساب — جرّب تاني أو استخدم تليجرام.' };
  }
}

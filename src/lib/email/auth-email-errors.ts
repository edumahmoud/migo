/**
 * What to tell a person when Supabase refuses to send an auth email.
 *
 * Supabase's answers are precise and worth passing through: the common one is not a quota at all,
 * it is a per-address interval ("you can only request this after 34 seconds"). Collapsing every
 * failure into one "sending limit" line sent people to retry at the wrong moment, so the seconds
 * Supabase gives are kept and shown.
 */

export interface AuthEmailErrorLike {
  code?: string | number | null;
  error_code?: string | null;
  status?: number | null;
  message?: string | null;
}

export interface AuthEmailFailure {
  /** What the screen shows. */
  message: string;
  /** Seconds Supabase asked us to wait, when it said so. */
  retryAfterSeconds: number | null;
  /** The provider's own code, kept for logs and for the client to branch on. */
  code: string | null;
}

const AR_RATE_LIMIT = (s: number | null) =>
  s !== null && s > 0
    ? `انتظر ${s} ثانية ثم أعد المحاولة.`
    : 'انتظر دقيقة ثم أعد المحاولة.';

/** Pull "after 34 seconds" / "after 1 minute" out of Supabase's message. */
export function secondsFromMessage(message: string | null | undefined): number | null {
  if (!message) return null;
  const secs = message.match(/after\s+(\d+)\s*second/i);
  if (secs) return Number(secs[1]);
  const mins = message.match(/after\s+(\d+)\s*minute/i);
  if (mins) return Number(mins[1]) * 60;
  return null;
}

export function describeAuthEmailError(error: AuthEmailErrorLike | null | undefined): AuthEmailFailure {
  if (!error) return { message: 'تعذّر إرسال البريد الآن. حاول بعد قليل.', retryAfterSeconds: null, code: null };
  const code = String(error.error_code ?? error.code ?? error.status ?? '') || null;
  const seconds = secondsFromMessage(error.message);

  // The per-address interval: the previous email did go out, so this is a wait, not a failure.
  if (code === 'over_email_send_rate_limit' || code === '429') {
    return { message: `أُرسل بريد قبل قليل. ${AR_RATE_LIMIT(seconds)}`, retryAfterSeconds: seconds, code };
  }
  // The project-wide hourly quota, which is a real cap.
  if (code === 'email_rate_limit_exceeded' || /email rate limit exceeded/i.test(error.message ?? '')) {
    return { message: 'تم بلوغ حد إرسال البريد مؤقتًا. حاول بعد ساعة.', retryAfterSeconds: 3600, code };
  }
  // The provider refused the send itself (SMTP credentials, throttling at the mail host).
  if (/error sending|smtp|mailer/i.test(error.message ?? '')) {
    return { message: 'تعذّر على خدمة البريد إرسال الرسالة الآن. حاول بعد قليل.', retryAfterSeconds: null, code };
  }
  return { message: 'تعذّر إرسال البريد الآن. حاول بعد قليل.', retryAfterSeconds: seconds, code };
}

/** What the signup screen should tell the person about the confirmation email. */
export type AuthEmailStatus = 'sent' | 'already_sent' | 'failed';

/**
 * Did this attempt leave a confirmation email in the person's inbox?
 *
 * Supabase's per-address interval ("you can only request this after N seconds") is not a
 * failure: it fires precisely because a mail for that address went out moments earlier.
 * Reporting "we could not send it" there is what makes a delivered email look lost, so
 * that answer counts as already sent, and only a real refusal counts as failed.
 */
export function authEmailStatusFor(error: AuthEmailErrorLike | null | undefined): AuthEmailStatus {
  if (!error) return 'sent';
  const code = String(error.error_code ?? error.code ?? error.status ?? '');
  if (code === 'over_email_send_rate_limit' || code === '429') return 'already_sent';
  return 'failed';
}

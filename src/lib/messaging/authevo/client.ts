/**
 * Authevo: WhatsApp one-time codes.
 *
 * Authevo generates and checks the code itself. We never see it, never store a
 * hash of it, and cannot send free text — so this provider replaces the local
 * code+hash path rather than sitting beside it.
 *
 * Every failure is read from the HTTP status and the machine `error.code`, never
 * from the message text. The caller decides what each code means: a rate limit
 * becomes a countdown, "already pending" means "enter the code you got", and a
 * channel that is not linked hands the user a Telegram link instead.
 *
 * The key lives in the server environment only (AUTHEVO_API_KEY); it is never
 * sent to the browser.
 */

const BASE_URL = 'https://api.authevo.dev/v1/otp';
const TIMEOUT_MS = 10_000;

export type AuthevoErrorCode =
  | 'RATE_LIMIT_EXCEEDED'
  | 'OTP_ALREADY_PENDING'
  | 'CHANNEL_NOT_LINKED'
  | 'TEMPLATE_NOT_READY'
  | 'PHONE_PROOF_REQUIRED'
  | 'VALIDATION_ERROR'
  | 'INVALID_PHONE'
  | 'OTP_NOT_FOUND'
  | 'INVALID_API_KEY'
  | 'ACCOUNT_SUSPENDED'
  | 'TOO_MANY_ATTEMPTS'
  | 'DELIVERY_FAILED'
  | 'TELEGRAM_UNAVAILABLE'
  | 'CENTRAL_WHATSAPP_UNSUPPORTED_REGION'
  | 'INTL_PRICING_NOT_CONFIGURED'
  | 'CENTRAL_WHATSAPP_CONNECT_REQUIRED'
  | 'CENTRAL_WHATSAPP_LIMIT'
  | 'CENTRAL_WHATSAPP_PAUSED'
  | 'NETWORK'
  | 'UNKNOWN';

export type SendOtpResult =
  | {
      ok: true;
      messageId: string;
      channel: string;
      /** Seconds the code stays valid (600 on a normal send). */
      expiresIn: number;
      /** Seconds before another code may be requested for this number. */
      cooldownSeconds: number;
    }
  | {
      ok: false;
      code: AuthevoErrorCode;
      /** Seconds to wait, from `retry_after_seconds` or `cooldown_seconds`. */
      retryAfterSeconds?: number;
      /** Present on CHANNEL_NOT_LINKED: where the user can start the bot instead. */
      telegramBotUrl?: string;
      /** False when a retry cannot help (a bad number, a bad key, a setup error). */
      retryable: boolean;
    };

export type VerifyOtpResult =
  | { ok: true; verified: boolean }
  | { ok: false; code: AuthevoErrorCode; retryAfterSeconds?: number; retryable: boolean };

type ApiBody = {
  data?: Record<string, unknown>;
  error?: { code?: string; message?: string; retry_after_seconds?: number; reset_at?: string; cooldown_seconds?: number; telegram_bot_url?: string };
};

const RETRYABLE: AuthevoErrorCode[] = ['DELIVERY_FAILED', 'TELEGRAM_UNAVAILABLE', 'NETWORK', 'UNKNOWN'];

function asCode(value: unknown): AuthevoErrorCode {
  const code = typeof value === 'string' ? value.toUpperCase() : '';
  const known: AuthevoErrorCode[] = [
    'RATE_LIMIT_EXCEEDED', 'OTP_ALREADY_PENDING', 'CHANNEL_NOT_LINKED', 'TEMPLATE_NOT_READY', 'PHONE_PROOF_REQUIRED',
    'VALIDATION_ERROR', 'INVALID_PHONE', 'OTP_NOT_FOUND', 'INVALID_API_KEY', 'ACCOUNT_SUSPENDED', 'TOO_MANY_ATTEMPTS',
    'DELIVERY_FAILED', 'TELEGRAM_UNAVAILABLE', 'CENTRAL_WHATSAPP_UNSUPPORTED_REGION', 'INTL_PRICING_NOT_CONFIGURED',
    'CENTRAL_WHATSAPP_CONNECT_REQUIRED', 'CENTRAL_WHATSAPP_LIMIT', 'CENTRAL_WHATSAPP_PAUSED',
  ];
  return (known as string[]).includes(code) ? (code as AuthevoErrorCode) : 'UNKNOWN';
}

function num(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** One HTTP call with the shared timeout and JSON handling. */
async function call(path: string, body: Record<string, unknown>): Promise<{ status: number; json: ApiBody | null; network: boolean }> {
  const key = process.env.AUTHEVO_API_KEY;
  if (!key) return { status: 0, json: { error: { code: 'INVALID_API_KEY' } }, network: false };
  try {
    const res = await fetch(`${BASE_URL}/${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: 'no-store',
    });
    const json = (await res.json().catch(() => null)) as ApiBody | null;
    return { status: res.status, json, network: false };
  } catch {
    return { status: 0, json: null, network: true };
  }
}

/** Send a WhatsApp code. `language` picks the message language ('ar' | 'en'). */
export async function sendOtp(phone: string, language: 'ar' | 'en' = 'ar'): Promise<SendOtpResult> {
  const { status, json, network } = await call('send', { phone, language });
  if (network) return { ok: false, code: 'NETWORK', retryable: true };
  if (status >= 200 && status < 300 && json?.data) {
    const d = json.data;
    return {
      ok: true,
      messageId: typeof d.message_id === 'string' ? d.message_id : '',
      channel: typeof d.channel === 'string' ? d.channel : 'whatsapp',
      expiresIn: num(d.expires_in) ?? 600,
      cooldownSeconds: num(d.cooldown_seconds) ?? 30,
    };
  }
  const code = asCode(json?.error?.code);
  return {
    ok: false,
    code,
    retryAfterSeconds: num(json?.error?.retry_after_seconds) ?? num(json?.error?.cooldown_seconds),
    telegramBotUrl: typeof json?.error?.telegram_bot_url === 'string' ? json.error.telegram_bot_url : undefined,
    retryable: RETRYABLE.includes(code),
  };
}

/** Check a code with Authevo. A wrong or expired code is `OTP_NOT_FOUND`. */
export async function verifyOtp(phone: string, code: string): Promise<VerifyOtpResult> {
  const { status, json, network } = await call('verify', { phone, code });
  if (network) return { ok: false, code: 'NETWORK', retryable: true };
  if (status >= 200 && status < 300) return { ok: true, verified: json?.data?.verified === true };
  const errCode = asCode(json?.error?.code);
  return {
    ok: false,
    code: errCode,
    retryAfterSeconds: num(json?.error?.retry_after_seconds),
    retryable: RETRYABLE.includes(errCode),
  };
}

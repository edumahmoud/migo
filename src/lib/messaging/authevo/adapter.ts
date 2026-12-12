import { OtpProviderRegistry, type OtpProvider } from '../otp/provider';
import { sendOtp, verifyOtp } from './client';

/**
 * Authevo as an OTP provider: it generates the code, sends it on WhatsApp and
 * checks it. Nothing here but the translation into the shared contract, so the
 * routes never name a provider.
 */
export const authevoProvider: OtpProvider = {
  providerId: 'authevo',
  generatesCode: true,
  send: async ({ phone, language }) => {
    const result = await sendOtp(phone, language ?? 'ar');
    if (result.ok) {
      return {
        ok: true,
        messageId: result.messageId,
        channel: result.channel,
        expiresIn: result.expiresIn,
        cooldownSeconds: result.cooldownSeconds,
      };
    }
    return {
      ok: false,
      code: result.code,
      retryAfterSeconds: result.retryAfterSeconds,
      telegramBotUrl: result.telegramBotUrl,
      retryable: result.retryable,
    };
  },
  verify: async (phone, code) => {
    const result = await verifyOtp(phone, code);
    if (result.ok) return { ok: true, verified: result.verified };
    return {
      ok: false,
      code: result.code,
      retryAfterSeconds: result.retryAfterSeconds,
      retryable: result.retryable,
    };
  },
};

OtpProviderRegistry.register(authevoProvider);

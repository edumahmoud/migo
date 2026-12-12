import { expect, test } from 'bun:test';
import ar from '@/i18n/messages/ar.json';
import en from '@/i18n/messages/en.json';
import { phoneVerificationHintKey } from '@/lib/messaging/phone-verification-copy';

test('each configured verification channel has accurate Arabic and English wording', () => {
  for (const [channel, provider, key, arabic, english] of [
    ['telegram', 'stub', 'verificationHintTelegram', 'تليجرام', 'Telegram'],
    ['authevo', 'stub', 'verificationHintWhatsApp', 'واتساب', 'WhatsApp'],
    ['sms', 'stub', 'verificationHintSmsStub', 'لن تصلك رسالة', 'no real text message'],
    ['sms', null, 'verificationHintSms', 'SMS', 'SMS'],
    [undefined, undefined, 'verificationHintDefault', 'التحقق', 'verify'],
  ] as const) {
    expect(phoneVerificationHintKey(channel, provider)).toBe(`otp.${key}`);
    expect(ar.otp[key]).toContain(arabic);
    expect(en.otp[key]).toContain(english);
  }
});

import { expect, test } from 'bun:test';
import ar from '@/i18n/messages/ar.json';
import en from '@/i18n/messages/en.json';
import { phoneUpdateButtonKey, phoneVerificationHintKey } from '@/lib/messaging/phone-verification-copy';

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

test('the settings button names the selected verification channel in both languages', () => {
  for (const [channel, key, arWord, enWord] of [
    ['telegram', 'updatePhoneTelegram', 'تليجرام', 'Telegram'],
    ['authevo', 'updatePhoneWhatsApp', 'واتساب', 'WhatsApp'],
    ['sms', 'updatePhoneSms', 'SMS', 'SMS'],
    [undefined, 'updatePhoneAuto', 'الهاتف', 'phone number'],
  ] as const) {
    expect(phoneUpdateButtonKey(channel)).toBe(`settings.${key}`);
    expect(ar.settings[key]).toContain(arWord);
    expect(en.settings[key]).toContain(enWord);
  }
});

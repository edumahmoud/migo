import { describe, test, expect } from 'bun:test';
import { readFileSync } from 'node:fs';

const PAGE = readFileSync('src/components/auth/otp-verification-page.tsx', 'utf8');
const STATUS = readFileSync('src/app/api/auth/verification-status/route.ts', 'utf8');
const AR = JSON.parse(readFileSync('src/i18n/messages/ar.json', 'utf8')) as Record<string, unknown>;
const EN = JSON.parse(readFileSync('src/i18n/messages/en.json', 'utf8')) as Record<string, unknown>;

const arOtp = (AR as { otp?: Record<string, string> }).otp ?? {};
const enOtp = (EN as { otp?: Record<string, string> }).otp ?? {};

describe('OTP screen — the code-sent box names the channel that was actually used', () => {
  test('the WhatsApp session shows WhatsApp wording, not the Telegram line', () => {
    expect(PAGE).toContain("channel === 'authevo' ? t('otp.codeSentTitleWhatsApp') : t('otp.codeSentTitle')");
    expect(PAGE).toContain("channel === 'authevo' ? t('otp.codeSentDescWhatsApp') : t('otp.enterCodeFromBot')");
  });

  test('the Telegram wording is still the fallback for a Telegram session', () => {
    expect(PAGE).toContain("t('otp.codeSentTitle')");
    expect(PAGE).toContain("t('otp.enterCodeFromBot')");
  });

  test('the card description above still names WhatsApp for an Authevo session', () => {
    expect(PAGE).toContain("? t('otp.codeSentWhatsApp')");
  });

  test('resuming an existing code restores its stored channel', () => {
    expect(STATUS).toContain("const channel = s.provider === 'authevo' ? 'authevo' : 'telegram'");
    expect(STATUS).toContain("{ status: 'otp_sent', phone: s.phone, channel }");
    expect(PAGE).toMatch(/if \(st.status === 'otp_sent'\) \{\s*setChannel\(st.channel === 'authevo' \? 'authevo' : 'telegram'\)/);
  });

  test('the WhatsApp copy exists in both locales and says WhatsApp', () => {
    expect(typeof arOtp.codeSentTitleWhatsApp).toBe('string');
    expect(typeof arOtp.codeSentDescWhatsApp).toBe('string');
    expect(typeof enOtp.codeSentTitleWhatsApp).toBe('string');
    expect(typeof enOtp.codeSentDescWhatsApp).toBe('string');

    expect(arOtp.codeSentTitleWhatsApp).toContain('واتساب');
    expect(arOtp.codeSentDescWhatsApp).toContain('واتساب');
    expect(enOtp.codeSentTitleWhatsApp).toContain('WhatsApp');
    expect(enOtp.codeSentDescWhatsApp).toContain('WhatsApp');

    expect(arOtp.codeSentTitleWhatsApp).not.toContain('Telegram');
    expect(enOtp.codeSentTitleWhatsApp).not.toContain('Telegram');
  });
});

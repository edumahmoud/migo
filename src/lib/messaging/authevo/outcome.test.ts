import { describe, expect, test } from 'bun:test';
import { decideSendOutcome } from './outcome';

describe('decideSendOutcome', () => {
  test('a sent code needs nothing else', () => {
    expect(decideSendOutcome({ ok: true, messageId: 'm', channel: 'whatsapp', expiresIn: 600, cooldownSeconds: 30 }).kind).toBe('sent');
  });

  test('a pending code is not an error the student should retry', () => {
    const o = decideSendOutcome({ ok: false, code: 'OTP_ALREADY_PENDING', retryable: false });
    expect(o.kind).toBe('already_pending');
  });

  test('a rate limit keeps the provider countdown', () => {
    const o = decideSendOutcome({ ok: false, code: 'RATE_LIMIT_EXCEEDED', retryAfterSeconds: 12, retryable: false });
    expect(o.kind).toBe('rate_limited');
    if (o.kind === 'rate_limited') expect(o.retryAfterSeconds).toBe(12);
  });

  test('an unlinked channel falls back to Telegram with its link', () => {
    const o = decideSendOutcome({ ok: false, code: 'CHANNEL_NOT_LINKED', telegramBotUrl: 'https://t.me/x', retryable: false });
    expect(o.kind).toBe('fallback_telegram');
    if (o.kind === 'fallback_telegram') expect(o.telegramBotUrl).toBe('https://t.me/x');
  });

  test('a template that is not approved also falls back', () => {
    expect(decideSendOutcome({ ok: false, code: 'TEMPLATE_NOT_READY', retryable: false }).kind).toBe('fallback_telegram');
  });

  test('a bad number is a plain 400', () => {
    const o = decideSendOutcome({ ok: false, code: 'INVALID_PHONE', retryable: false });
    expect(o.kind).toBe('rejected');
    if (o.kind === 'rejected') expect(o.status).toBe(400);
  });

  test('a broken account or key is a 503 setup error, not a user error', () => {
    const o = decideSendOutcome({ ok: false, code: 'INVALID_API_KEY', retryable: false });
    expect(o.kind).toBe('rejected');
    if (o.kind === 'rejected') expect(o.status).toBe(503);
  });

  test('an unknown failure still gives the student a way forward', () => {
    const o = decideSendOutcome({ ok: false, code: 'UNKNOWN', retryable: true });
    expect(o.kind).toBe('rejected');
    if (o.kind === 'rejected') expect(o.status).toBe(502);
  });
});

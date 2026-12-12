import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { sendOtp, verifyOtp } from './client';

const realFetch = globalThis.fetch;

function mockFetch(status: number, body: unknown) {
  globalThis.fetch = (async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch;
}

beforeEach(() => {
  process.env.AUTHEVO_API_KEY = 'test-key';
});

afterEach(() => {
  globalThis.fetch = realFetch;
  delete process.env.AUTHEVO_API_KEY;
});

describe('sendOtp', () => {
  test('a normal send returns the code lifetime and the cooldown from the response', async () => {
    mockFetch(200, { data: { message_id: 'msg_1', status: 'sent', channel: 'whatsapp', expires_in: 600, cooldown_seconds: 30, free: true } });
    const r = await sendOtp('+201555614624');
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.messageId).toBe('msg_1');
      expect(r.expiresIn).toBe(600);
      expect(r.cooldownSeconds).toBe(30);
    }
  });

  test('429 becomes a countdown, never a hard failure', async () => {
    mockFetch(429, { error: { code: 'RATE_LIMIT_EXCEEDED', message: 'slow down', retry_after_seconds: 17 } });
    const r = await sendOtp('+201555614624');
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.code).toBe('RATE_LIMIT_EXCEEDED');
      expect(r.retryAfterSeconds).toBe(17);
    }
  });

  test('an active code says so instead of sending another', async () => {
    mockFetch(409, { error: { code: 'OTP_ALREADY_PENDING' } });
    const r = await sendOtp('+201555614624');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('OTP_ALREADY_PENDING');
  });

  test('an unlinked channel carries the Telegram link the user can start', async () => {
    mockFetch(409, { error: { code: 'CHANNEL_NOT_LINKED', telegram_bot_url: 'https://t.me/AttenDoBot?start=1' } });
    const r = await sendOtp('+201555614624');
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.code).toBe('CHANNEL_NOT_LINKED');
      expect(r.telegramBotUrl).toBe('https://t.me/AttenDoBot?start=1');
    }
  });

  test('a setup error is not retryable, a delivery failure is', async () => {
    mockFetch(403, { error: { code: 'PHONE_PROOF_REQUIRED' } });
    const proof = await sendOtp('+201555614624');
    expect(proof.ok).toBe(false);
    if (!proof.ok) expect(proof.retryable).toBe(false);

    mockFetch(500, { error: { code: 'DELIVERY_FAILED' } });
    const delivery = await sendOtp('+201555614624');
    expect(delivery.ok).toBe(false);
    if (!delivery.ok) expect(delivery.retryable).toBe(true);
  });

  test('a dead network is a retryable network error, not a crash', async () => {
    globalThis.fetch = (async () => { throw new Error('timeout'); }) as unknown as unknown as typeof fetch;
    const r = await sendOtp('+201555614624');
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.code).toBe('NETWORK');
      expect(r.retryable).toBe(true);
    }
  });

  test('without a key nothing is sent', async () => {
    delete process.env.AUTHEVO_API_KEY;
    let called = false;
    globalThis.fetch = (async () => { called = true; return new Response('{}'); }) as unknown as typeof fetch;
    const r = await sendOtp('+201555614624');
    expect(called).toBe(false);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('INVALID_API_KEY');
  });
});

describe('verifyOtp', () => {
  test('a good code is verified', async () => {
    mockFetch(200, { data: { verified: true } });
    const r = await verifyOtp('+201555614624', '123456');
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.verified).toBe(true);
  });

  test('an expired or wrong code is OTP_NOT_FOUND', async () => {
    mockFetch(400, { error: { code: 'OTP_NOT_FOUND' } });
    const r = await verifyOtp('+201555614624', '000000');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('OTP_NOT_FOUND');
  });

  test('too many attempts is reported as such', async () => {
    mockFetch(429, { error: { code: 'TOO_MANY_ATTEMPTS', retry_after_seconds: 60 } });
    const r = await verifyOtp('+201555614624', '000000');
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.code).toBe('TOO_MANY_ATTEMPTS');
      expect(r.retryAfterSeconds).toBe(60);
    }
  });
});

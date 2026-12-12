import { describe, it, expect, beforeEach } from 'bun:test';
import { sendSms, SMS_MAX_ATTEMPTS } from '../sms/send';
import { SmsProviderRegistry, stubSmsProvider, type SmsProvider } from '../sms/provider';
import { parseMessagingChannel, DEFAULT_MESSAGING_CHANNEL } from '../channel';

/** A provider whose result the test decides. */
function fakeProvider(results: Array<'ok' | 'fail' | 'throw'>, id = 'fake'): SmsProvider & { calls: number } {
  const p = {
    providerId: id,
    deliversRealMessages: true,
    calls: 0,
    async send() {
      const outcome = results[Math.min(p.calls, results.length - 1)];
      p.calls++;
      if (outcome === 'throw') throw new Error('network down');
      if (outcome === 'fail') return { ok: false, providerMessageId: null, error: 'rejected' };
      return { ok: true, providerMessageId: `msg-${p.calls}`, error: null };
    },
  };
  return p as SmsProvider & { calls: number };
}

describe('messaging channel parsing', () => {
  it('defaults to telegram and only accepts sms explicitly', () => {
    expect(parseMessagingChannel(undefined)).toBe(DEFAULT_MESSAGING_CHANNEL);
    expect(parseMessagingChannel('telegram')).toBe('telegram');
    expect(parseMessagingChannel('sms')).toBe('sms');
    expect(parseMessagingChannel('SMS')).toBe('telegram');
    expect(parseMessagingChannel('whatsapp')).toBe('telegram');
  });
});

describe('stub provider', () => {
  it('never claims to deliver real messages', async () => {
    expect(stubSmsProvider.deliversRealMessages).toBe(false);
    const r = await stubSmsProvider.send({ to: '+201555614624', body: 'hello', purpose: 'test' });
    expect(r.ok).toBe(true);
    expect(r.providerMessageId).toContain('stub-');
  });
});

describe('sendSms', () => {
  beforeEach(() => {
    SmsProviderRegistry.register(stubSmsProvider);
  });

  it('sends once when the provider accepts', async () => {
    const provider = fakeProvider(['ok']);
    const out = await sendSms({ to: '+201555614624', body: 'code 123456', purpose: 'otp', provider });
    expect(out.ok).toBe(true);
    expect(out.attempts).toBe(1);
    expect(provider.calls).toBe(1);
    expect(out.simulated).toBe(false);
  });

  it('retries once on failure and reports the last error', async () => {
    const provider = fakeProvider(['fail', 'fail']);
    const out = await sendSms({ to: '+201555614624', body: 'code', purpose: 'otp', provider });
    expect(out.ok).toBe(false);
    expect(out.attempts).toBe(SMS_MAX_ATTEMPTS);
    expect(provider.calls).toBe(SMS_MAX_ATTEMPTS);
    expect(out.error).toBe('rejected');
  });

  it('recovers when the retry succeeds', async () => {
    const provider = fakeProvider(['fail', 'ok']);
    const out = await sendSms({ to: '+201555614624', body: 'code', purpose: 'otp', provider });
    expect(out.ok).toBe(true);
    expect(out.attempts).toBe(2);
  });

  it('treats a thrown provider error as a failed attempt, never a crash', async () => {
    const provider = fakeProvider(['throw', 'throw']);
    const out = await sendSms({ to: '+201555614624', body: 'code', purpose: 'otp', provider });
    expect(out.ok).toBe(false);
    expect(out.error).toContain('network down');
  });
});

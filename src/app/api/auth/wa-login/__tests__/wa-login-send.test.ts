import { beforeEach, describe, expect, mock, test } from 'bun:test';
import { NextRequest } from 'next/server';

const state: {
  user: { id: string; email: string; phone: string | null; phone_verified: boolean } | null;
  channel: string;
  sent: Array<{ phone: string }>;
  providerOk: boolean;
  inserts: Array<Record<string, unknown>>;
} = { user: null, channel: 'authevo', sent: [], providerOk: true, inserts: [] };

mock.module('@/lib/rate-limit-server', () => ({
  checkRateLimitDistributed: async () => ({ allowed: true, retryAfterMs: 0 }),
}));
mock.module('@/lib/messaging/channel', () => ({ getMessagingChannel: async () => state.channel }));
mock.module('@/lib/tg-login-identifier', () => ({ resolveTgLoginUser: async () => state.user }));
mock.module('@/lib/messaging/authevo/adapter', () => ({}));
mock.module('@/lib/messaging/otp/provider', () => ({
  OtpProviderRegistry: {
    get: () => ({
      providerId: 'authevo',
      generatesCode: true,
      send: async ({ phone }: { phone: string }) => {
        state.sent.push({ phone });
        return state.providerOk
          ? { ok: true, messageId: 'msg-1', channel: 'whatsapp', expiresIn: 600, cooldownSeconds: 30 }
          : { ok: false, code: 'DELIVERY_FAILED', retryable: true };
      },
    }),
  },
}));
mock.module('@/lib/supabase-server', () => ({
  supabaseServer: {
    from: () => ({
      update: () => {
        const chain: Record<string, unknown> = {};
        const self = () => chain;
        chain.eq = self;
        chain.then = (resolve: (v: unknown) => unknown) => resolve({ error: null });
        return chain as { eq: () => unknown };
      },
      insert: (row: Record<string, unknown>) => { state.inserts.push(row); return Promise.resolve({ error: null }); },
    }),
  },
}));

const { POST } = await import('@/app/api/auth/wa-login/send/route');

const call = (body: Record<string, unknown>) =>
  POST(new NextRequest('https://example.test/api/auth/wa-login/send', {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json' },
  }));

describe('WhatsApp sign-in code', () => {
  beforeEach(() => {
    state.sent = []; state.inserts = []; state.providerOk = true; state.channel = 'authevo';
    process.env.WA_LOGIN_ENABLED = 'true';
  });

  test('switched off, it answers the same and sends nothing', async () => {
    process.env.WA_LOGIN_ENABLED = 'false';
    state.user = { id: 'u0', email: 'z@example.test', phone: '+201500000009', phone_verified: true };
    const res = await call({ identifier: 'z@example.test' });
    expect((await res.json()).success).toBe(true);
    expect(state.sent).toHaveLength(0);
  });

  test('an unknown identifier gets the same answer and no code is sent', async () => {
    state.user = null;
    const res = await call({ identifier: 'nobody@example.test' });
    expect(res.status).toBe(200);
    expect((await res.json()).success).toBe(true);
    expect(state.sent).toHaveLength(0);
  });

  test('the code goes only to the phone already verified on the account', async () => {
    state.user = { id: 'u1', email: 'a@example.test', phone: '+201500000000', phone_verified: true };
    await call({ identifier: 'a@example.test', phone: '+201999999999' });
    expect(state.sent).toEqual([{ phone: '+201500000000' }]);
    expect(state.inserts[0]?.phone).toBe('+201500000000');
    expect(state.inserts[0]?.purpose).toBe('login');
  });

  test('an unverified phone gets nothing, and the answer does not say why', async () => {
    state.user = { id: 'u2', email: 'b@example.test', phone: '+201500000001', phone_verified: false };
    const res = await call({ identifier: 'b@example.test' });
    expect((await res.json()).success).toBe(true);
    expect(state.sent).toHaveLength(0);
  });

  test('while the platform is on Telegram, no WhatsApp code is sent', async () => {
    state.channel = 'telegram';
    state.user = { id: 'u3', email: 'c@example.test', phone: '+201500000002', phone_verified: true };
    await call({ identifier: 'c@example.test' });
    expect(state.sent).toHaveLength(0);
  });
});

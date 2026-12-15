import { beforeEach, describe, expect, mock, test } from 'bun:test';
import { NextRequest } from 'next/server';

const state: {
  user: { id: string; email: string; phone: string | null; phone_verified: boolean } | null;
  row: Record<string, unknown> | null;
  providerVerified: boolean;
  consume: boolean;
  claim: number | null;
  proofs: Array<Record<string, unknown>>;
} = { user: null, row: null, providerVerified: false, consume: true, claim: 1, proofs: [] };

mock.module('@/lib/rate-limit-server', () => ({ checkRateLimitDistributed: async () => ({ allowed: true, retryAfterMs: 0 }) }));
mock.module('@/lib/tg-login-identifier', () => ({ resolveTgLoginUser: async () => state.user }));
mock.module('@/lib/messaging/authevo/adapter', () => ({}));
mock.module('@/lib/messaging/otp/provider', () => ({
  OtpProviderRegistry: {
    get: () => ({
      providerId: 'authevo',
      generatesCode: true,
      send: async () => ({ ok: true, messageId: 'm', channel: 'whatsapp', expiresIn: 600, cooldownSeconds: 30 }),
      verify: async () => (state.providerVerified
        ? { ok: true, verified: true }
        : { ok: false, code: 'INVALID', retryable: false }),
    }),
  },
}));
mock.module('@/lib/supabase-server', () => ({
  supabaseServer: {
    from: (table: string) => {
      if (table === 'otp_codes') {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                eq: () => ({
                  eq: () => ({ order: () => ({ limit: () => ({ maybeSingle: async () => ({ data: state.row }) }) }) }),
                }),
              }),
            }),
          }),
          insert: async (row: Record<string, unknown>) => { state.proofs.push(row); return { error: null }; },
        };
      }
      return {};
    },
    rpc: async (name: string) => ({ data: name === 'consume_otp' ? (state.consume ? 'ok' : null) : state.claim }),
    auth: { admin: { generateLink: async () => ({ data: { properties: { hashed_token: 'hash-1' } }, error: null }) } },
  },
}));

const { POST } = await import('@/app/api/auth/wa-login/verify/route');
const call = (body: Record<string, unknown>) =>
  POST(new NextRequest('https://example.test/api/auth/wa-login/verify', {
    method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' },
  }));

const liveRow = { id: 'row-1', expires_at: new Date(Date.now() + 60_000).toISOString(), attempts: 0, max_attempts: 5 };

describe('verifying a WhatsApp sign-in code', () => {
  beforeEach(() => {
    process.env.WA_LOGIN_ENABLED = 'true';
    state.user = { id: 'u1', email: 'a@example.test', phone: '+201500000000', phone_verified: true };
    state.row = liveRow; state.providerVerified = false; state.consume = true; state.claim = 1; state.proofs = [];
  });

  test('a code the provider rejects never produces a session', async () => {
    const res = await call({ identifier: 'a@example.test', code: '123456' });
    expect(res.status).toBe(401);
    expect(state.proofs).toHaveLength(0);
  });

  test('a verified code returns the one-time token and no second-factor proof', async () => {
    state.providerVerified = true;
    const res = await call({ identifier: 'a@example.test', code: '123456' });
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.tokenHash).toBe('hash-1');
    // A phone code is one factor. It must not satisfy a second one, so no proof row is written.
    expect(json.proof).toBeUndefined();
    expect(state.proofs).toHaveLength(0);
  });

  test('an expired session is refused before the provider is asked', async () => {
    state.providerVerified = true;
    state.row = { ...liveRow, expires_at: new Date(Date.now() - 1000).toISOString() };
    expect((await call({ identifier: 'a@example.test', code: '123456' })).status).toBe(401);
  });

  test('a code already consumed cannot be replayed', async () => {
    state.providerVerified = true; state.consume = false;
    expect((await call({ identifier: 'a@example.test', code: '123456' })).status).toBe(401);
  });

  test('an account with an unverified phone gets nothing', async () => {
    state.providerVerified = true;
    state.user = { id: 'u2', email: 'b@example.test', phone: '+201500000001', phone_verified: false };
    expect((await call({ identifier: 'b@example.test', code: '123456' })).status).toBe(401);
  });

  test('switched off, a correct code still produces no session', async () => {
    process.env.WA_LOGIN_ENABLED = 'false';
    state.providerVerified = true;
    expect((await call({ identifier: 'a@example.test', code: '123456' })).status).toBe(401);
  });
});

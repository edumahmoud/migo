import { beforeEach, expect, mock, test } from 'bun:test';
import type { OtpSendResult } from '@/lib/messaging/otp/provider';
import * as __realAuthHelpers from '@/lib/auth-helpers';

const state = {
  channel: 'authevo', bot: false, botChecks: 0, authenticated: true, rateAllowed: true,
  sends: [] as string[], rows: [] as Record<string, unknown>[],
  outcome: { ok: true, messageId: 'fixture-message', channel: 'whatsapp', expiresIn: 600, cooldownSeconds: 30 } as OtpSendResult,
};
mock.module('@/lib/auth-helpers', () => ({
  ...__realAuthHelpers,
  authenticateRequest: async () => state.authenticated ? { success: true, user: { id: 'fixture-user' } } : { success: false },
  authErrorResponse: () => new Response(null, { status: 401 }),
  requireAdmin: async () => ({ success: true, user: { id: 'test-user' }, role: 'superadmin' }),
  requireSuperAdmin: async () => ({ success: true, user: { id: 'test-user' }, role: 'superadmin' }),
  requireCapability: async () => ({ success: true, user: { id: 'test-user' }, role: 'superadmin', capabilities: [] }),
  requireTeacher: async () => ({ success: true, user: { id: 'test-user' }, role: 'teacher' }),
  requireStudent: async () => ({ success: true, user: { id: 'test-user' }, role: 'student' }),
  requireActiveStudent: async () => ({ success: true, user: { id: 'test-user' }, role: 'student' }),
  requirePendingStudent: async () => ({ success: true, user: { id: 'test-user' }, role: 'student' }),
  requireEligibleStudent: async () => ({ success: true, user: { id: 'test-user' }, role: 'student' }),
  requireAgent: async () => ({ success: true, user: { id: 'test-user' } }),
  getUserRole: async () => 'superadmin',
  getUserCapabilities: async () => [],
  isSessionRevoked: async () => false,
  verifyOwnership: () => null,
}));
mock.module('@/lib/rate-limit-server', () => ({ checkRateLimitDistributed: async () => ({ allowed: state.rateAllowed, remaining: 0, retryAfterMs: 1000 }) }));
mock.module('@/lib/blocked-phone', () => ({ isPhoneBlocked: async () => false, BLOCKED_PHONE_MESSAGE: 'blocked' }));
mock.module('@/lib/telegram-bot', () => ({
  isBotConfigured: () => { state.botChecks++; return state.bot; },
  getBotUsername: () => 'fixture_bot',
}));
mock.module('@/lib/messaging/channel', () => ({ getMessagingChannel: async () => state.channel }));
mock.module('@/lib/messaging/authevo/adapter', () => ({}));
mock.module('@/lib/messaging/otp/provider', () => ({ OtpProviderRegistry: {
  get: () => ({ generatesCode: true, providerId: 'authevo', send: async ({ phone }: { phone: string }) => { state.sends.push(phone); return state.outcome; } }),
} }));
mock.module('@/lib/supabase-server', () => ({ supabaseServer: {
  from(table: string) {
    if (table === 'users') {
      return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { id: 'fixture-user', phone: '+201011111111', account_status: 'active', phone_verified: true } }) }) }) };
    }
    if (table !== 'otp_codes') throw new Error(`Unexpected table ${table}`);
    return {
      select: () => ({ eq: () => ({ gte: async () => ({ count: 0 }) }) }),
      update: () => ({ eq: () => ({ eq: async () => ({}) }) }),
      insert: (row: Record<string, unknown>) => {
        state.rows.push(row);
        return { select: () => ({ single: async () => ({ data: { id: 'fixture-otp' } }) }) };
      },
    };
  },
} }));
const { POST } = await import('../route');
const request = () => POST({ json: async () => ({ mode: 'phone_change', phone: '+201022222222' }) } as never);

beforeEach(() => {
  Object.assign(state, { channel: 'authevo', bot: false, botChecks: 0, authenticated: true, rateAllowed: true, sends: [], rows: [], outcome: { ok: true, messageId: 'fixture-message', channel: 'whatsapp', expiresIn: 600, cooldownSeconds: 30 } });
});

test('phone change on WhatsApp works without Telegram credentials', async () => {
  const res = await request();
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ success: true, channel: 'authevo', message_id: 'fixture-message' });
  expect(state.botChecks).toBe(0);
  expect(state.sends).toEqual(['+201022222222']);
  expect(state.rows[0]).toMatchObject({ phone: '+201022222222', provider: 'authevo', status: 'otp_sent' });
});

test('Telegram selection preserves the actual Telegram start path', async () => {
  state.channel = 'telegram'; state.bot = true;
  const res = await request();
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ channel: 'telegram', deep_link: expect.stringContaining('https://t.me/fixture_bot?start=') });
  expect(state.sends).toEqual([]);
  expect(state.rows[0]?.status).toBe('pending_start');
});

test('SMS unavailable never sends via Telegram or creates an OTP session', async () => {
  state.channel = 'sms'; state.bot = true;
  const res = await request();
  expect(res.status).toBe(503);
  expect(await res.json()).toMatchObject({ success: false, code: 'SMS_OTP_UNAVAILABLE' });
  expect([state.botChecks, state.sends.length, state.rows.length]).toEqual([0, 0, 0]);
});

test('only the explicit WhatsApp fallback uses Telegram credentials', async () => {
  state.outcome = { ok: false, code: 'CHANNEL_NOT_LINKED', retryable: false };
  expect((await request()).status).toBe(500);
  expect(state.botChecks).toBe(1);
  expect(state.rows).toEqual([]);
  state.bot = true;
  expect(await (await request()).json()).toMatchObject({ channel: 'telegram' });
});

test('authentication and rate limits still stop all routing', async () => {
  state.authenticated = false;
  expect((await request()).status).toBe(401);
  state.authenticated = true; state.rateAllowed = false;
  expect((await request()).status).toBe(429);
  expect([state.botChecks, state.sends.length, state.rows.length]).toEqual([0, 0, 0]);
});

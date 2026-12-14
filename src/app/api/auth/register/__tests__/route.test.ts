import { withGetSupabaseServerClient } from '@/lib/__tests__/supabase-server-mock';
import { describe, it, expect, mock, beforeEach, afterEach } from 'bun:test';

const state = {
  rateAllowed: true,
  lockedUntil: null as string | null,
  phoneCount: 0,
  emailCount: 0,
  createError: null as null | { message: string },
  createCalls: [] as Array<Record<string, unknown>>,
  resendError: null as null | { message: string; error_code?: string },
  alerts: [] as string[],
};

mock.module('@/lib/supabase-server', () => withGetSupabaseServerClient(({
  supabaseServer: {
    from(table: string) {
      if (table === 'signup_guard') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: state.lockedUntil ? { locked_until: state.lockedUntil } : null }),
            }),
          }),
        };
      }
      // users email/phone counts (distinguished by the filtered column)
      return {
        select: () => ({
          eq: async (col: string) => ({ count: col === 'email' ? state.emailCount : state.phoneCount }),
        }),
      };
    },
    auth: {
      admin: {
        createUser: async (args: Record<string, unknown>) => {
          state.createCalls.push(args);
          if (state.createError) return { data: null, error: state.createError };
          return { data: { user: { id: 'new-user-1' } }, error: null };
        },
      },
    },
  },
})));
mock.module('@/lib/rate-limit-server', () => ({
  checkRateLimitDistributed: async () => ({
    allowed: state.rateAllowed,
    remaining: 0,
    retryAfterMs: 3600_000,
    backend: 'distributed',
  }),
}));
mock.module('@/lib/ops-alert', () => ({
  raiseOpsAlert: async (_cat: string, _key: string, msg: string) => { state.alerts.push(msg); return true; },
}));
mock.module('@supabase/supabase-js', () => ({
  createClient: () => ({
    auth: { resend: async () => ({ error: state.resendError }) },
  }),
}));

const { POST } = await import('../route');

const call = (body: unknown) =>
  POST({ json: async () => body } as never);

const validBody = {
  email: 'student@realmail.com',
  password: 'secret123',
  name: 'طالب جديد',
  phone: '+201012345678',
};

beforeEach(() => {
  // The route only reaches the email step when the Supabase env is present; the client is
  // mocked, so these values only make the branch deterministic.
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://project.supabase.test';
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-key-test';
  state.rateAllowed = true;
  state.lockedUntil = null;
  state.phoneCount = 0;
  state.emailCount = 0;
  state.createError = null;
  state.createCalls = [];
  state.resendError = null;
  state.alerts = [];
});

afterEach(() => {
  // The route reads these at call time; leaving them set would leak into every other test
  // file that shares this process.
  delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
});

describe('POST /api/auth/register', () => {
  it('rejects an invalid email', async () => {
    const res = await call({ ...validBody, email: 'not-an-email' });
    expect(res.status).toBe(400);
    expect(state.createCalls.length).toBe(0);
  });

  it('rejects a missing/short password', async () => {
    const res = await call({ ...validBody, password: '123' });
    expect(res.status).toBe(400);
    expect(state.createCalls.length).toBe(0);
  });

  it('rejects a missing phone', async () => {
    const res = await call({ ...validBody, phone: '' });
    expect(res.status).toBe(400);
    expect(state.createCalls.length).toBe(0);
  });

  it('rejects disposable email domains', async () => {
    for (const email of ['a@mailinator.com', 'b@yopmail.com', 'c@test.example', 'd@x.test', 'e@example.com']) {
      const res = await call({ ...validBody, email });
      expect(res.status).toBe(400);
    }
    expect(state.createCalls.length).toBe(0);
  });

  it('returns 429 when the per-IP rate limit trips', async () => {
    state.rateAllowed = false;
    const res = await call(validBody);
    expect(res.status).toBe(429);
    expect(state.createCalls.length).toBe(0);
  });

  it('returns 503 and alerts while the global signup lock is engaged', async () => {
    state.lockedUntil = new Date(Date.now() + 30 * 60 * 1000).toISOString();
    const res = await call(validBody);
    expect(res.status).toBe(503);
    expect(state.createCalls.length).toBe(0);
    expect(state.alerts.length).toBe(1);
  });

  it('ignores an expired lock', async () => {
    state.lockedUntil = new Date(Date.now() - 60 * 1000).toISOString();
    const res = await call(validBody);
    expect(res.status).toBe(200);
    expect(state.createCalls.length).toBe(1);
  });

  it('caps accounts per phone number at 1', async () => {
    state.phoneCount = 1;
    const res = await call(validBody);
    expect(res.status).toBe(409);
    expect(state.createCalls.length).toBe(0);
    const json = await res.json();
    expect(json.error).toContain('رقم الهاتف');
  });

  it('rejects an email that already belongs to another account', async () => {
    state.emailCount = 1;
    const res = await call(validBody);
    expect(res.status).toBe(409);
    expect(state.createCalls.length).toBe(0);
    const json = await res.json();
    expect(json.error).toContain('البريد الإلكتروني');
  });

  it('maps the DB phone gate to the phone message', async () => {
    state.createError = { message: 'phone_already_in_use' };
    const res = await call(validBody);
    expect(res.status).toBe(409);
    const json = await res.json();
    expect(json.error).toContain('رقم الهاتف');
  });

  it('creates a self-registered student and asks for email confirmation', async () => {
    const res = await call(validBody);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.needsConfirmation).toBe(true);
    expect(state.createCalls.length).toBe(1);
    const args = state.createCalls[0] as {
      email: string; email_confirm: boolean;
      user_metadata: { role: string; self_registered: boolean; phone: string };
    };
    expect(args.email).toBe('student@realmail.com');
    expect(args.email_confirm).toBe(false);
    expect(args.user_metadata.role).toBe('student');
    expect(args.user_metadata.self_registered).toBe(true);
    expect(args.user_metadata.phone).toBe('+201012345678');
  });

  it('maps an already-registered email to 409', async () => {
    state.createError = { message: 'User already registered' };
    const res = await call(validBody);
    expect(res.status).toBe(409);
  });

  it('maps the DB circuit-breaker exception to 503', async () => {
    state.createError = { message: 'signup_temporarily_locked' };
    const res = await call(validBody);
    expect(res.status).toBe(503);
  });

  it('still succeeds when the confirmation email cannot be sent', async () => {
    state.resendError = { message: 'email rate limit exceeded', error_code: 'email_rate_limit_exceeded' };
    const res = await call(validBody);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.emailSent).toBe(false);
    expect(json.emailStatus).toBe('failed');
  });

  it('reports a delivered email when Supabase is only refusing a duplicate', async () => {
    // The per-address interval fires because a confirmation for this address went out
    // moments earlier. Saying "we could not send it" here is what made a delivered email
    // look lost, so the route must answer sent, with the seconds Supabase asked for.
    state.resendError = {
      message: 'For security purposes, you can only request this after 34 seconds.',
      error_code: 'over_email_send_rate_limit',
    };
    const res = await call(validBody);
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json.success).toBe(true);
    expect(json.emailStatus).toBe('already_sent');
    expect(json.emailSent).toBe(true);
    expect(json.retryAfterSeconds).toBe(34);
    expect(json.emailMessage).toContain('أُرسل بريد قبل قليل');
  });

  it('reports a real failure as a failure', async () => {
    state.resendError = { message: 'Error sending confirmation email', error_code: 'unexpected_failure' };
    const res = await call(validBody);
    const json = await res.json();
    expect(json.emailStatus).toBe('failed');
    expect(json.emailSent).toBe(false);
  });

  it('reports a clean send as sent', async () => {
    state.resendError = null;
    const res = await call(validBody);
    const json = await res.json();
    expect(json.emailStatus).toBe('sent');
    expect(json.emailSent).toBe(true);
  });
});

import { describe, expect, test } from 'bun:test';
import { authEmailStatusFor } from '@/lib/email/auth-email-errors';

/**
 * The signup screen's three states. The middle one is the defect this exists for: Supabase's
 * per-address interval means a mail already went out, and calling that "not sent" is what made
 * a delivered confirmation email look lost.
 */
describe('auth email status', () => {
  test('no error means it was sent', () => {
    expect(authEmailStatusFor(null)).toBe('sent');
    expect(authEmailStatusFor(undefined)).toBe('sent');
  });

  test('the per-address interval means a mail already went out', () => {
    expect(authEmailStatusFor({ error_code: 'over_email_send_rate_limit' })).toBe('already_sent');
    expect(authEmailStatusFor({ code: '429' })).toBe('already_sent');
    expect(authEmailStatusFor({ status: 429 })).toBe('already_sent');
  });

  test('a real refusal is a failure', () => {
    expect(authEmailStatusFor({ error_code: 'email_rate_limit_exceeded' })).toBe('failed');
    expect(authEmailStatusFor({ error_code: 'unexpected_failure', message: 'Error sending confirmation email' })).toBe('failed');
    expect(authEmailStatusFor({ message: 'boom' })).toBe('failed');
  });
});

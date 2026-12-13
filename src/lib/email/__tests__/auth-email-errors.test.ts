import { describe, expect, test } from 'bun:test';
import { describeAuthEmailError, secondsFromMessage } from '../auth-email-errors';

describe('auth email failures', () => {
  test('the per-address interval keeps the seconds Supabase gave', () => {
    const f = describeAuthEmailError({ code: 429, error_code: 'over_email_send_rate_limit', message: 'For security purposes, you can only request this after 34 seconds.' });
    expect(f.retryAfterSeconds).toBe(34);
    expect(f.message).toContain('34');
    expect(f.message).not.toContain('حد الإرسال');
  });

  test('the interval without a number still says to wait a minute', () => {
    const f = describeAuthEmailError({ error_code: 'over_email_send_rate_limit', message: 'too soon' });
    expect(f.retryAfterSeconds).toBeNull();
    expect(f.message).toContain('دقيقة');
  });

  test('the project-wide hourly quota is a real cap and says so', () => {
    const f = describeAuthEmailError({ error_code: 'email_rate_limit_exceeded', message: 'email rate limit exceeded' });
    expect(f.retryAfterSeconds).toBe(3600);
    expect(f.message).toContain('ساعة');
  });

  test('a provider refusal reads as a sending failure, not a quota', () => {
    const f = describeAuthEmailError({ message: 'Error sending confirmation email' });
    expect(f.message).toContain('خدمة البريد');
  });

  test('an unknown failure still gives one clear line', () => {
    expect(describeAuthEmailError(null).message.length).toBeGreaterThan(0);
    expect(describeAuthEmailError({ message: 'boom' }).message.length).toBeGreaterThan(0);
  });

  test('seconds are read from minutes too', () => {
    expect(secondsFromMessage('you can only request this after 2 minutes')).toBe(120);
    expect(secondsFromMessage('nothing here')).toBeNull();
  });
});

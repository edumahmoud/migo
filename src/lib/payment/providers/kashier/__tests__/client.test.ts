// =====================================================
// Kashier client — error message tests
// =====================================================
// Kashier returns `messages` as an object in some error shapes. Before this
// fix the client ran String() over it, so the log line read "[object Object]"
// instead of the gateway's actual complaint. These tests pin the readable
// output. No real keys or network calls are used.

import { describe, test, expect } from 'bun:test';
import { describeKashierError } from '../client';

describe('describeKashierError', () => {
  test('serialises an object `messages` field instead of "[object Object]"', () => {
    const message = describeKashierError(
      { messages: { amount: 'Amount must be at least 1.00' } },
      400,
    );
    expect(message).not.toContain('[object Object]');
    expect(message).toContain('Amount must be at least 1.00');
  });

  test('prefers a plain string `message`', () => {
    expect(describeKashierError({ message: 'Invalid api-key' }, 401)).toBe('Invalid api-key');
  });

  test('falls back to `error` when there is no message', () => {
    expect(describeKashierError({ error: 'Session expired' }, 404)).toBe('Session expired');
  });

  test('serialises an object `error` field', () => {
    const message = describeKashierError({ error: { code: 'CARD_DECLINED' } }, 402);
    expect(message).toBe('{"code":"CARD_DECLINED"}');
  });

  test('trims a string body', () => {
    expect(describeKashierError('  Bad Request  ', 400)).toBe('Bad Request');
  });

  test('uses the status fallback for an empty object', () => {
    expect(describeKashierError({}, 500)).toBe('Kashier request failed (500)');
  });

  test('uses the status fallback for an empty `messages` object', () => {
    expect(describeKashierError({ messages: {} }, 502)).toBe('Kashier request failed (502)');
  });

  test('uses the status fallback for null and blank strings', () => {
    expect(describeKashierError(null, 503)).toBe('Kashier request failed (503)');
    expect(describeKashierError('   ', 504)).toBe('Kashier request failed (504)');
  });
});

import { beforeEach, describe, expect, test } from 'bun:test';
import {
  GUARDIAN_PASSWORD_LENGTH,
  generateGuardianPassword,
  hashGuardianPassword,
  signGuardianSession,
  verifyGuardianPassword,
  verifyGuardianSessionToken,
} from '@/lib/guardian-auth';

beforeEach(() => {
  process.env.GUARDIAN_SESSION_SECRET = 'test-secret-for-guardian-sessions';
});

describe('guardian password', () => {
  test('is 12 characters from the readable alphabet', () => {
    const pw = generateGuardianPassword();
    expect(pw).toHaveLength(GUARDIAN_PASSWORD_LENGTH);
    // O/0/I/1/l are removed: the password is read aloud and typed on a phone.
    expect(pw).not.toMatch(/[O0I1l]/);
  });

  test('is different every time', () => {
    const a = generateGuardianPassword();
    const b = generateGuardianPassword();
    expect(a).not.toBe(b);
  });

  test('hashes to bcrypt and verifies only the right password', async () => {
    const pw = generateGuardianPassword();
    const hash = await hashGuardianPassword(pw);
    expect(hash.startsWith('$2')).toBe(true);
    expect(hash).not.toContain(pw);
    expect(await verifyGuardianPassword(pw, hash)).toBe(true);
    expect(await verifyGuardianPassword(`${pw}x`, hash)).toBe(false);
  });
});

describe('guardian session', () => {
  test('round-trips the guardian id and epoch', () => {
    const token = signGuardianSession('g-1', 3);
    const parsed = verifyGuardianSessionToken(token);
    expect(parsed?.guardianId).toBe('g-1');
    expect(parsed?.epoch).toBe(3);
  });

  test('rejects a tampered token', () => {
    const token = signGuardianSession('g-1', 0);
    const [body, sig] = token.split('.');
    expect(verifyGuardianSessionToken(`${body}.${sig.slice(0, -1)}x`)).toBeNull();
  });

  test('rejects a token signed with another secret', () => {
    const token = signGuardianSession('g-1', 0);
    process.env.GUARDIAN_SESSION_SECRET = 'a-different-secret';
    expect(verifyGuardianSessionToken(token)).toBeNull();
  });

  test('expires after 30 days', () => {
    const token = signGuardianSession('g-1', 0);
    const in31Days = Date.now() + 31 * 24 * 60 * 60 * 1000;
    expect(verifyGuardianSessionToken(token, in31Days)).toBeNull();
    const in29Days = Date.now() + 29 * 24 * 60 * 60 * 1000;
    expect(verifyGuardianSessionToken(token, in29Days)?.guardianId).toBe('g-1');
  });

  test('rejects an empty or malformed token', () => {
    expect(verifyGuardianSessionToken(null)).toBeNull();
    expect(verifyGuardianSessionToken('')).toBeNull();
    expect(verifyGuardianSessionToken('nodot')).toBeNull();
  });
});

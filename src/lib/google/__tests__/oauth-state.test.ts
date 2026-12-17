import { describe, test, expect, beforeEach } from 'bun:test';
import {
  createStateToken,
  verifyStateToken,
  issueOAuthState,
  consumeOAuthState,
  OAUTH_STATE_TTL_MS,
  type OAuthStateStore,
} from '@/lib/google/oauth-state';

process.env.OAUTH_STATE_SECRET = 'test-secret-for-oauth-state-signing-0123456789';

function memoryStore(): OAuthStateStore & { used: Set<string> } {
  const rows = new Map<string, string>();
  const used = new Set<string>();
  return {
    used,
    async save(nonce, userId) {
      rows.set(nonce, userId);
    },
    async claim(nonce) {
      if (!rows.has(nonce) || used.has(nonce)) return false;
      used.add(nonce);
      return true;
    },
  };
}

const USER = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

describe('google oauth state', () => {
  let store: ReturnType<typeof memoryStore>;
  beforeEach(() => {
    store = memoryStore();
  });

  test('state is not the raw user id', async () => {
    const token = await issueOAuthState(USER, store);
    expect(token).not.toBe(USER);
    expect(token).toContain('.');
  });

  test('a valid token verifies and carries the user id', async () => {
    const token = await issueOAuthState(USER, store);
    const verified = verifyStateToken(token);
    expect(verified.ok).toBe(true);
    if (verified.ok) expect(verified.payload.uid).toBe(USER);
  });

  test('a token signed with another key is rejected', () => {
    const forged = createStateToken(USER, 'n1');
    const tampered = `${forged.split('.')[0]}.${'A'.repeat(43)}`;
    const result = verifyStateToken(tampered);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('bad_signature');
  });

  test('an edited payload with the original signature is rejected', () => {
    const token = createStateToken(USER, 'n1');
    const [body, sig] = token.split('.');
    const decoded = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    decoded.uid = OTHER;
    const swapped = `${Buffer.from(JSON.stringify(decoded)).toString('base64url')}.${sig}`;
    const result = verifyStateToken(swapped);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('bad_signature');
  });

  test('an expired token is rejected', async () => {
    const token = createStateToken(USER, 'n2', Date.now() - 1000);
    const result = verifyStateToken(token);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('expired');
  });

  test('expiry is short (10 minutes)', () => {
    expect(OAUTH_STATE_TTL_MS).toBe(10 * 60 * 1000);
  });

  test('a token issued for another user cannot be redeemed by the signed-in user', async () => {
    const token = await issueOAuthState(USER, store);
    const result = await consumeOAuthState(token, OTHER, store);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('user_mismatch');
  });

  test('a token can only be redeemed once', async () => {
    const token = await issueOAuthState(USER, store);
    const first = await consumeOAuthState(token, USER, store);
    expect(first.ok).toBe(true);
    const second = await consumeOAuthState(token, USER, store);
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.reason).toBe('already_used');
  });

  test('an unknown nonce is refused', async () => {
    const token = createStateToken(USER, 'never-saved');
    const result = await consumeOAuthState(token, USER, store);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('already_used');
  });
});

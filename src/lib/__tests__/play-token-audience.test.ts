import { describe, test, expect, beforeAll } from 'bun:test';
import { mintPlayToken, verifyPlayToken, playTokenConfigured } from '@/lib/play-token';

beforeAll(() => { process.env.PLAY_TOKEN_SECRET = 'play-token-test-secret-at-least-32-chars-long'; });

function forge(payload: Record<string, unknown>): string {
  const crypto = require('node:crypto');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', process.env.PLAY_TOKEN_SECRET!).update(body).digest('base64url');
  return `${body}.${sig}`;
}

describe('play token audience and expiry', () => {
  test('a minted token carries the play audience and verifies', () => {
    const token = mintPlayToken('user-files', 'a/b.mp4', 'user-1')!;
    const payload = verifyPlayToken(token);
    expect(payload).not.toBeNull();
    expect(payload!.a).toBe('play');
    expect(payload!.u).toBe('user-1');
  });

  test('a correctly signed token without the audience is refused', () => {
    const token = forge({ b: 'user-files', p: 'a/b.mp4', u: 'user-1', e: Math.floor(Date.now() / 1000) + 60 });
    expect(verifyPlayToken(token)).toBeNull();
  });

  test('a token with a foreign audience is refused', () => {
    const token = forge({ a: 'download', b: 'user-files', p: 'a/b.mp4', u: 'user-1', e: Math.floor(Date.now() / 1000) + 60 });
    expect(verifyPlayToken(token)).toBeNull();
  });

  test('an expired token is refused', () => {
    const token = forge({ a: 'play', b: 'user-files', p: 'a/b.mp4', u: 'user-1', e: Math.floor(Date.now() / 1000) - 1 });
    expect(verifyPlayToken(token)).toBeNull();
  });

  test('a tampered signature is refused', () => {
    const token = mintPlayToken('user-files', 'a/b.mp4', 'user-1')!;
    const [body] = token.split('.');
    expect(verifyPlayToken(`${body}.AAAA`)).toBeNull();
  });

  test('a rotated secret invalidates a token minted before it', () => {
    const old = mintPlayToken('user-files', 'a/b.mp4', 'user-1')!;
    expect(verifyPlayToken(old)).not.toBeNull();
    process.env.PLAY_TOKEN_SECRET = 'a-different-play-token-secret-32-chars-min';
    expect(verifyPlayToken(old)).toBeNull();
    expect(playTokenConfigured()).toBe(true);
  });
});

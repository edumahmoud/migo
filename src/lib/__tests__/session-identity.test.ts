import { describe, it, expect } from 'bun:test';
import type { NextRequest } from 'next/server';
import {
  readTokenClaims,
  readAccessToken,
  sessionVerdict,
  SESSION_CONFLICT_MESSAGE,
} from '@/lib/session-identity';

const b64url = (value: unknown) =>
  Buffer.from(JSON.stringify(value), 'utf8').toString('base64')
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** A token shaped like a Supabase access token (header.payload.signature). */
const token = (payload: Record<string, unknown>) =>
  `${b64url({ alg: 'HS256', typ: 'JWT' })}.${b64url(payload)}.signature`;

const request = (init: { authorization?: string; cookies?: Array<{ name: string; value: string }> }) =>
  ({
    headers: new Headers(init.authorization ? { authorization: init.authorization } : {}),
    cookies: { getAll: () => init.cookies ?? [] },
  }) as unknown as NextRequest;

describe('readTokenClaims', () => {
  it('reads the session id and issue time out of the token', () => {
    const claims = readTokenClaims(token({ session_id: 'sess-1', iat: 1765000000, sub: 'u1' }));
    expect(claims.sessionId).toBe('sess-1');
    expect(claims.issuedAt).toBe(1765000000);
  });

  it('handles a payload whose length is not a multiple of four', () => {
    // 'ab' encodes to 'YWI' after padding is dropped, the shape JWTs actually use.
    const claims = readTokenClaims(token({ session_id: 'ab', iat: 1 }));
    expect(claims.sessionId).toBe('ab');
  });

  it('returns nulls instead of throwing on anything it cannot parse', () => {
    for (const bad of [null, undefined, '', 'not-a-jwt', 'a.!!!.c', 'a.' + b64url('x') + '.c']) {
      expect(readTokenClaims(bad as string | null)).toEqual({ sessionId: null, issuedAt: null });
    }
  });

  it('does not invent a session id when the claim is missing or not a string', () => {
    expect(readTokenClaims(token({ iat: 5 })).sessionId).toBeNull();
    expect(readTokenClaims(token({ session_id: 12 })).sessionId).toBeNull();
    expect(readTokenClaims(token({ session_id: '' })).sessionId).toBeNull();
  });
});

describe('readAccessToken', () => {
  const t = token({ session_id: 'sess-1' });

  it('prefers the Authorization header', () => {
    expect(readAccessToken(request({ authorization: `Bearer ${t}` }))).toBe(t);
  });

  it('falls back to the Supabase session cookie', () => {
    expect(readAccessToken(request({ cookies: [{ name: 'sb-xyz-auth-token', value: JSON.stringify({ access_token: t }) }] }))).toBe(t);
  });

  it('reads the cookie when it is base64-wrapped or an array (chunked) value', () => {
    const wrapped = 'base64-' + Buffer.from(JSON.stringify({ access_token: t }), 'utf8').toString('base64');
    expect(readAccessToken(request({ cookies: [{ name: 'sb-xyz-auth-token', value: wrapped }] }))).toBe(t);
    expect(readAccessToken(request({ cookies: [{ name: 'sb-xyz-auth-token', value: JSON.stringify([{ access_token: t }]) }] }))).toBe(t);
  });

  it('puts a chunked session cookie back together', () => {
    // Supabase splits a cookie that outgrows 4KB into .0, .1, … in that order.
    const whole = JSON.stringify({ access_token: t });
    const first = whole.slice(0, 20);
    const second = whole.slice(20);
    expect(readAccessToken(request({
      cookies: [
        { name: 'sb-xyz-auth-token.1', value: second },
        { name: 'sb-xyz-auth-token.0', value: first },
      ],
    }))).toBe(t);
  });

  it('returns null when there is no token at all', () => {
    expect(readAccessToken(request({}))).toBeNull();
    expect(readAccessToken(request({ authorization: 'Basic abc' }))).toBeNull();
    expect(readAccessToken(request({ cookies: [{ name: 'other', value: 'x' }] }))).toBeNull();
  });
});

describe('sessionVerdict', () => {
  it('never refuses when the database could not answer (fail-open)', () => {
    for (const mode of ['off', 'log', 'enforce'] as const) {
      expect(sessionVerdict(mode, null)).toBe('allow');
    }
  });

  it('lets the same session through in every mode — refresh and a second tab are not a conflict', () => {
    for (const mode of ['off', 'log', 'enforce'] as const) {
      for (const outcome of ['same', 'registered', 'replaced', 'takeover'] as const) {
        expect(sessionVerdict(mode, outcome)).toBe('allow');
      }
    }
  });

  it('only refuses a conflicting or revoked session when the policy enforces', () => {
    expect(sessionVerdict('log', 'conflict-logged')).toBe('allow-and-log');
    expect(sessionVerdict('enforce', 'conflict-logged')).toBe('allow-and-log');
    expect(sessionVerdict('log', 'refused')).toBe('allow-and-log');
    expect(sessionVerdict('enforce', 'refused')).toBe('refuse');
    expect(sessionVerdict('log', 'revoked')).toBe('allow-and-log');
    expect(sessionVerdict('enforce', 'revoked')).toBe('refuse');
  });

  it('allows everything when the policy is off', () => {
    expect(sessionVerdict('off', 'refused')).toBe('allow');
    expect(sessionVerdict('off', 'revoked')).toBe('allow');
    expect(sessionVerdict('off', 'conflict-logged')).toBe('allow');
  });

  it('has a message that says what to do next', () => {
    expect(SESSION_CONFLICT_MESSAGE).toContain('جهاز آخر');
    expect(SESSION_CONFLICT_MESSAGE.length).toBeGreaterThan(20);
  });
});

import { describe, it, expect } from 'bun:test';
import {
  refuseLocalSession,
  endOtherSessionsAndContinue,
  type RefusalDeps,
} from '@/lib/session-refusal-client';

function deps(overrides: Partial<RefusalDeps> = {}) {
  const calls = { signOut: 0, cleared: 0, reloaded: 0, urls: [] as string[] };
  const base: RefusalDeps = {
    signOutLocal: async () => { calls.signOut += 1; },
    clearStoredTokens: () => { calls.cleared += 1; },
    fetchJson: async (url) => { calls.urls.push(url); return { ok: true, status: 200, body: { success: true, sessions: [] } }; },
    reload: () => { calls.reloaded += 1; },
    ...overrides,
  };
  return { base, calls };
}

describe('refuseLocalSession', () => {
  it('returns the server message and drops the local session', async () => {
    const { base, calls } = deps();
    const res = new Response(JSON.stringify({ error: 'حسابك مفتوح على جهاز آخر الآن.' }), { status: 401 });
    const message = await refuseLocalSession(res, base);
    expect(message).toBe('حسابك مفتوح على جهاز آخر الآن.');
    expect(calls.signOut).toBe(1);
    expect(calls.cleared).toBe(1);
  });

  it('still signs out when the body is not JSON', async () => {
    const { base, calls } = deps();
    const res = new Response('not json', { status: 401 });
    const message = await refuseLocalSession(res, base);
    expect(message).toBeNull();
    expect(calls.signOut).toBe(1);
  });

  it('ignores an empty error string', async () => {
    const { base } = deps();
    const res = new Response(JSON.stringify({ error: '   ' }), { status: 401 });
    expect(await refuseLocalSession(res, base)).toBeNull();
  });
});

describe('endOtherSessionsAndContinue', () => {
  it('ends the other active sessions and reloads', async () => {
    const { base, calls } = deps({
      fetchJson: async (url) => {
        calls.urls.push(url);
        if (url === '/api/auth/sessions') {
          return {
            ok: true, status: 200,
            body: { success: true, sessions: [
              { id: 'a', current: true, isActive: true },
              { id: 'b', current: false, isActive: true },
            ] },
          };
        }
        return { ok: true, status: 200, body: { success: true, ended: 1 } };
      },
    });
    const result = await endOtherSessionsAndContinue(base);
    expect(result).toEqual({ action: 'reloaded', ended: 1 });
    expect(calls.urls).toEqual(['/api/auth/sessions', '/api/auth/sessions/revoke-others']);
    expect(calls.reloaded).toBe(1);
    expect(calls.signOut).toBe(0);
  });

  it('goes to the login screen when nothing else is open', async () => {
    const { base, calls } = deps();
    const result = await endOtherSessionsAndContinue(base);
    expect(result).toEqual({ action: 'signed-out', reason: 'no-other-session' });
    expect(calls.signOut).toBe(1);
    expect(calls.reloaded).toBe(0);
  });

  it('goes to the login screen when the revoke call fails', async () => {
    const { base, calls } = deps({
      fetchJson: async (url) => {
        calls.urls.push(url);
        if (url === '/api/auth/sessions') {
          return { ok: true, status: 200, body: { sessions: [{ id: 'b', current: false, isActive: true }] } };
        }
        return { ok: false, status: 500, body: null };
      },
    });
    const result = await endOtherSessionsAndContinue(base);
    expect(result).toEqual({ action: 'signed-out', reason: 'failed' });
    expect(calls.signOut).toBe(1);
    expect(calls.reloaded).toBe(0);
  });

  it('survives a network error on the list call', async () => {
    const { base, calls } = deps({
      fetchJson: async () => { throw new Error('offline'); },
    });
    const result = await endOtherSessionsAndContinue(base);
    expect(result).toEqual({ action: 'signed-out', reason: 'failed' });
    expect(calls.signOut).toBe(1);
  });
});

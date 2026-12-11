/**
 * The client side of a refused session.
 *
 * The server answers 401 when another device holds the account (v272). Two things
 * have to happen here, and neither may leave the student stuck: the local token is
 * dropped so the app shows the login screen, and the student gets a way out — end the
 * session holding the account and carry on, or sign in again from here.
 *
 * Everything here takes its side effects as dependencies so it can be tested without
 * a browser.
 */

import { supabase } from '@/lib/supabase';

export interface RefusalDeps {
  signOutLocal: () => Promise<unknown>;
  clearStoredTokens: () => void;
  fetchJson: (url: string, init?: RequestInit) => Promise<{ ok: boolean; status: number; body: unknown }>;
  reload: () => void;
}

function clearStoredTokens(): void {
  try {
    if (typeof window === 'undefined') return;
    for (const k of Object.keys(localStorage)) {
      if (k.startsWith('sb-') && k.includes('-auth-token')) localStorage.removeItem(k);
    }
  } catch {
    /* storage can be unavailable; nothing to do about it here */
  }
}

const defaultDeps: RefusalDeps = {
  signOutLocal: () => supabase.auth.signOut({ scope: 'local' }),
  clearStoredTokens,
  fetchJson: async (url, init) => {
    const res = await fetch(url, init);
    let body: unknown = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    return { ok: res.ok, status: res.status, body };
  },
  reload: () => {
    if (typeof window !== 'undefined') window.location.reload();
  },
};

type SessionRow = { id?: string; current?: boolean; isActive?: boolean };

/**
 * Drop the local session after the server refused it, and return the server's own
 * explanation so the screen can show it. Never throws.
 */
export async function refuseLocalSession(
  res: Response,
  deps: Pick<RefusalDeps, 'signOutLocal' | 'clearStoredTokens'> = defaultDeps,
): Promise<string | null> {
  let message: string | null = null;
  try {
    const body = (await res.clone().json()) as { error?: string };
    if (typeof body?.error === 'string' && body.error.trim()) message = body.error.trim();
  } catch {
    /* not JSON — keep the generic screen */
  }
  try {
    await deps.signOutLocal();
    deps.clearStoredTokens();
  } catch {
    /* ignore */
  }
  return message;
}

export type ConflictEscape =
  | { action: 'reloaded'; ended: number }
  | { action: 'signed-out'; reason: 'no-other-session' | 'failed' };

/**
 * «اقفل الجلسة التانية وكمّل».
 *
 * The devices routes are reachable even for a refused session — that is exactly why
 * they are exempt from the check — so this lists the account's sessions and ends the
 * one holding it, then reloads. When there is nothing else active, or the calls fail,
 * the honest answer is the login screen: never a dead end.
 */
export async function endOtherSessionsAndContinue(deps: RefusalDeps = defaultDeps): Promise<ConflictEscape> {
  const signOut = async (reason: 'no-other-session' | 'failed'): Promise<ConflictEscape> => {
    try {
      await deps.signOutLocal();
    } catch {
      /* ignore */
    }
    deps.clearStoredTokens();
    return { action: 'signed-out', reason };
  };

  let list: Awaited<ReturnType<RefusalDeps['fetchJson']>>;
  try {
    list = await deps.fetchJson('/api/auth/sessions');
  } catch {
    return signOut('failed');
  }
  const sessions = (list.body as { sessions?: SessionRow[] } | null)?.sessions;
  const others = Array.isArray(sessions) ? sessions.filter((s) => s && s.isActive !== false && !s.current) : [];
  if (!list.ok || others.length === 0) return signOut('no-other-session');

  try {
    const res = await deps.fetchJson('/api/auth/sessions/revoke-others', { method: 'POST' });
    if (!res.ok) return signOut('failed');
    const ended = Number((res.body as { ended?: number } | null)?.ended ?? others.length);
    deps.reload();
    return { action: 'reloaded', ended: Number.isFinite(ended) ? ended : others.length };
  } catch {
    return signOut('failed');
  }
}

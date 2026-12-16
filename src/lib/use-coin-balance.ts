'use client';

import { useEffect, useState } from 'react';
import { getCachedAuthHeaders } from '@/lib/client-auth';

/**
 * The caller's coin balance for chrome that shows it (the profile menu).
 *
 * One request per session, shared through module scope: the header mounts on every page, and a
 * per-mount fetch would put a coins call on every navigation. Nothing is requested at all until
 * the coins feature says it is enabled, so a deployment without the flag makes no call.
 */
let cachedBalance: number | null = null;
let inflight: Promise<number | null> | null = null;

/** Everything currently showing the balance: the header chip, the coins page, the plans sheet. */
const listeners = new Set<() => void>();

/**
 * Tell every mounted reader that the balance may have changed. The cached value is dropped first,
 * so the next read goes to the server instead of replaying the old number.
 */
export function notifyCoinsChanged(): void {
  cachedBalance = null;
  inflight = null;
  listeners.forEach((listener) => listener());
}

/**
 * The endpoints that spend coins. A successful call to one of them means the balance just moved,
 * so the chip refreshes on its own instead of waiting for a reload.
 */
const METERED_ENDPOINTS = [
  '/api/gemini/summary',
  '/api/gemini/quiz',
  '/api/gemini/translate',
  '/api/gemini/evaluate',
  '/api/gemini/explain',
  '/api/files/extract-pdf-vlm',
];

let fetchWatched = false;

/**
 * Watch metered calls once per page. This is a single hook into fetch rather than an edit in every
 * surface that calls an AI endpoint, so a new metered tool cannot forget to refresh the chip.
 */
export function watchMeteredFetches(): void {
  if (fetchWatched || typeof window === 'undefined') return;
  fetchWatched = true;
  const original = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await original(input, init);
    try {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (response.ok && METERED_ENDPOINTS.some((path) => url.includes(path))) {
        notifyCoinsChanged();
      }
    } catch {
      // A refresh signal must never break the call it is watching.
    }
    return response;
  };
}

/** Let a surface that already read the balance (the coins page) seed this one. */
export function primeCoinBalance(value: number): void {
  cachedBalance = value;
}

async function readBalance(): Promise<number | null> {
  try {
    const headers = await getCachedAuthHeaders();
    const res = await fetch('/api/coins/balance', { headers });
    if (!res.ok) return null;
    const json = (await res.json()) as { balance?: number };
    return Number(json.balance ?? 0);
  } catch {
    return null;
  }
}

/**
 * The caller's balance, kept live.
 *
 * It re-reads when a metered call or a credited top-up says the balance moved, when the tab comes
 * back into view (the usual moment a credit made elsewhere becomes visible), and, only while a
 * coins surface asks for it through pollMs, on a slow timer that is skipped whenever the tab is
 * hidden. Nothing polls when the surface is closed.
 */
export function useCoinBalance(enabled: boolean, ready: boolean = true, pollMs: number = 0): number | null {
  const [balance, setBalance] = useState<number | null>(cachedBalance);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    const listener = () => setVersion((v) => v + 1);
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }, []);

  useEffect(() => {
    if (!enabled || !ready) return;
    // The first pass may answer from the session cache; every later pass is a real read.
    if (version === 0 && cachedBalance !== null) {
      setBalance(cachedBalance);
      return;
    }
    let cancelled = false;
    void readBalance().then((value) => {
      // A null here means the read failed, not that the balance is zero: keep it uncached so the
      // next read tries again instead of showing a wrong figure.
      if (value !== null) cachedBalance = value;
      inflight = null;
      if (!cancelled) setBalance(value);
    });
    return () => { cancelled = true; };
  }, [enabled, ready, version]);

  useEffect(() => {
    if (!enabled || !ready) return;
    const onVisible = () => {
      if (document.visibilityState === 'visible') notifyCoinsChanged();
    };
    document.addEventListener('visibilitychange', onVisible);
    const timer = pollMs > 0
      ? window.setInterval(() => {
          if (document.visibilityState === 'visible') notifyCoinsChanged();
        }, pollMs)
      : null;
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      if (timer !== null) window.clearInterval(timer);
    };
  }, [enabled, ready, pollMs]);

  return balance;
}

/** Re-read the balance now (after a credited top-up) and let every mounted reader see it. */
export function useCoinBalanceRefresh(): () => void {
  return notifyCoinsChanged;
}

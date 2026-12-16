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

/** Let a surface that already read the balance (the coins page) seed this one. */
export function primeCoinBalance(value: number): void {
  cachedBalance = value;
}

export function useCoinBalance(enabled: boolean, ready: boolean = true): number | null {
  const [balance, setBalance] = useState<number | null>(cachedBalance);

  useEffect(() => {
    if (!enabled || !ready) return;
    if (cachedBalance !== null) {
      setBalance(cachedBalance);
      return;
    }
    let cancelled = false;
    inflight = inflight ?? (async () => {
      try {
        const headers = await getCachedAuthHeaders();
        const res = await fetch('/api/coins/balance', { headers });
        if (!res.ok) return null;
        const json = (await res.json()) as { balance?: number };
        return Number(json.balance ?? 0);
      } catch {
        return null;
      }
    })();
    void inflight.then((value) => {
      // A null here means the read failed, not that the balance is zero: keep it uncached so the
      // next mount tries again instead of hiding the chip for the whole session.
      if (value !== null) cachedBalance = value;
      inflight = null;
      if (!cancelled) setBalance(value);
    });
    return () => { cancelled = true; };
  }, [enabled, ready]);

  return balance;
}

/** Re-read the balance now (after a credited top-up) and let every mounted reader see it. */
export function useCoinBalanceRefresh(): () => void {
  const [, force] = useState(0);
  return () => {
    cachedBalance = null;
    inflight = null;
    force((n) => n + 1);
  };
}

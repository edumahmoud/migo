'use client';

import { useEffect, useState } from 'react';
import { getCachedAuthHeaders } from '@/lib/client-auth';

/**
 * Whether the Coins entry should appear for this user.
 *
 * Default is off: the menu item shows only after the server says the feature is enabled for this
 * environment, so a deployment without the flag never shows a coin page that cannot work.
 * One request per page load, cached for the session in module scope.
 *
 * `ready` is the signed-in user id (or any truthy value once the session is restored). The check
 * waits for it: asking before the session is back returns 401, and caching that as "coins off"
 * hid the coin chip for the whole session on a fresh page load.
 */
let cached: boolean | null = null;

/** Let a surface that already learned the flag (the coins overview) prime the menu check. */
export function primeCoinsEnabled(value: boolean): void {
  cached = value;
}

export function useCoinsEnabled(ready: boolean = true): boolean {
  const [enabled, setEnabled] = useState<boolean>(cached ?? false);

  useEffect(() => {
    if (!ready) return;
    if (cached !== null) {
      setEnabled(cached);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const headers = await getCachedAuthHeaders();
        const res = await fetch('/api/coins/status', { headers });
        if (!res.ok) return; // A refusal is not an answer: leave the flag unknown and try again.
        const json = (await res.json()) as { enabled?: boolean };
        cached = json.enabled === true;
        if (!cancelled) setEnabled(cached);
      } catch {
        // Network failure: leave it unknown rather than caching "off" for the session.
      }
    })();
    return () => { cancelled = true; };
  }, [ready]);

  return enabled;
}

'use client';

import { useEffect, useState } from 'react';
import { getCachedAuthHeaders } from '@/lib/client-auth';

/**
 * Whether the Coins entry should appear for this user.
 *
 * Default is off: the menu item shows only after the server says the feature is enabled for this
 * environment, so a deployment without the flag never shows a coin page that cannot work.
 * One request per page load, cached for the session in module scope.
 */
let cached: boolean | null = null;

/** Let a surface that already learned the flag (the coins overview) prime the menu check. */
export function primeCoinsEnabled(value: boolean): void {
  cached = value;
}

export function useCoinsEnabled(): boolean {
  const [enabled, setEnabled] = useState<boolean>(cached ?? false);

  useEffect(() => {
    if (cached !== null) return;
    let cancelled = false;
    (async () => {
      try {
        const headers = await getCachedAuthHeaders();
        const res = await fetch('/api/coins/status', { headers });
        const json = (await res.json()) as { enabled?: boolean };
        cached = json.enabled === true;
      } catch {
        cached = false;
      }
      if (!cancelled) setEnabled(cached === true);
    })();
    return () => { cancelled = true; };
  }, []);

  return enabled;
}

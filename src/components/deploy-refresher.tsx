'use client';

import { useEffect, useRef } from 'react';

/**
 * Keeps long-lived sessions (PWA / Capacitor APK webview) on the current deploy:
 * polls /api/version every 5 minutes and whenever the app becomes visible, and
 * reloads once when the deployed version changes. The first fetched version is
 * the baseline, so only a real new deploy triggers a reload — never a loop.
 */
export default function DeployRefresher() {
  const base = useRef<string | null>(null);

  useEffect(() => {
    const check = async () => {
      try {
        const r = await fetch('/api/version', { cache: 'no-store' });
        if (!r.ok) return;
        const j = (await r.json()) as { v?: string };
        const v = j?.v;
        if (!v || v === 'dev') return;
        if (base.current === null) { base.current = v; return; }
        if (v !== base.current) window.location.reload();
      } catch {
        // offline or transient — next poll retries
      }
    };
    void check();
    const iv = setInterval(() => void check(), 5 * 60 * 1000);
    const onVisible = () => { if (document.visibilityState === 'visible') void check(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { clearInterval(iv); document.removeEventListener('visibilitychange', onVisible); };
  }, []);

  return null;
}

'use client';

import { useEffect, useRef, useState } from 'react';

/**
 * Watches /api/version so a long-lived session (PWA / Capacitor webview) can
 * learn that a newer deploy exists — WITHOUT reloading the app.
 *
 * It used to call `window.location.reload()` the moment the commit sha changed,
 * which pulled the page out from under whoever was working in it. Now a new
 * version simply applies the next time the app is opened or navigated, and the
 * only reload this component can cause is the one the person taps themselves.
 * The first fetched version is the baseline, so only a real new deploy is news.
 */
export default function DeployRefresher() {
  const base = useRef<string | null>(null);
  const [updateAvailable, setUpdateAvailable] = useState(false);

  useEffect(() => {
    const check = async () => {
      try {
        const r = await fetch('/api/version', { cache: 'no-store' });
        if (!r.ok) return;
        const j = (await r.json()) as { v?: string };
        const v = j?.v;
        if (!v || v === 'dev') return;
        if (base.current === null) { base.current = v; return; }
        if (v !== base.current) setUpdateAvailable(true);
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

  if (!updateAvailable) return null;

  return (
    <div dir="rtl" className="pointer-events-none fixed inset-x-0 bottom-3 z-[60] flex justify-center px-3 print:hidden">
      <div className="pointer-events-auto flex max-w-full items-center gap-2 rounded-full border border-sky-200 bg-white/95 px-3 py-1.5 text-[11px] text-sky-900 shadow-md dark:border-sky-900/50 dark:bg-slate-900/95 dark:text-sky-200">
        <span className="truncate">يتوفر تحديث للتطبيق، ويُطبَّق عند فتحه من جديد.</span>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="shrink-0 rounded-full bg-sky-600 px-2.5 py-1 text-[11px] font-medium text-white dark:bg-white/10 dark:border dark:border-border dark:text-foreground"
        >
          تحديث الآن
        </button>
        <button
          type="button"
          onClick={() => setUpdateAvailable(false)}
          aria-label="إغلاق"
          className="shrink-0 rounded-full px-1 text-sm leading-none text-sky-700/70 dark:text-foreground/70"
        >
          ×
        </button>
      </div>
    </div>
  );
}

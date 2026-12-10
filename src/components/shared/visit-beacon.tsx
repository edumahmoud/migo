'use client';

import { useEffect } from 'react';
import { usePathname } from 'next/navigation';
import { isNativeApp } from '@/lib/platform/native-shell';

const SESSION_KEY = 'attendo_visits_sent';

/** One anonymous id per install, the same idea as the PWA install id. */
function deviceId(): string {
  try {
    let id = localStorage.getItem('attendo_device_id');
    if (!id) {
      id =
        typeof crypto !== 'undefined' && crypto.randomUUID
          ? crypto.randomUUID()
          : 'd-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
      localStorage.setItem('attendo_device_id', id);
    }
    return id;
  } catch {
    return '';
  }
}

/** What this session already sent, so a re-render is not a second visit. */
function alreadySent(key: string): boolean {
  try {
    const raw = sessionStorage.getItem(SESSION_KEY);
    const sent: string[] = raw ? JSON.parse(raw) : [];
    if (sent.includes(key)) return true;
    sent.push(key);
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(sent.slice(-40)));
    return false;
  } catch {
    return false;
  }
}

/**
 * Counts one visit per page per session, for the admin's daily-visits card.
 *
 * Runs in the site and inside the app (the app is a webview, and `platform`
 * tells the two apart). It never blocks anything: `sendBeacon` hands the request
 * to the browser and returns, and a failure here is invisible to the visitor.
 */
export default function VisitBeacon() {
  const pathname = usePathname();

  useEffect(() => {
    if (typeof window === 'undefined' || !pathname) return;
    // The payment return page and the auth callback are not pages a visitor
    // chose to open; counting them would inflate the numbers.
    if (pathname.startsWith('/payment/return') || pathname.startsWith('/auth/')) return;

    const platform = isNativeApp() ? 'app' : 'web';
    const key = `${platform}:${pathname}`;
    if (alreadySent(key)) return;

    const payload = JSON.stringify({ path: pathname, platform, device_id: deviceId() });
    try {
      if (navigator.sendBeacon) {
        navigator.sendBeacon('/api/visits', new Blob([payload], { type: 'application/json' }));
        return;
      }
    } catch {
      // fall through to fetch
    }
    void fetch('/api/visits', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload,
      keepalive: true,
    }).catch(() => {});
  }, [pathname]);

  return null;
}

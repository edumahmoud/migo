'use client';

import { useEffect } from 'react';
import { useAuthStore } from '@/stores/auth-store';

const KEY = 'attendo_pwa_id';

function pwaId(): string {
  try {
    let id = localStorage.getItem(KEY);
    if (!id) {
      id = (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : 'p-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 12));
      localStorage.setItem(KEY, id);
    }
    return id;
  } catch { return ''; }
}

/**
 * Counts installed web apps (PWA, any OS): reports once per session when the site runs as an installed app
 * (standalone display mode, or iOS "Add to Home Screen"), and when the browser fires "appinstalled".
 * Never runs inside the Android app (that one is counted in the devices registry). Fails silently.
 */
export default function PwaInstallTracker() {
  const userId = useAuthStore((s) => s.user?.id);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
    if (cap?.isNativePlatform?.()) return;
    const send = async (event: 'launch' | 'installed') => {
      try {
        const installId = pwaId();
        if (!installId) return;
        let headers: Record<string, string> = {};
        if (userId) {
          try { const { getCachedAuthHeaders } = await import('@/lib/client-auth'); headers = await getCachedAuthHeaders(); } catch { /* anonymous */ }
        }
        await fetch('/api/app/pwa-ping', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...headers },
          body: JSON.stringify({ installId, event, touch: navigator.maxTouchPoints > 1 }),
          keepalive: true,
        });
      } catch { /* ignore */ }
    };
    const standalone = window.matchMedia?.('(display-mode: standalone)').matches || (navigator as unknown as { standalone?: boolean }).standalone === true;
    if (standalone) {
      let done = false;
      try { done = sessionStorage.getItem('attendo_pwa_pinged') === '1'; sessionStorage.setItem('attendo_pwa_pinged', '1'); } catch { /* ignore */ }
      if (!done) void send('launch');
    }
    const onInstalled = () => { void send('installed'); };
    window.addEventListener('appinstalled', onInstalled);
    return () => window.removeEventListener('appinstalled', onInstalled);
  }, [userId]);

  return null;
}

'use client';

import { useEffect, useState } from 'react';
import { useAuthStore } from '@/stores/auth-store';
import { ensureDeviceId } from '@/lib/device-id';

interface CapacitorLike {
  isNativePlatform?: () => boolean;
  nativePromise?: (plugin: string, method: string, options?: unknown) => Promise<{ version?: string }>;
}

/**
 * Inside the Android app only: report this device once per launch (anonymous device ID, no login needed),
 * then show what the admin set for it: an update-required screen or an in-app notice.
 * Fails open: any error leaves the app usable. Renders nothing in a normal browser.
 */
export default function AppDeviceGate() {
  const userId = useAuthStore((s) => s.user?.id);
  const [state, setState] = useState<'ok' | 'update'>('ok');
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const cap = (window as unknown as { Capacitor?: CapacitorLike }).Capacitor;
    if (!cap?.isNativePlatform?.()) return;
    let cancelled = false;
    (async () => {
      try {
        const deviceId = ensureDeviceId();
        if (!deviceId) return;
        let appVersion = '';
        try { appVersion = (await cap.nativePromise?.('App', 'getInfo'))?.version || ''; } catch { /* ignore */ }
        let headers: Record<string, string> = {};
        if (userId) {
          try { const { getCachedAuthHeaders } = await import('@/lib/client-auth'); headers = await getCachedAuthHeaders(); } catch { /* anonymous */ }
        }
        let nativeId = '';
        try { nativeId = (window as unknown as { AttendoNative?: { getDeviceId?: () => string } }).AttendoNative?.getDeviceId?.() || ''; } catch { /* old app */ }
        let info: unknown = null;
        try { const raw = (window as unknown as { AttendoNative?: { getDeviceInfo?: () => string } }).AttendoNative?.getDeviceInfo?.(); if (raw) info = JSON.parse(raw); } catch { /* old app */ }
        const res = await fetch('/api/app/ping', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...headers },
          body: JSON.stringify({ deviceId, nativeId, appVersion, info }),
        });
        const j = await res.json();
        if (cancelled) return;
        if (j?.forceUpdate) {
          setState('update');
          // Same in-app updater dialog as a normal update (download + install inside the app), in forced mode.
          try { (window as unknown as { AttendoNative?: { forceUpdate?: () => void } }).AttendoNative?.forceUpdate?.(); } catch { /* old app */ }
        }
        else setState('ok');
        let seen = '';
        try { seen = localStorage.getItem('attendo_notice_seen') || ''; } catch { /* ignore */ }
        setNotice(j?.notice && j.notice !== seen ? String(j.notice) : null);
      } catch { /* fail open */ }
    })();
    return () => { cancelled = true; };
  }, [userId]);

  if (state === 'ok') {
    if (!notice) return null;
    return (
      <div dir="rtl" className="fixed inset-x-3 top-3 z-[99998] rounded-xl border bg-card p-4 text-sm shadow-lg">
        <p className="mb-3 whitespace-pre-wrap">{notice}</p>
        <button
          className="rounded-lg bg-primary px-4 py-1.5 text-xs font-semibold text-primary-foreground"
          onClick={() => { try { localStorage.setItem('attendo_notice_seen', notice); } catch { /* ignore */ } setNotice(null); }}
        >
          حسناً
        </button>
      </div>
    );
  }
  return (
    <div dir="rtl" className="fixed inset-0 z-[99999] flex flex-col items-center justify-center gap-4 bg-background p-8 text-center">
      <h1 className="text-xl font-bold">تحديث إجباري</h1>
      <p className="max-w-sm text-sm text-muted-foreground">
        يلزم تحديث التطبيق للمتابعة. اضغط «تحديث الآن» في نافذة التحديث التي ستظهر.
      </p>
    </div>
  );
}

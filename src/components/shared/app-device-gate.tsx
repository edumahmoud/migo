'use client';

import { useEffect, useState } from 'react';
import { useAuthStore } from '@/stores/auth-store';
import { ensureDeviceId } from '@/lib/device-id';
import { callNativeNoWait, hasNativeListener, legacyNative, nativeGet } from '@/lib/native-bridge';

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
  const [notice, setNotice] = useState<string | null>(null);
  const [blocked, setBlocked] = useState(false);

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
        type DeviceBridge = { getDeviceId?: () => string; getDeviceInfo?: () => string; getFcmToken?: () => string };
        const nativeId = await nativeGet('AttendoNative', 'getDeviceId', () => legacyNative<DeviceBridge>()?.getDeviceId?.());
        let info: unknown = null;
        try {
          const raw = await nativeGet('AttendoNative', 'getDeviceInfo', () => legacyNative<DeviceBridge>()?.getDeviceInfo?.());
          if (raw) info = JSON.parse(raw);
        } catch { /* old app */ }
        const fcmToken = await nativeGet('AttendoNative', 'getFcmToken', () => legacyNative<DeviceBridge>()?.getFcmToken?.());
        const res = await fetch('/api/app/ping', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...headers },
          body: JSON.stringify({ deviceId, nativeId, appVersion, info, fcmToken }),
        });
        const j = await res.json();
        if (cancelled) return;
        setBlocked(j?.blocked === true);
        if (j?.forceUpdate) {
          // Same in-app updater dialog as a normal update (download + install inside the app), in forced mode.
          try {
            if (hasNativeListener()) callNativeNoWait('AttendoNative', 'forceUpdate');
            else legacyNative<{ forceUpdate?: () => void }>()?.forceUpdate?.();
          } catch { /* old app */ }
        }
        let seen = '';
        try { seen = localStorage.getItem('attendo_notice_seen') || ''; } catch { /* ignore */ }
        setNotice(j?.notice && j.notice !== seen ? String(j.notice) : null);
      } catch { /* fail open */ }
    })();
    return () => { cancelled = true; };
  }, [userId]);

  // Forced update is shown only by the native in-app updater dialog (it blocks the app until the update runs).
  // No web overlay: an old app without it, or a device already on the newest release, is never trapped.
  if (blocked) {
    return (
      <div dir="rtl" className="fixed inset-0 z-[99999] flex items-center justify-center bg-background p-6 text-center">
        <div className="max-w-sm space-y-3">
          <h1 className="text-xl font-bold text-destructive">هذا الجهاز محظور</h1>
          <p className="text-sm text-muted-foreground">تم حظر هذا الجهاز من استخدام التطبيق. إذا كنت ترى أن هذا خطأ، فتواصل مع الإدارة.</p>
        </div>
      </div>
    );
  }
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

'use client';

/**
 * Persistent "back to the app" banner.
 *
 * After a Paymob payment made inside the Android app, the student ends up in
 * an external browser on our own URL (see src/lib/app-return.ts). The toast we
 * used to show for 30 seconds was easy to miss, and once it expired there was
 * no way back into the app. This banner stays until the student taps it or
 * dismisses it.
 *
 * It listens for APP_RETURN_EVENT so the page that detects the payment
 * callback (src/app/page.tsx) can raise it without either side sharing state.
 */

import { useEffect, useState } from 'react';
import { Smartphone, X } from 'lucide-react';
import { useTranslations } from '@/i18n/use-translations';
import { appReturnIntentUrl } from '@/lib/app-return';

export const APP_RETURN_EVENT = 'attendo:app-return';

/** Survives a reload of the return page, so the way back does not disappear. */
const STORAGE_KEY = 'attendo:app-return-pending';

export default function AppReturnBanner() {
  const { t, direction } = useTranslations();
  const [open, setOpen] = useState(false);
  const [href, setHref] = useState('');

  useEffect(() => {
    const reveal = () => {
      try {
        setHref(appReturnIntentUrl(window.location.host));
      } catch {
        return;
      }
      setOpen(true);
    };
    const show = () => {
      try { window.sessionStorage.setItem(STORAGE_KEY, '1'); } catch { /* private mode */ }
      reveal();
    };
    let pending = false;
    try { pending = window.sessionStorage.getItem(STORAGE_KEY) === '1'; } catch { pending = false; }
    if (pending) reveal();
    window.addEventListener(APP_RETURN_EVENT, show);
    return () => window.removeEventListener(APP_RETURN_EVENT, show);
  }, []);

  const dismiss = () => {
    setOpen(false);
    try { window.sessionStorage.removeItem(STORAGE_KEY); } catch { /* private mode */ }
  };

  if (!open) return null;

  return (
    <div dir={direction} className="fixed inset-x-0 top-0 z-[120] px-3 pt-3">
      <div className="mx-auto flex max-w-xl items-center gap-3 rounded-xl border border-sky-200 bg-white/95 p-3 shadow-lg dark:border-border dark:bg-none dark:bg-card">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-sky-50 text-sky-700 dark:bg-white/15 dark:border dark:border-border dark:text-foreground">
          <Smartphone className="h-5 w-5" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-sky-800 dark:text-foreground">{t('student.payment.openAppTitle')}</p>
          <p className="text-xs text-muted-foreground">{t('student.payment.openAppDesc')}</p>
        </div>
        <a
          href={href}
          className="shrink-0 rounded-lg bg-sky-700 px-3 py-2 text-xs font-bold text-white hover:bg-sky-800 dark:bg-white/10 dark:border dark:border-border dark:text-foreground"
        >
          {t('student.payment.openApp')}
        </a>
        <button
          type="button"
          onClick={dismiss}
          aria-label={t('common.close')}
          className="shrink-0 rounded-md p-1 text-muted-foreground hover:bg-muted"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}

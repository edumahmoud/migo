'use client';

import { useSyncExternalStore } from 'react';
import { Download } from 'lucide-react';
import { useTranslations } from '@/i18n/use-translations';
import { isNativeApp } from '@/lib/platform/native-shell';

// The host surface is fixed for the lifetime of the page. Keep the link off
// the server markup so it cannot flash inside the APK during hydration.
const subscribeToHost = () => () => {};
const hideUntilHydrated = () => true;

/**
 * The way in for someone who has not installed the app yet.
 *
 * Until now the only link to /download/apk lived inside the app's update card, so a
 * visitor on the login screen had nothing to press: the site could be read and never
 * used on a phone. The link is quiet (one line, below the form) because the page's job
 * is still to sign people in.
 */
export default function AppDownloadLink() {
  const { t } = useTranslations('common');
  const hideDownloadLink = useSyncExternalStore(subscribeToHost, isNativeApp, hideUntilHydrated);

  if (hideDownloadLink) return null;

  return (
    <div className="mt-4 flex flex-wrap items-center justify-center gap-2 text-xs text-muted-foreground">
      <span>{t('downloadAppHint')}</span>
      <a
        href="/download/apk?src=site"
        className="inline-flex items-center gap-1.5 rounded-full border border-teal-600/40 bg-teal-50 px-3 py-1 text-xs font-semibold text-teal-800 transition-colors hover:bg-teal-100 dark:border-teal-400/50 dark:bg-teal-400/10 dark:text-teal-200 dark:hover:bg-teal-400/20"
      >
        <Download className="h-3.5 w-3.5" />
        {t('downloadApp')}
      </a>
    </div>
  );
}

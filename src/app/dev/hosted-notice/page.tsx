'use client';

/**
 * DEV ONLY — visual preview of the hosted-redirect notice.
 *
 * Renders the real `HostedCheckoutNotice` so its copy and layout can be
 * screenshotted without a gateway that lacks an embedded form. Not reachable in
 * production builds (returns null).
 */

import { useEffect } from 'react';
import HostedCheckoutNotice from '@/components/student/hosted-checkout-notice';
import { useLocaleStore } from '@/i18n/locale-store';

export default function HostedNoticePreviewPage() {
  useEffect(() => {
    useLocaleStore.getState().setLocale('ar');
  }, []);

  if (process.env.NODE_ENV === 'production') return null;

  return (
    <div className="min-h-screen bg-slate-100">
      <style>{`nextjs-portal,[data-nextjs-toast],[data-nextjs-dev-tools-button],[data-nextjs-dialog]{display:none!important}`}</style>
      <style>{`*,*::before,*::after{animation-duration:0s!important;animation-delay:0s!important;transition:none!important}`}</style>
      <HostedCheckoutNotice open onContinue={() => undefined} onClose={() => undefined} />
    </div>
  );
}

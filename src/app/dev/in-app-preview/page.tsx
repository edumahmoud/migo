'use client';

/**
 * DEV ONLY — visual preview of the in-app payment sheet.
 *
 * Renders the real `InAppCheckoutSheet` with a MOCK Paymob Pixel script
 * (`/dev/paymob-pixel-mock.js`), so the sheet's layout and states can be
 * screenshotted without a real public key and without any Paymob call.
 *
 * Query params:
 *   state=ready (default) | loading | failed | confirming
 *   variant=bank (default) | full
 *   wallet=1 shows the mobile-wallet tab
 * Not reachable in production builds (404).
 */

import { useEffect, useState } from 'react';
import InAppCheckoutSheet from '@/components/student/in-app-checkout-sheet';
import { useLocaleStore } from '@/i18n/locale-store';

export default function InAppPreviewPage() {
  const [flags, setFlags] = useState<null | { state: string; variant: string; frame: string | null; wallet: boolean }>(null);

  useEffect(() => {
    // The app is Arabic-first; pin it so previews match what students see.
    useLocaleStore.getState().setLocale('ar');
    const params = new URLSearchParams(window.location.search);
    const state = params.get('state') ?? 'ready';
    const variant = params.get('variant') ?? 'bank';
    const frame = params.get('frame');
    const w = window as unknown as Record<string, unknown>;
    if (state === 'loading') w.__MOCK_PIXEL_DELAY__ = 60000;
    if (state === 'failed') w.__MOCK_PIXEL_FAIL__ = true;
    if (state === 'confirming') w.__MOCK_PIXEL_AUTOPAY__ = 400;
    if (state === 'valid') w.__MOCK_PIXEL_CARD_VALID__ = true;
    w.__MOCK_PIXEL_VARIANT__ = variant;
    setFlags({ state, variant, frame, wallet: params.get('wallet') === '1' });
  }, []);

  // Never shipped: the route renders nothing in a production build.
  if (process.env.NODE_ENV === 'production') return null;
  if (!flags) return <div className="min-h-screen bg-slate-100" />;

  // A phone-width harness: Chrome headless cannot make a window narrower than
  // 500 CSS px, so previews at 390/360 render inside an iframe of that width.
  if (flags.frame) {
    const inner = new URLSearchParams(window.location.search);
    inner.delete('frame');
    inner.set('embedded', '1');
    const [fw, fh] = flags.frame.split('x');
    const frameW = Number(fw) || 390;
    const frameH = Number(fh) || 844;
    return (
      <div dir="ltr" style={{ position: 'fixed', top: 0, left: 0, width: frameW, height: frameH, overflow: 'hidden' }}>
        <iframe
          src={`/dev/in-app-preview?${inner.toString()}`}
          title="preview"
          style={{ width: frameW, height: frameH, border: 0, display: 'block' }}
        />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-100">
      {/* Hide Next's dev overlay/badge so previews are clean. */}
      <style>{`nextjs-portal,[data-nextjs-toast],[data-nextjs-dev-tools-button],[data-nextjs-dialog]{display:none!important}`}</style>
      <style>{`*,*::before,*::after{animation-duration:0s!important;animation-delay:0s!important;transition:none!important}`}</style>
      {/* Always the mock here: this page exists to be screenshotted without Paymob. */}
      <InAppCheckoutSheet
        open
        clientSecret="cs_mock_preview"
        publicKey="pk_mock_preview"
        orderId={undefined}
        amountLabel="400.00 EGP"
        courseLabel="دورة ICT — الصف الثالث"
        variant={(flags.variant === 'full' ? 'full' : 'bank')}
        pixelScriptUrl="/dev/paymob-pixel-mock.js"
        walletAvailable={flags.wallet}
        onPaid={() => undefined}
        onClose={() => undefined}
        onUseHostedCheckout={() => undefined}
      />
    </div>
  );
}

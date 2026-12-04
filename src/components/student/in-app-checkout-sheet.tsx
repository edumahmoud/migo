'use client';

/**
 * InAppCheckoutSheet — واجهة الدفع جوه التطبيق (Paymob Pixel).
 *
 * Renders Paymob's embedded card form inside a dialog on our own page, so the
 * student pays without leaving the app (the Android app shows this same page in
 * its WebView). Card only: Paymob's Pixel renders cards, Google Pay and Apple
 * Pay; wallets stay on the hosted checkout.
 *
 * Truth rules:
 *   - The form never decides that a payment succeeded. `afterPaymentComplete`
 *     is UI only; the order is confirmed by polling the server, which in turn
 *     only trusts the HMAC-verified webhook.
 *   - If the Pixel script cannot load, we do not guess — we offer the hosted
 *     checkout instead.
 *   - The secret key never reaches this file; only the public key and the
 *     per-order client secret.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { CreditCard, Loader2, ShieldCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useTranslations } from '@/i18n/use-translations';
import { getCachedAuthHeaders } from '@/lib/client-auth';

// Paymob's sample loads `@latest` from jsDelivr. The env override exists so the
// dev preview (/dev/in-app-preview) can point at a local mock instead; in
// production it is unset and the real SDK is used.
const PIXEL_SCRIPT =
  (process.env.NEXT_PUBLIC_PAYMOB_PIXEL_SCRIPT ?? '').trim() ||
  'https://cdn.jsdelivr.net/npm/paymob-pixel@latest/main.js';
const USING_MOCK_PIXEL = Boolean((process.env.NEXT_PUBLIC_PAYMOB_PIXEL_SCRIPT ?? '').trim());
const PIXEL_STYLES = USING_MOCK_PIXEL
  ? []
  : [
      'https://cdn.jsdelivr.net/npm/paymob-pixel@latest/styles.css',
      'https://cdn.jsdelivr.net/npm/paymob-pixel@latest/main.css',
    ];

/** AttenDo teal, matching the app's identity. */
const BRAND = '#0d9488';

interface PixelOptions {
  publicKey: string;
  clientSecret: string;
  paymentMethods: string[];
  elementId: string;
  disablePay?: boolean;
  showSaveCard?: boolean;
  forceSaveCard?: boolean;
  cardValidationChanged?: (isValid: boolean) => void;
  beforePaymentComplete?: () => void | Promise<void>;
  afterPaymentComplete?: (response: unknown) => void | Promise<void>;
  customStyle?: Record<string, string>;
}

declare global {
  interface Window {
    Pixel?: new (options: PixelOptions) => unknown;
  }
}

export interface InAppCheckoutSheetProps {
  open: boolean;
  clientSecret: string;
  publicKey: string;
  /** Order being paid — used to confirm the payment server-side. */
  orderId?: string;
  amountLabel: string;
  onPaid: () => void;
  onClose: () => void;
  /** Offered when the embedded form cannot load: the hosted checkout. */
  onUseHostedCheckout: () => void;
}

type Phase = 'loading' | 'ready' | 'confirming' | 'paid' | 'failed';

/** Load a <script>/<link> once per page and resolve when it is ready. */
function loadOnce(tag: 'script' | 'link', url: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const existing = document.querySelector(`[data-paymob-pixel="${url}"]`);
    if (existing) {
      resolve();
      return;
    }
    const el = document.createElement(tag);
    el.setAttribute('data-paymob-pixel', url);
    if (tag === 'script') {
      (el as HTMLScriptElement).src = url;
      (el as HTMLScriptElement).type = 'module';
      el.addEventListener('load', () => resolve());
      el.addEventListener('error', () => reject(new Error('script_load_failed')));
    } else {
      (el as HTMLLinkElement).rel = 'stylesheet';
      (el as HTMLLinkElement).href = url;
      el.addEventListener('load', () => resolve());
      el.addEventListener('error', () => resolve()); // a missing stylesheet must not block payment
    }
    document.head.appendChild(el);
  });
}

export default function InAppCheckoutSheet({
  open,
  clientSecret,
  publicKey,
  orderId,
  amountLabel,
  onPaid,
  onClose,
  onUseHostedCheckout,
}: InAppCheckoutSheetProps) {
  const { t, isRTL } = useTranslations();
  const [phase, setPhase] = useState<Phase>('loading');
  const containerId = 'paymob-elements-in-app';
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const paidRef = useRef(false);

  const stopPolling = useCallback(() => {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  const markPaid = useCallback(() => {
    if (paidRef.current) return;
    paidRef.current = true;
    stopPolling();
    setPhase('paid');
    onPaid();
  }, [onPaid, stopPolling]);

  // Confirm with the server. The browser callback only says "Paymob is done";
  // the order is paid when the webhook has said so.
  const startConfirming = useCallback(() => {
    setPhase((p) => (p === 'paid' ? p : 'confirming'));
    if (!orderId || pollRef.current) return;
    let attempts = 0;
    pollRef.current = setInterval(async () => {
      attempts += 1;
      try {
        const res = await fetch(`/api/student/orders/${orderId}`, { headers: await getCachedAuthHeaders() });
        const json = (await res.json()) as { success?: boolean; order?: { status?: string } };
        if (json.success && json.order?.status === 'paid') {
          markPaid();
          return;
        }
      } catch {
        // network blip — keep waiting
      }
      // ~5 minutes of patience, then stop and let the student retry.
      if (attempts >= 100) stopPolling();
    }, 3000);
  }, [orderId, markPaid, stopPolling]);

  // Mount Pixel when the sheet opens.
  useEffect(() => {
    if (!open) {
      stopPolling();
      return;
    }
    paidRef.current = false;
    setPhase('loading');
    let cancelled = false;

    (async () => {
      try {
        await Promise.all(PIXEL_STYLES.map((href) => loadOnce('link', href)));
        await loadOnce('script', PIXEL_SCRIPT);
        // The script is a module: wait briefly for the global to appear.
        for (let i = 0; i < 40 && !window.Pixel; i += 1) {
          await new Promise((r) => setTimeout(r, 250));
        }
        if (cancelled) return;
        if (!window.Pixel) throw new Error('pixel_unavailable');
        // Re-create the container so a second attempt starts clean.
        const host = document.getElementById(containerId);
        if (host) host.innerHTML = '';
        new window.Pixel({
          publicKey,
          clientSecret,
          paymentMethods: ['card'],
          elementId: containerId,
          showSaveCard: false,
          forceSaveCard: false,
          afterPaymentComplete: () => {
            startConfirming();
          },
          customStyle: {
            Direction: isRTL ? 'rtl' : 'ltr',
            Color_Primary: BRAND,
            Radius_Border: '10',
            Font_Family: 'inherit',
            ...(isRTL
              ? {
                  Label_Text: 'بيانات البطاقة',
                  Placeholder_Text: 'أدخل البيانات',
                  Button_Text: 'ادفع الآن',
                  Error_Text: 'تحقق من البيانات',
                }
              : {}),
          },
        });
        if (!cancelled) setPhase('ready');
      } catch {
        if (!cancelled) setPhase('failed');
      }
    })();

    return () => {
      cancelled = true;
      stopPolling();
    };
  }, [open, clientSecret, publicKey, isRTL, startConfirming, stopPolling]);

  const busy = phase === 'loading' || phase === 'confirming' || phase === 'paid';

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && phase !== 'paid') onClose();
      }}
    >
      <DialogContent className="sm:max-w-md" dir={isRTL ? 'rtl' : 'ltr'}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <CreditCard className="h-4 w-4 text-teal-600" />
            {t('paymentSummary.inApp.title')}
          </DialogTitle>
          <DialogDescription>{t('paymentSummary.inApp.subtitle')}</DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <div className="flex items-center justify-between rounded-lg border border-border/60 bg-muted/40 px-3 py-2">
            <span className="text-xs text-muted-foreground">{t('paymentSummary.inApp.amount')}</span>
            <span dir="ltr" className="font-mono text-sm font-semibold">{amountLabel}</span>
          </div>

          {phase === 'failed' ? (
            <div className="space-y-3">
              <p className="text-sm text-rose-700 dark:text-rose-400">{t('paymentSummary.inApp.loadFailed')}</p>
              <Button variant="outline" className="w-full" onClick={onUseHostedCheckout}>
                {t('paymentSummary.inApp.openHosted')}
              </Button>
            </div>
          ) : (
            <>
              <div id={containerId} className="min-h-[180px]" />
              {phase === 'loading' && (
                <p className="flex items-center justify-center gap-2 py-2 text-xs text-muted-foreground">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  {t('paymentSummary.inApp.loading')}
                </p>
              )}
              {phase === 'confirming' && (
                <p className="flex items-center justify-center gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  {t('paymentSummary.inApp.confirming')}
                </p>
              )}
              {phase === 'paid' && (
                <p className="rounded-lg bg-emerald-50 px-3 py-2 text-xs text-emerald-800 dark:bg-emerald-900/20 dark:text-emerald-300">
                  {t('paymentSummary.inApp.paid')}
                </p>
              )}
            </>
          )}

          <p className="flex items-start gap-1.5 text-[11px] leading-relaxed text-muted-foreground">
            <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-teal-600" />
            {t('paymentSummary.inApp.securityNote')}
          </p>
          {phase !== 'paid' && (
            <Button variant="ghost" size="sm" className="w-full" onClick={onClose} disabled={busy && phase === 'confirming'}>
              {t('paymentSummary.inApp.close')}
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

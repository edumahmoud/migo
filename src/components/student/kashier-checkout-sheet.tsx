'use client';

/**
 * Embedded checkout for a gateway that has no in-page SDK (Kashier).
 *
 * The gateway's own hosted page is rendered in an iframe, so the card fields
 * never touch our DOM and the PCI scope stays the gateway's. The page talks to
 * us with postMessage:
 *
 *   contentLoaded    the checkout is ready — drop the spinner
 *   paymentSuccess   the customer says they paid. NEVER trusted on its own:
 *                    it comes from the browser and can be forged or replayed,
 *                    so the server confirms the session before anything shows
 *                    as paid.
 *   urlRedirection   the checkout wants the top window at `redirectUrl`
 *                    (the 3DS return). Performing it is our job.
 *   closeIframe      the customer dismissed the checkout.
 *
 * Only messages from the gateway's own origin are considered.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, X } from 'lucide-react';
import { useTranslations } from '@/i18n/use-translations';
import { getCachedAuthHeaders } from '@/lib/client-auth';
import { type IframeCheckout } from '@/lib/payment/in-app-checkout';
import { readKashierMessage } from '@/lib/payment/kashier-iframe-messages';
import { InstitutionLogo } from '@/components/shared/institution-logo';

export interface KashierCheckoutSheetProps {
  checkout: IframeCheckout;
  /** The order this session belongs to — the server confirmation is per order. */
  orderId?: string | null;
  /**
   * Where the server confirms this session. The course rail is the default; the coins rail passes
   * its own endpoint so a top-up is confirmed against coin_orders and never against a course order.
   */
  confirmEndpoint?: string;
  /** What is being paid for, shown above the gateway page. */
  courseLabel?: string;
  /** The amount, shown above the gateway page. */
  amountLabel?: string;
  onClose: () => void;
  /** Called only after the server confirmed the payment. */
  onPaid: () => void;
}

type Phase = 'loading' | 'ready' | 'confirming' | 'unconfirmed' | 'failed';

export default function KashierCheckoutSheet({
  checkout,
  orderId,
  confirmEndpoint = '/api/student/orders/verify-after-redirect',
  courseLabel,
  amountLabel,
  onClose,
  onPaid,
}: KashierCheckoutSheetProps) {
  const { t, direction } = useTranslations();
  const [phase, setPhase] = useState<Phase>('loading');
  const confirming = useRef(false);
  const paid = useRef(false);

  const confirm = useCallback(async () => {
    if (confirming.current || paid.current) return;
    confirming.current = true;
    setPhase('confirming');
    try {
      const res = await fetch(confirmEndpoint, {
        method: 'POST',
        headers: await getCachedAuthHeaders(),
        body: JSON.stringify(orderId ? { orderId } : {}),
      });
      const json = (await res.json()) as { success?: boolean };
      if (json?.success) {
        paid.current = true;
        onPaid();
        return;
      }
      setPhase('unconfirmed');
    } catch {
      setPhase('unconfirmed');
    } finally {
      confirming.current = false;
    }
  }, [onPaid, orderId, confirmEndpoint]);

  // Safety net: the form is usable the moment it is on screen, whether or not
  // the gateway ever reports itself ready.
  // A fixed overlay only covers the viewport, so the page behind must not scroll while this is open.
  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = previous; };
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setPhase((current) => (current === 'loading' ? 'ready' : current));
    }, 8000);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const action = readKashierMessage(event.origin, event.data);
      switch (action.kind) {
        case 'ready':
          setPhase((current) => (current === 'loading' ? 'ready' : current));
          break;
        case 'paid':
          void confirm();
          break;
        case 'failed':
          setPhase('failed');
          break;
        case 'redirect':
          window.location.assign(action.url);
          break;
        case 'closed':
          onClose();
          break;
        default:
          break;
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [confirm, onClose]);

  // A confirmation that never comes back must not leave the student on a
  // spinner: the payment may well have gone through, so hand them the recheck
  // instead of an endless wait.
  useEffect(() => {
    if (phase !== 'confirming') return;
    const timer = window.setTimeout(() => {
      setPhase((current) => (current === 'confirming' ? 'unconfirmed' : current));
    }, 20000);
    return () => window.clearTimeout(timer);
  }, [phase]);

  // The gateway's `contentLoaded` postMessage is the clean signal, but it does
  // not always arrive (the page can finish loading before this listener is
  // attached). The frame's own load event is the fallback: once its document
  // is there the spinner has done its job, and a stuck spinner must never sit
  // over a checkout the student can already use.
  useEffect(() => {
    if (phase !== 'loading') return;
    const timer = window.setTimeout(() => {
      setPhase((current) => (current === 'loading' ? 'ready' : current));
    }, 12000);
    return () => window.clearTimeout(timer);
  }, [phase]);

  return (
    <div
      style={{ touchAction: 'manipulation', pointerEvents: 'auto' }}
      className="fixed inset-0 z-[60] flex h-[100dvh] w-full items-end justify-center overflow-hidden bg-slate-900/45 p-0 sm:items-center sm:p-6"
      dir={direction}
    >
      <div className="flex h-[96dvh] w-full max-w-2xl flex-col overflow-hidden rounded-t-3xl bg-background shadow-2xl ring-1 ring-black/5 sm:h-[88vh] sm:rounded-3xl">
        {/* Header: our own wordmark, then a plain-language summary of what is
            being paid. The gateway page below is theirs, so everything the
            student needs to recognise the purchase sits here. */}
        <div className="shrink-0 border-b border-border/60 px-4 pb-3 pt-3">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <InstitutionLogo boxClassName="h-9 w-9 rounded-xl shadow-sm" imgClassName="object-cover" />
              <div className="min-w-0">
                <p className="text-[15px] font-extrabold leading-tight text-foreground">AttenDo</p>
                <p className="truncate text-[11px] font-medium text-muted-foreground">
                  {t('paymentSummary.inApp.kashierTitle')}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label={t('paymentSummary.inApp.close')}
              className="rounded-full p-1.5 text-muted-foreground transition-colors hover:bg-muted"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="mt-2.5 rounded-xl border border-teal-100 bg-teal-50/60 px-3 py-2 dark:border-border dark:bg-card/60">
            {courseLabel && (
              <div className="flex items-baseline justify-between gap-3">
                <span className="text-[11px] font-semibold text-muted-foreground">
                  {t('paymentSummary.inApp.orderSummary')}
                </span>
                <span className="min-w-0 truncate text-[13px] font-bold text-foreground">{courseLabel}</span>
              </div>
            )}
            {amountLabel && (
              <div className="mt-2 flex items-baseline justify-between gap-3">
                <span className="text-[11px] font-semibold text-muted-foreground">
                  {t('paymentSummary.inApp.amount')}
                </span>
                <span dir="ltr" className="text-lg font-extrabold tabular-nums text-teal-700 dark:text-teal-400">
                  {amountLabel}
                </span>
              </div>
            )}
            <div className="mt-1.5 flex items-baseline justify-between gap-3">
              <span className="text-[11px] font-semibold text-muted-foreground">
                {t('paymentSummary.inApp.method')}
              </span>
              <span className="text-[12px] font-semibold text-foreground">
                {t('paymentSummary.inApp.cardMethod')} · {t('paymentSummary.inApp.walletMethod')}
              </span>
            </div>
          </div>
        </div>

        <div className="relative min-h-0 flex-1 bg-muted/30">
          <iframe
            title={t('paymentSummary.inApp.kashierTitle')}
            src={checkout.session_url}
            className="h-full w-full border-0 bg-white"
            allow="payment"
            onLoad={() => setPhase((current) => (current === 'loading' ? 'ready' : current))}
          />
          {/* The waiting layer must never swallow taps: it covers the form until
              the first load event, so a page that never fires one would leave the
              student tapping a dead overlay. */}
          {(phase === 'loading' || phase === 'confirming') && (
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-3 bg-background/80">
              <Loader2 className="h-6 w-6 animate-spin text-teal-700" />
              <p className="text-sm font-semibold text-foreground">
                {phase === 'confirming' ? t('paymentSummary.inApp.confirming') : t('paymentSummary.inApp.loading')}
              </p>
            </div>
          )}
        </div>

        {(phase === 'unconfirmed' || phase === 'failed') && (
          <div className="border-t border-amber-200 bg-amber-50 px-5 py-3.5 text-sm text-amber-900 dark:border-border dark:bg-white/5 dark:text-foreground">
            <p className="font-semibold">{t('paymentSummary.inApp.unconfirmedTitle')}</p>
            <p className="mt-1 leading-relaxed">{t('paymentSummary.inApp.unconfirmedBody')}</p>
            <button
              type="button"
              onClick={() => void confirm()}
              className="mt-2 rounded-lg border border-amber-300 px-3 py-1.5 text-xs font-bold text-amber-900 hover:bg-amber-100 dark:border-border dark:text-foreground dark:hover:bg-white/10"
            >
              {t('paymentSummary.inApp.recheck')}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

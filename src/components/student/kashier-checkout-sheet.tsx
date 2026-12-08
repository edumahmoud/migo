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

export interface KashierCheckoutSheetProps {
  checkout: IframeCheckout;
  /** The order this session belongs to — the server confirmation is per order. */
  orderId?: string | null;
  onClose: () => void;
  /** Called only after the server confirmed the payment. */
  onPaid: () => void;
}

type Phase = 'loading' | 'ready' | 'confirming' | 'unconfirmed';

export default function KashierCheckoutSheet({ checkout, orderId, onClose, onPaid }: KashierCheckoutSheetProps) {
  const { t, direction } = useTranslations();
  const [phase, setPhase] = useState<Phase>('loading');
  const confirming = useRef(false);
  const paid = useRef(false);

  const confirm = useCallback(async () => {
    if (confirming.current || paid.current) return;
    confirming.current = true;
    setPhase('confirming');
    try {
      const res = await fetch('/api/student/orders/verify-after-redirect', {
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
  }, [onPaid, orderId]);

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

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-4" dir={direction}>
      <div className="flex h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-t-2xl bg-background shadow-2xl sm:h-[85vh] sm:rounded-2xl">
        <div className="flex items-center justify-between border-b px-4 py-3">
          <p className="text-sm font-bold text-foreground">{t('paymentSummary.inApp.kashierTitle')}</p>
          <button type="button" onClick={onClose} aria-label={t('paymentSummary.inApp.close')} className="rounded-full p-1 text-muted-foreground hover:bg-muted">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="relative flex-1">
          <iframe
            title={t('paymentSummary.inApp.kashierTitle')}
            src={checkout.session_url}
            className="h-full w-full border-0"
            allow="payment"
          />
          {(phase === 'loading' || phase === 'confirming') && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-background/85">
              <Loader2 className="h-6 w-6 animate-spin text-sky-700" />
              <p className="text-sm font-semibold text-foreground">
                {phase === 'confirming' ? t('paymentSummary.inApp.confirming') : t('paymentSummary.inApp.loading')}
              </p>
            </div>
          )}
        </div>

        {phase === 'unconfirmed' && (
          <div className="border-t bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:bg-white/5 dark:text-foreground">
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

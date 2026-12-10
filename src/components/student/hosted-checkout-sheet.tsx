'use client';

/**
 * The gateway's own checkout page inside our sheet.
 *
 * Paymob's in-page SDK fetches its intention over XHR, and that fetch is
 * refused on the web (the browser never gets a readable response), which left
 * the sheet open with no fields. Their hosted checkout is the page they
 * guarantee, so on the web we show that page in an iframe inside the same
 * sheet the student already knows: same header, same summary, same wording.
 *
 * Nothing here trusts the page: the browser can be redirected anywhere, so a
 * return to our own origin only triggers a server confirmation, and "paid"
 * is decided by that confirmation alone.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, X } from 'lucide-react';
import { useTranslations } from '@/i18n/use-translations';
import { getCachedAuthHeaders } from '@/lib/client-auth';
import { InstitutionLogo } from '@/components/shared/institution-logo';

export interface HostedCheckoutSheetProps {
  /** The gateway's hosted checkout page. */
  checkoutUrl: string;
  /** The order the server confirms — the only source of a paid state. */
  orderId?: string | null;
  courseLabel?: string;
  amountLabel?: string;
  onClose: () => void;
  onPaid: () => void;
}

type Phase = 'loading' | 'ready' | 'confirming' | 'unconfirmed';

/** How long a confirmation may take before we hand the student the recheck. */
const CONFIRM_DEADLINE_MS = 20000;
/** A page that never fires load must not hold the spinner forever. */
const LOAD_FALLBACK_MS = 12000;

export default function HostedCheckoutSheet({
  checkoutUrl,
  orderId,
  courseLabel,
  amountLabel,
  onClose,
  onPaid,
}: HostedCheckoutSheetProps) {
  const { t, direction } = useTranslations();
  const [phase, setPhase] = useState<Phase>('loading');
  const frame = useRef<HTMLIFrameElement | null>(null);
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

  // A cross-origin frame's location is unreadable, so the moment it becomes
  // readable we are back on our own pages: that is the return from the bank.
  useEffect(() => {
    const timer = window.setInterval(() => {
      const win = frame.current?.contentWindow;
      if (!win) return;
      try {
        const href = win.location.href;
        if (href && href.startsWith(window.location.origin)) {
          window.clearInterval(timer);
          void confirm();
        }
      } catch {
        // still the gateway's page — nothing to read, keep watching
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [confirm]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setPhase((current) => (current === 'loading' ? 'ready' : current));
    }, LOAD_FALLBACK_MS);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (phase !== 'confirming') return;
    const timer = window.setTimeout(() => {
      setPhase((current) => (current === 'confirming' ? 'unconfirmed' : current));
    }, CONFIRM_DEADLINE_MS);
    return () => window.clearTimeout(timer);
  }, [phase]);

  return (
    <div style={{ touchAction: 'manipulation', pointerEvents: 'auto' }} className="fixed inset-0 z-[60] flex items-end justify-center bg-slate-900/45 p-0 sm:items-center sm:p-6" dir={direction}>
      <div className="flex h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-t-3xl bg-background shadow-2xl ring-1 ring-black/5 sm:h-[86vh] sm:rounded-3xl">
        <div className="border-b border-border/60 px-5 pb-4 pt-4">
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

          <div className="mt-3.5 rounded-2xl border border-teal-100 bg-teal-50/60 px-4 py-3 dark:border-border dark:bg-card/60">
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
          </div>
        </div>

        <div className="relative flex-1 bg-muted/30">
          <iframe
            ref={frame}
            title={t('paymentSummary.inApp.kashierTitle')}
            src={checkoutUrl}
            className="h-full w-full border-0 bg-white"
            allow="payment"
            onLoad={() => setPhase((current) => (current === 'loading' ? 'ready' : current))}
          />
          {(phase === 'loading' || phase === 'confirming') && (
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-3 bg-background/80">
              <Loader2 className="h-6 w-6 animate-spin text-teal-700" />
              <p className="text-sm font-semibold text-foreground">
                {phase === 'confirming' ? t('paymentSummary.inApp.confirming') : t('paymentSummary.inApp.loading')}
              </p>
            </div>
          )}
        </div>

        {phase === 'unconfirmed' && (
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

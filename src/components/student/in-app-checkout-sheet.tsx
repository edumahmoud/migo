'use client';

/**
 * InAppCheckoutSheet — واجهة الدفع جوه التطبيق.
 *
 * Card: Paymob's Pixel SDK draws its own card fields inside our container, so
 * card data never passes through our code. Wallet: the student types the wallet
 * number here, our server hands it to Paymob, and the student approves in the
 * wallet app while this sheet keeps waiting.
 *
 * Truth rules:
 *   - Nothing here decides that a payment succeeded. `afterPaymentComplete` is
 *     UI only; the order is confirmed by polling the server, which in turn only
 *     trusts the HMAC-verified webhook.
 *   - When the SDK cannot load we say so with a code and offer the hosted
 *     checkout — we never leave a spinner running forever.
 *   - Only the public key and the per-order client secret reach this file.
 *
 * The SDK is served from our own origin, pinned (`public/vendor/paymob-pixel`),
 * as a classic script. It used to come from a third-party CDN as a module,
 * which in a WebView fails silently: a blocked/slow CDN gives no load event, and
 * a module script is ignored outright by an older WebView — both looked like
 * "the form never appeared".
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, CreditCard, Loader2, ShieldCheck, Wallet, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { useTranslations } from '@/i18n/use-translations';
import { getCachedAuthHeaders } from '@/lib/client-auth';
import { isNativeApp, openExternal } from '@/lib/platform/native-shell';
import { normalizeWalletMsisdn, pixelScriptPath } from '@/lib/payment/in-app-checkout';
import { InstitutionLogo } from '@/components/shared/institution-logo';
import {
  getPaymentActionErrorMessage,
  initiatePayment,
  PaymentActionError,
} from '@/lib/student/payment-action';

// The dev preview points this at a local mock; production uses the vendored SDK.
const PIXEL_SCRIPT = (process.env.NEXT_PUBLIC_PAYMOB_PIXEL_SCRIPT ?? '').trim() || pixelScriptPath();
/** A WebView with a stalled connection never fires load or error — we must time out. */
const PIXEL_LOAD_TIMEOUT_MS = 15000;
/** A resolved mount that never draws a field is a failed load, not a ready form. */
const FORM_RENDER_TIMEOUT_MS = 20000;
/** How long we wait for the dialog's own container to exist before giving up. */
const CONTAINER_WAIT_MS = 2500;
/**
 * After the SDK says "Paymob is done", the order is only paid once the webhook
 * says so. A declined card never reaches that point, and the sheet used to spin
 * on the bank-verification line forever. Give the webhook a short window, then
 * settle the screen ourselves: the student gets a plain answer in well under 30s.
 */
const CONFIRM_DEADLINE_MS = 20000;
/** Poll cadence while confirming (the webhook usually lands in one or two ticks). */
const CONFIRM_POLL_MS = 2000;

/** AttenDo teal, matching the app's identity. */
const BRAND = '#0d9488';

export type InAppSheetVariant = 'bank' | 'full';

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
  customStyle?: Record<string, unknown>;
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
  /** What the student is paying for (course name), when known. */
  courseLabel?: string;
  /** Mobile wallet is only offered when the gateway has a wallet integration. */
  walletAvailable?: boolean;
  /** The method the student already picked in the summary dialog. */
  initialMethod?: Method;
  /** Dev preview only: point the loader at the local mock instead of the SDK. */
  pixelScriptUrl?: string;
  variant?: InAppSheetVariant;
  onPaid: () => void;
  onClose: () => void;
  /** Offered when the embedded form cannot load: the hosted checkout. */
  onUseHostedCheckout: () => void;
  /** Retry with a fresh gateway session instead of the dead one. */
  onRetryNewSession?: () => void;
}

type Phase = 'loading' | 'ready' | 'confirming' | 'awaiting_wallet' | 'paid' | 'failed' | 'declined';
type Method = 'card' | 'wallet';

// The dialog primitive caps its width at `calc(100% - 2rem)`, which left a
// gutter on a phone and squeezed the pay button until its label was clipped.
// `max-w-none!` is deliberate and must survive every variant: the phone sheet is
// full-bleed, and only the `sm` cap differs per variant.
// On a phone the sheet rises from the bottom like the Kashier one: rounded top
// corners and 85% height, so the page behind it stays visible and paying does
// not feel like leaving the app. Desktop keeps a centred card.
const SHELL =
  'inset-x-0 bottom-0 top-auto left-0 right-0 h-[85dvh] max-h-none! w-full max-w-none! translate-x-0 translate-y-0 rounded-t-3xl border-0 bg-white p-0 shadow-2xl overflow-hidden dark:bg-card ' +
  'sm:inset-x-auto sm:bottom-auto sm:left-1/2 sm:top-1/2 sm:h-[min(86dvh,660px)] sm:max-h-[86dvh]! sm:w-full sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-3xl sm:bg-white/95 sm:backdrop-blur-sm dark:sm:bg-card/95';

const SHELL_WIDE = `${SHELL} sm:max-w-2xl!`;

const SURFACE: Record<InAppSheetVariant, string> = {
  bank: SHELL_WIDE,
  full: `${SHELL} sm:max-w-md!`,
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Load the SDK once per page, as a classic script, and never hang.
 * Rejects with a reason the failure card turns into a code.
 */
function loadPixelScript(url: string, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const selector = `script[data-paymob-pixel="${url}"]`;
    const existing = document.querySelector(selector) as HTMLScriptElement | null;
    if (existing) {
      if (existing.dataset.paymobPixelReady === '1') {
        resolve();
        return;
      }
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener('error', () => reject(new Error('script_error')), { once: true });
      return;
    }
    const el = document.createElement('script');
    el.src = url;
    // NOT type="module": the bundle is a plain IIFE, and an old WebView simply
    // ignores module scripts without ever firing an error event.
    el.async = true;
    el.dataset.paymobPixel = url;
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };
    const timer = setTimeout(() => finish(() => reject(new Error('script_timeout'))), timeoutMs);
    el.addEventListener('load', () => {
      el.dataset.paymobPixelReady = '1';
      finish(resolve);
    });
    el.addEventListener('error', () => finish(() => reject(new Error('script_error'))));
    document.head.appendChild(el);
  });
}

/** The dialog mounts its content a beat after `open` flips; wait for the box. */
async function waitForContainer(id: string, timeoutMs: number, cancelled: () => boolean): Promise<HTMLElement | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (cancelled()) return null;
    const el = document.getElementById(id);
    if (el) return el;
    await sleep(60);
  }
  return null;
}

export default function InAppCheckoutSheet({
  open,
  clientSecret,
  publicKey,
  orderId,
  amountLabel,
  courseLabel,
  walletAvailable = false,
  initialMethod = 'card',
  pixelScriptUrl,
  variant = 'bank',
  onPaid,
  onClose,
  onUseHostedCheckout,
  onRetryNewSession,
}: InAppCheckoutSheetProps) {
  const { t, isRTL } = useTranslations();
  const [phase, setPhase] = useState<Phase>('loading');
  // Kept for the console log only: the student sees a plain sentence, not a code.
  const [, setFailure] = useState<string>('');
  // The only card signal Pixel exposes: whether the fields pass its own
  // validation. No brand, no digits, no name — by design.
  const [cardValid, setCardValid] = useState(false);
  const [method, setMethod] = useState<Method>(initialMethod);
  const [msisdn, setMsisdn] = useState('');
  const [walletBusy, setWalletBusy] = useState(false);
  const [walletError, setWalletError] = useState<string | null>(null);
  const [approvalUrl, setApprovalUrl] = useState<string | null>(null);
  // Bumped by the retry button: re-runs the mount effect on purpose.
  const [reloadKey, setReloadKey] = useState(0);
  // The card button hands the click to Paymob's iframe, which gives us nothing
  // back until the bank starts answering. Without this the student sees a dead
  // button and taps it again — so it disables and shows a spinner the moment it
  // is pressed, and releases itself if the iframe never responds.
  const [cardBusy, setCardBusy] = useState(false);
  const cardBusyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // One automatic hand-over to the hosted page per sheet, never a loop.
  const hostedFallbackUsed = useRef(false);
  // Silent remounts left before the student is told anything went wrong.
  const silentRemounts = useRef(0);

  const containerId = 'paymob-elements-in-app';
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const paidRef = useRef(false);
  // A payment that started means the iframe answered: drop the local busy flag
  // so the state machine (confirming/paid/declined) drives the button instead.
  useEffect(() => {
    if (phase !== 'ready' && cardBusy) setCardBusy(false);
  }, [phase, cardBusy]);
  useEffect(() => () => {
    if (cardBusyTimer.current) clearTimeout(cardBusyTimer.current);
  }, []);
  const pixelRef = useRef<{ pay?: () => void } | null>(null);
  // Pressing our button hands the click to the iframe, which gives nothing back
  // until the bank answers. Keep it busy until the state machine moves on, and
  // release it after 20s in case the iframe never answers at all.
  const startCardPayment = () => {
    if (cardBusy || phase !== 'ready' || !cardValid) return;
    setCardBusy(true);
    window.dispatchEvent(new Event('payFromOutside'));
    if (cardBusyTimer.current) clearTimeout(cardBusyTimer.current);
    cardBusyTimer.current = setTimeout(() => setCardBusy(false), 20000);
  };
  // Callbacks live in a ref so a parent re-render cannot restart the SDK.
  const callbacks = useRef({ onPaid, onClose });
  useEffect(() => {
    callbacks.current = { onPaid, onClose };
  }, [onPaid, onClose]);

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
    callbacks.current.onPaid();
  }, [stopPolling]);

  // Confirm with the server. The SDK callback only says "Paymob is done"; the
  // order is paid when the webhook has said so.
  const readOrderStatus = useCallback(async (): Promise<string | null> => {
    if (!orderId) return null;
    try {
      const res = await fetch(`/api/student/orders/${orderId}`, { headers: await getCachedAuthHeaders() });
      const json = (await res.json()) as { success?: boolean; order?: { status?: string } };
      return json.success && json.order?.status ? json.order.status : null;
    } catch {
      return null;
    }
  }, [orderId]);

  const startConfirming = useCallback(() => {
    if (!orderId || pollRef.current) return;
    const deadline = Date.now() + CONFIRM_DEADLINE_MS;
    let settling = false;
    pollRef.current = setInterval(async () => {
      if (settling) return;
      const status = await readOrderStatus();
      if (status === 'paid') {
        markPaid();
        return;
      }
      // The webhook already told us the card was refused: stop spinning now
      // instead of waiting out the deadline.
      if (status === 'failed' || status === 'cancelled' || status === 'expired') {
        stopPolling();
        setPhase('declined');
        return;
      }
      if (Date.now() >= deadline) {
        settling = true;
        stopPolling();
        // One last look: a slow webhook may have landed while we were deciding.
        const finalStatus = await readOrderStatus();
        if (finalStatus === 'paid') {
          markPaid();
          return;
        }
        setPhase('declined');
      }
    }, CONFIRM_POLL_MS);
  }, [orderId, markPaid, readOrderStatus, stopPolling]);

  // Mount Pixel when the sheet opens. Deps are primitives only.
  useEffect(() => {
    if (!open || method !== 'card') {
      stopPolling();
      return;
    }
    paidRef.current = false;
    setCardValid(false);
    setFailure('');
    setPhase('loading');
    let cancelled = false;

    (async () => {
      try {
        await loadPixelScript(pixelScriptUrl || PIXEL_SCRIPT, PIXEL_LOAD_TIMEOUT_MS);
        // A bundler-backed build defines the global a tick after `load`.
        for (let i = 0; i < 20 && !window.Pixel; i += 1) {
          await sleep(100);
          if (cancelled) return;
        }
        if (cancelled) return;
        // The wallet method is a different gateway integration (its own
        // intention), so the card form must not be built at all: with both on
        // screen the student saw card fields under the wallet tab and the
        // card form's validation rejected the wallet number.
        if (method !== 'card') {
          setPhase((p) => (p === 'loading' ? 'ready' : p));
          return;
        }
        if (!window.Pixel) throw new Error('no_global');
        const host = await waitForContainer(containerId, CONTAINER_WAIT_MS, () => cancelled);
        if (cancelled) return;
        if (!host) throw new Error('container_missing');
        // Re-create the container so a second attempt starts clean.
        host.innerHTML = '';
        pixelRef.current = new window.Pixel({
          publicKey,
          clientSecret,
          paymentMethods: ['card'],
          elementId: containerId,
          // Our own CTA carries the amount, so Paymob's button stays hidden and
          // we fire the documented `payFromOutside` event instead.
          // No save-card consent: the intention we create never asks Paymob to
          // vault the card and we have no saved-card flow, so the checkbox would
          // be decoration. Keep it off rather than collect a consent we can't honour.
          showSaveCard: false,
          disablePay: true,
          cardValidationChanged: (isValid: boolean) => setCardValid(Boolean(isValid)),
          afterPaymentComplete: () => {
            setPhase((p) => (p === 'paid' ? p : 'confirming'));
            startConfirming();
          },
          // Shapes follow Paymob's documented customStyle object (strings where
          // the SDK expects nested labels are ignored, which left the form in
          // English inside an Arabic sheet).
          customStyle: {
            Direction: isRTL ? 'rtl' : 'ltr',
            Color_Primary: BRAND,
            Radius_Border: '14',
            Font_Family: 'inherit',
            // Pixel's labels default to 14px inside a third-width field, which
            // clipped the security-code label. A slightly smaller label keeps
            // every label whole without shrinking the inputs themselves.
            Font_Size_Label: 12,
            Font_Size_Input_Fields: 16,
            ...(isRTL
              ? {
                  Label_Text: {
                    cardLabel: 'بيانات البطاقة',
                    savedCardsLabel: 'البطاقات المحفوظة',
                    cardEndingLabel: 'تنتهي بـ',
                  },
                  Placeholder_Text: {
                    holderName: 'الاسم على البطاقة',
                    cardNumber: 'رقم البطاقة',
                    expiryDate: 'سنة / شهر',
                    securityCode: 'الرمز الأمني',
                  },
                  Button_Text: {
                    viewSavedCardsBtn: 'عرض البطاقات المحفوظة',
                    addNewCardBtn: 'إضافة بطاقة جديدة',
                    payBtn: 'ادفع',
                  },
                }
              : {}),
          },
        }) as { pay?: () => void };
        if (!cancelled) setPhase('ready');
        // The SDK can resolve and still draw nothing: a cross-origin refusal
        // (the public key not allowing this domain) fails inside it silently,
        // leaving an empty sheet with a pay button that does nothing. Watch the
        // container once, and treat an empty one as a failed load so the sheet
        // offers the retry and the hosted way out.
        // One look after a fixed delay was wrong on a phone: the SDK resolves
        // long before Paymob's iframe reaches the DOM, so the check found an
        // empty container while the form was still on its way, remounted it,
        // and the third attempt gave up with «تعذر تحميل نموذج الدفع» (11 Dec).
        // Watch the container instead of guessing at one moment.
        const renderDeadline = Date.now() + FORM_RENDER_TIMEOUT_MS;
        const renderPoll = window.setInterval(() => {
          if (cancelled) { window.clearInterval(renderPoll); return; }
          const host = document.getElementById(containerId);
          const drawn = host ? host.querySelectorAll('input, iframe, select').length : 0;
          // A drawn form is a working form: whatever the SDK reported in the
          // background, the student can type in it, so the failure card never
          // covers it.
          if (drawn) { window.clearInterval(renderPoll); return; }
          if (Date.now() < renderDeadline) return;
          window.clearInterval(renderPoll);
          {
            console.error('[in-app-checkout] payment form drew nothing');
            // The SDK's first intention call can come back without CORS
            // headers; remounting draws it. Do that quietly, twice, so the
            // student never sees a failure for a form that just needed a
            // second try.
            if (silentRemounts.current < 2) {
              silentRemounts.current += 1;
              setPhase((p) => (p === 'failed' ? 'loading' : p));
              setReloadKey((n) => n + 1);
              return;
            }
            // The SDK can leave its own error text behind in the container; it
            // is raw English for a developer, so it never stays on screen.
            if (host) host.replaceChildren();
            setFailure('form_not_rendered');
            setPhase((p) => (p === 'ready' ? 'failed' : p));
            // Same hand-over as an init failure: a form that never drew must not
            // leave the student pressing retry on a session that will not draw.
            if (!hostedFallbackUsed.current) {
              hostedFallbackUsed.current = true;
              window.setTimeout(() => onUseHostedCheckout(), 2500);
            }
          }
        }, 1000);
      } catch (err) {
        if (cancelled) return;
        const reason = err instanceof Error && err.message ? err.message : 'init_failed';
        // Keep the reason reachable: on screen as a code, and in the WebView
        // console for whoever inspects the device.
        console.error('[in-app-checkout] payment form failed to load:', reason);
        // The SDK can throw after it has already drawn the fields (a background
        // call of its own fails while the form itself is fine). Only a sheet
        // with nothing in it is a failed load.
        const host = document.getElementById(containerId);
        const drawn = host ? host.querySelectorAll('input, iframe, select').length : 0;
        if (drawn > 0) {
          setPhase((p) => (p === 'loading' ? 'ready' : p));
          return;
        }
        host?.replaceChildren();
        if (silentRemounts.current < 2) {
          silentRemounts.current += 1;
          setPhase('loading');
          setReloadKey((n) => n + 1);
          return;
        }
        setFailure(reason);
        setPhase('failed');
        // A form that never drew must not leave the student pressing retry on
        // the same dead session: hand them the gateway's own page once.
        if (!hostedFallbackUsed.current) {
          hostedFallbackUsed.current = true;
          window.setTimeout(() => onUseHostedCheckout(), 2500);
        }
      }
    })();

  return () => {
      cancelled = true;
      stopPolling();
    };
  }, [open, method, clientSecret, publicKey, isRTL, reloadKey, pixelScriptUrl, startConfirming, stopPolling]);

  const walletNumber = normalizeWalletMsisdn(msisdn);
  const busy = phase === 'loading' || phase === 'confirming' || phase === 'awaiting_wallet' || phase === 'paid';

  const submitWallet = useCallback(async () => {
    if (!orderId) return;
    const number = normalizeWalletMsisdn(msisdn);
    if (!number) {
      setWalletError(t('paymentSummary.inApp.walletInvalid'));
      return;
    }
    setWalletBusy(true);
    setWalletError(null);
    try {
      const result = await initiatePayment(orderId, await getCachedAuthHeaders(), 'wallet', { msisdn: number });
      const walletRedirect = result.wallet?.approvalUrl ?? result.checkoutUrl ?? null;
      setApprovalUrl(walletRedirect);
      setPhase('awaiting_wallet');
      startConfirming();
      // The wallet app has to take over for the approval. Inside the app the
      // bridge hands the page to the system browser and the sheet stays on
      // screen; on the web the same tab navigates, exactly like the card's
      // bank step, so the student comes back to /payment/return. A new tab
      // opened after this await is blocked by the browser, and then the
      // student never sees the wallet page at all.
      if (walletRedirect) {
        if (isNativeApp()) {
          if (!openExternal(walletRedirect)) window.location.href = walletRedirect;
        } else {
          window.location.href = walletRedirect;
        }
      }
    } catch (err) {
      const message = err instanceof PaymentActionError
        ? getPaymentActionErrorMessage(err, t('paymentSummary.inApp.walletFailed'))
        : t('paymentSummary.inApp.walletFailed');
      setWalletError(message);
    } finally {
      setWalletBusy(false);
    }
  }, [msisdn, orderId, startConfirming, t]);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && phase !== 'paid') callbacks.current.onClose();
      }}
    >
      <DialogContent
        className={`${SURFACE[variant]} p-0`}
        dir={isRTL ? 'rtl' : 'ltr'}
        showCloseButton={false}
      >
        {/* Radix needs a title for screen readers; the visible one is in the bar below. */}
        <DialogTitle className="sr-only">{t('paymentSummary.inApp.title')}</DialogTitle>
        <DialogDescription className="sr-only">{t('paymentSummary.inApp.subtitle')}</DialogDescription>
        <div className="flex h-full min-h-0 flex-col bg-white dark:bg-card">
          {/* One bar, like the Kashier sheet: the wordmark and what this is, and a
              single X to close. No second title row. */}
          <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border/60 px-5 pb-3 pt-[max(0.75rem,env(safe-area-inset-top))]">
            <div className="flex min-w-0 items-center gap-2.5">
              <InstitutionLogo boxClassName="h-9 w-9 rounded-xl border border-primary/20 shadow-sm" imgClassName="object-cover" />
              <div className="min-w-0">
                <p className="text-[15px] font-extrabold leading-tight text-foreground">AttenDo</p>
                <p className="truncate text-[11px] font-medium text-muted-foreground">
                  {t('paymentSummary.inApp.tagline')}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => callbacks.current.onClose()}
              disabled={phase === 'confirming'}
              aria-label={t('paymentSummary.inApp.close')}
              className="shrink-0 rounded-full p-1.5 text-muted-foreground outline-none transition-colors hover:bg-muted disabled:opacity-50"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {/* One column at every width, like the Kashier sheet. */}
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
            <div className="flex min-h-full flex-col px-5 pb-4 pt-3.5">
              {/* What the student is paying for, and how much — before anything else. */}
              <div className="rounded-2xl border border-teal-100 bg-teal-50/60 px-4 py-3 dark:border-border dark:bg-card/60">
                <p className="text-[11px] font-semibold text-muted-foreground">
                  {t('paymentSummary.inApp.orderSummary')}
                </p>
                {courseLabel && (
                  <p className="mt-0.5 text-[16px] font-bold leading-snug text-gray-900 dark:text-foreground">
                    {courseLabel}
                  </p>
                )}
                <div className="mt-1.5 flex items-baseline justify-between gap-2">
                  <span className="text-[11px] font-semibold text-muted-foreground">
                    {t('paymentSummary.inApp.amount')}
                  </span>
                  <span dir="ltr" className="text-[22px] font-extrabold leading-none text-teal-700 dark:text-teal-400">
                    {amountLabel}
                  </span>
                </div>
                <div className="mt-1.5 flex items-baseline justify-between gap-2">
                  <span className="text-[11px] font-semibold text-muted-foreground">
                    {t('paymentSummary.inApp.method')}
                  </span>
                  <span className="text-[12px] font-semibold text-foreground">
                    {method === 'wallet'
                      ? t('paymentSummary.inApp.walletMethod')
                      : t('paymentSummary.inApp.cardMethod')}
                  </span>
                </div>
              </div>


              {/* The one method picker lives below the card; this column never
                  repeats it. If the form ever grows past the screen it scrolls
                  inside this box, so the button and the security note below
                  can never be pushed out of view. */}
              {/* The method the student came for is their choice, made here:
                  the card form and the wallet flow are two different
                  integrations on the gateway, so this switch is what decides
                  which one the server charges. */}
              {walletAvailable && (phase === 'loading' || phase === 'ready' || phase === 'failed') && (
                <div className="mt-3.5 inline-flex w-full rounded-xl border border-gray-200 bg-muted/40 p-1 dark:border-border" role="tablist">
                  {(['card', 'wallet'] as const).map((option) => (
                    <button
                      key={option}
                      type="button"
                      role="tab"
                      aria-selected={method === option}
                      onClick={() => {
                        setMethod(option);
                        setWalletError(null);
                        setPhase((p) => (p === 'failed' ? 'ready' : p));
                      }}
                      className={`flex-1 rounded-lg px-3 py-2 text-[13px] font-bold transition-colors ${
                        method === option
                          ? 'bg-card text-foreground shadow-sm'
                          : 'text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      {t(option === 'card' ? 'paymentSummary.inApp.cardTab' : 'paymentSummary.inApp.walletTab')}
                    </button>
                  ))}
                </div>
              )}

              {method === 'card' && (
                <div id={containerId} className="mt-3.5 min-h-[206px]" />
              )}

              <div className="mt-3.5">
                {phase === 'declined' ? (
                  /* The bank refused (or never answered): say so plainly, offer one
                     retry and a way out. No codes, no spinner. */
                  <div className="space-y-3 rounded-2xl border border-rose-100 bg-rose-50/60 p-4 dark:border-rose-900/30 dark:bg-rose-950/20">
                    <p className="text-[15px] font-semibold leading-relaxed text-rose-800 dark:text-rose-200">
                      {t('paymentSummary.inApp.declinedTitle')}
                    </p>
                    <p className="text-[13px] leading-relaxed text-rose-700/90 dark:text-rose-300/80">
                      {t('paymentSummary.inApp.declinedBody')}
                    </p>
                    <Button
                      className="h-14 w-full bg-teal-600 text-[17px] font-bold text-white hover:bg-teal-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 focus-visible:ring-offset-0"
                      onClick={() => {
                        if (onRetryNewSession) {
                          onRetryNewSession();
                          return;
                        }
                        setReloadKey((n) => n + 1);
                      }}
                    >
                      {t('paymentSummary.inApp.retry')}
                    </Button>
                    <button
                      type="button"
                      onClick={onClose}
                      className="w-full text-center text-[13px] font-semibold text-gray-500 underline underline-offset-4 dark:text-muted-foreground"
                    >
                      {t('paymentSummary.inApp.back')}
                    </button>
                  </div>
                ) : phase === 'failed' ? (
                  /* One sentence, one action. The technical reason stays in the
                     console for whoever inspects the device. */
                  <div className="space-y-3 rounded-2xl border border-rose-100 bg-rose-50/60 p-4 dark:border-rose-900/30 dark:bg-rose-950/20">
                    <p className="text-[15px] font-semibold leading-relaxed text-rose-800 dark:text-rose-200">
                      {t('paymentSummary.inApp.loadFailed')}
                    </p>
                    <p className="text-[13px] leading-relaxed text-rose-700/90 dark:text-rose-300/80">
                      {t('paymentSummary.inApp.loadFailedAction')}
                    </p>
                    <Button
                      className="h-14 w-full bg-teal-600 text-[17px] font-bold text-white hover:bg-teal-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 focus-visible:ring-offset-0"
                      onClick={() => {
                        // A form that failed to draw is retried on a fresh
                        // session: re-mounting the same one just redraws the
                        // dead page.
                        if (onRetryNewSession) {
                          onRetryNewSession();
                          return;
                        }
                        setReloadKey((n) => n + 1);
                      }}
                    >
                      {t('paymentSummary.inApp.retry')}
                    </Button>
                    <button
                      type="button"
                      onClick={onUseHostedCheckout}
                      className="w-full text-center text-[13px] font-semibold text-gray-500 underline underline-offset-4 dark:text-muted-foreground"
                    >
                      {t('paymentSummary.inApp.openHosted')}
                    </button>
                  </div>
                ) : method === 'wallet' ? (
                  <div className="space-y-2 rounded-2xl border border-gray-200 bg-white p-3.5 dark:border-border dark:bg-card">
                    <label
                      htmlFor="in-app-wallet-number"
                      className="block text-[14px] font-bold text-gray-900 dark:text-foreground"
                    >
                      {t('paymentSummary.inApp.walletNumber')}
                    </label>
                    <input
                      id="in-app-wallet-number"
                      dir="ltr"
                      inputMode="numeric"
                      autoComplete="tel"
                      placeholder="01xxxxxxxxx"
                      value={msisdn}
                      onChange={(event) => setMsisdn(event.target.value.replace(/[^\d+]/g, '').slice(0, 13))}
                      disabled={busy || walletBusy}
                      className="h-14 w-full rounded-xl border border-gray-200 bg-gray-50 text-center font-mono text-[18px] tracking-[0.08em] text-gray-900 outline-none focus:border-teal-400 focus:bg-white disabled:opacity-60 dark:border-border dark:bg-muted dark:text-foreground"
                    />
                    <p className="text-[12.5px] leading-relaxed text-gray-500 dark:text-muted-foreground">
                      {t('paymentSummary.inApp.walletHint')}
                    </p>
                    {walletError && (
                      <p className="text-[13px] font-semibold leading-relaxed text-rose-600 dark:text-rose-400">
                        {walletError}
                      </p>
                    )}
                  </div>
                ) : null}
              </div>

              <div className="mt-auto shrink-0 pt-2">
                {phase === 'loading' && (
                  <p className="mb-2 flex items-center justify-center gap-2 text-[13px] font-medium text-gray-500 dark:text-muted-foreground">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    {t('paymentSummary.inApp.loading')}
                  </p>
                )}
                {phase === 'confirming' && (
                  <p className="mb-2 flex items-center justify-center gap-2 rounded-xl bg-amber-50 px-3 py-2.5 text-[13px] font-semibold text-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    {t('paymentSummary.inApp.confirming')}
                  </p>
                )}
                {phase === 'awaiting_wallet' && (
                  <div className="mb-2 rounded-xl bg-amber-50 px-3 py-2.5 text-center text-[13px] font-semibold text-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
                    <span className="flex items-center justify-center gap-2">
                      <Loader2 className="h-4 w-4 animate-spin" />
                      {t('paymentSummary.inApp.walletAwaiting')}
                    </span>
                    {approvalUrl && (
                      <button
                        type="button"
                        onClick={() => openExternal(approvalUrl)}
                        className="mt-2 text-[13px] font-bold text-sky-700 underline underline-offset-2 dark:text-sky-300"
                      >
                        {t('paymentSummary.inApp.walletOpenApproval')}
                      </button>
                    )}
                  </div>
                )}
                {phase === 'paid' && (
                  <p className="mb-2 rounded-xl bg-emerald-50 px-3 py-3 text-center text-[15px] font-bold text-emerald-800 dark:bg-emerald-900/20 dark:text-emerald-300">
                    {t('paymentSummary.inApp.paid')}
                  </p>
                )}

                {/* One primary action per state. A failed load has its own
                    single button inside the failure card, so this one steps
                    aside instead of offering a second, identical-looking try. */}
                {phase !== 'failed' && phase !== 'declined' && phase !== 'paid' &&
                  (method === 'card' ? (
                    <button
                      type="button"
                      disabled={phase !== 'ready' || !cardValid || cardBusy}
                      onClick={startCardPayment}
                      className="flex h-14 w-full items-center justify-between gap-2 rounded-2xl bg-teal-600 ps-4 pe-3 text-[16px] font-bold text-white shadow-lg shadow-sky-500/25 transition-opacity disabled:opacity-50 sm:text-[17px]"
                    >
                      <span className="flex min-w-0 items-center gap-2 whitespace-nowrap">
                        {cardBusy ? (
                          <Loader2 className="h-5 w-5 shrink-0 animate-spin" />
                        ) : (
                          <Check className="h-5 w-5 shrink-0" />
                        )}
                        <span className="truncate">
                          {cardBusy
                            ? t('paymentSummary.inApp.confirming')
                            : t('paymentSummary.inApp.confirmPay')}
                        </span>
                      </span>
                      <span
                        dir="ltr"
                        className="shrink-0 whitespace-nowrap rounded-xl bg-white/15 px-2.5 py-1 font-mono text-[14px] font-bold tabular-nums sm:text-[15px]"
                      >
                        {amountLabel}
                      </span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={!walletNumber || busy || walletBusy}
                      onClick={() => void submitWallet()}
                      className="flex h-14 w-full items-center justify-between gap-2 rounded-2xl bg-teal-600 ps-4 pe-3 text-[16px] font-bold text-white shadow-lg shadow-sky-500/25 transition-opacity disabled:opacity-50 sm:text-[17px]"
                    >
                      <span className="flex min-w-0 items-center gap-2 whitespace-nowrap">
                        {walletBusy ? (
                          <Loader2 className="h-5 w-5 shrink-0 animate-spin" />
                        ) : (
                          <Wallet className="h-5 w-5 shrink-0" />
                        )}
                        <span className="truncate">{t('paymentSummary.inApp.walletPay')}</span>
                      </span>
                      <span
                        dir="ltr"
                        className="shrink-0 whitespace-nowrap rounded-xl bg-white/15 px-2.5 py-1 font-mono text-[14px] font-bold tabular-nums sm:text-[15px]"
                      >
                        {amountLabel}
                      </span>
                    </button>
                  ))}
              </div>
            </div>
          </div>
          {/* Pinned to the bottom of the sheet, the way Kashier closes its page. */}
          <div className="shrink-0 border-t border-border/60 px-5 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
            <p className="flex items-start justify-center gap-1.5 text-center text-[12.5px] leading-snug text-muted-foreground">
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-teal-600" />
              <span>{t('paymentSummary.inApp.securityNote')}</span>
            </p>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

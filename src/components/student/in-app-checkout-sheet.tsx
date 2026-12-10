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
import { ArrowRight, Check, CreditCard, Loader2, ShieldCheck, Wallet } from 'lucide-react';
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
  /** Dev preview only: point the loader at the local mock instead of the SDK. */
  pixelScriptUrl?: string;
  variant?: InAppSheetVariant;
  onPaid: () => void;
  onClose: () => void;
  /** Offered when the embedded form cannot load: the hosted checkout. */
  onUseHostedCheckout: () => void;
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
  pixelScriptUrl,
  variant = 'bank',
  onPaid,
  onClose,
  onUseHostedCheckout,
}: InAppCheckoutSheetProps) {
  const { t, isRTL } = useTranslations();
  const [phase, setPhase] = useState<Phase>('loading');
  // Kept for the console log only: the student sees a plain sentence, not a code.
  const [, setFailure] = useState<string>('');
  // The only card signal Pixel exposes: whether the fields pass its own
  // validation. No brand, no digits, no name — by design.
  const [cardValid, setCardValid] = useState(false);
  const [method, setMethod] = useState<Method>('card');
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
      } catch (err) {
        if (cancelled) return;
        const reason = err instanceof Error && err.message ? err.message : 'init_failed';
        // Keep the reason reachable: on screen as a code, and in the WebView
        // console for whoever inspects the device.
        console.error('[in-app-checkout] payment form failed to load:', reason);
        setFailure(reason);
        setPhase('failed');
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

  // Where the student is in the flow, in words a 12-year-old reads once.
  const step: 1 | 2 | 3 =
    phase === 'paid' ? 3 : phase === 'confirming' || phase === 'awaiting_wallet' ? 2 : 1;
  const stepLabel =
    step === 3
      ? t('paymentSummary.inApp.stepDone')
      : step === 2
        ? t('paymentSummary.inApp.stepConfirm')
        : method === 'wallet'
          ? t('paymentSummary.inApp.stepWallet')
          : t('paymentSummary.inApp.stepCard');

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
          {/* Top bar: back arrow, title, cancel. */}
          <div className="relative flex shrink-0 items-center justify-center border-b border-gray-100 px-4 pb-2.5 pt-[max(0.6rem,env(safe-area-inset-top))] dark:border-border">
            <button
              type="button"
              onClick={() => callbacks.current.onClose()}
              aria-label={t('paymentSummary.inApp.close')}
              className="absolute start-1 flex h-11 w-11 items-center justify-center rounded-full text-gray-700 outline-none transition-colors hover:bg-gray-100 dark:text-foreground"
            >
              <ArrowRight className="h-6 w-6" />
            </button>
            <span className="text-[17px] font-bold text-gray-900 dark:text-foreground">
              {t('paymentSummary.inApp.title')}
            </span>
            <button
              type="button"
              onClick={() => callbacks.current.onClose()}
              disabled={phase === 'confirming'}
              className="absolute end-3 text-[14px] font-semibold text-gray-500 outline-none transition-colors hover:text-gray-700 disabled:opacity-50 dark:text-muted-foreground"
            >
              {t('paymentSummary.inApp.close')}
            </button>
          </div>

          {/* Where am I? Three steps; the current one is named in plain words. */}
          <div className="shrink-0 px-4 pt-2.5">
            <div className="flex gap-1.5" aria-hidden="true">
              {[1, 2, 3].map((n) => (
                <span
                  key={n}
                  className={`h-1.5 flex-1 rounded-full ${n <= step ? 'bg-teal-600' : 'bg-gray-200 dark:bg-muted'}`}
                />
              ))}
            </div>
            <p className="mt-1.5 text-center text-[13px] font-semibold text-gray-600 dark:text-muted-foreground">
              {stepLabel}
            </p>
          </div>

          {/* Phone: one column, full screen. Desktop: summary beside the form. */}
          <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
            <div className="shrink-0 border-b border-gray-100 px-4 pb-3 pt-3 dark:border-border sm:w-[40%] sm:overflow-hidden sm:border-b-0 sm:border-e sm:bg-sky-50/50 sm:px-5 sm:py-5 dark:sm:bg-sky-950/15">
              {/* Same opening as the Kashier sheet: our wordmark, then what is being
                  paid. The two gateways should not feel like two products. */}
              <div className="mb-2.5 flex items-center gap-2.5 sm:mb-3.5">
                <InstitutionLogo boxClassName="h-9 w-9 rounded-xl shadow-sm" imgClassName="object-cover" />
                <div className="min-w-0">
                  <p className="text-[15px] font-extrabold leading-tight text-foreground">AttenDo</p>
                  <p className="truncate text-[11px] font-medium text-muted-foreground">
                    {t('paymentSummary.inApp.cardMethod')}
                  </p>
                </div>
              </div>
              {/* What the student is paying for, and how much — before anything else. */}
              <div className="rounded-2xl border border-teal-100 bg-teal-50/60 px-4 py-3 sm:rounded-2xl sm:border-teal-100 sm:bg-teal-50/60 sm:p-4 dark:border-border dark:bg-card/60">
                <p className="text-[11px] font-semibold text-muted-foreground">
                  {t('paymentSummary.inApp.orderSummary')}
                </p>
                {courseLabel && (
                  <p className="mt-0.5 text-[16px] font-bold leading-snug text-gray-900 dark:text-foreground">
                    {courseLabel}
                  </p>
                )}
                <div className="mt-1.5 flex items-baseline justify-between gap-2">
                  <span className="text-[13px] font-semibold text-gray-500 dark:text-muted-foreground">
                    {t('paymentSummary.inApp.total')}
                  </span>
                  <span dir="ltr" className="text-[24px] font-extrabold leading-none text-teal-700 dark:text-teal-400">
                    {amountLabel}
                  </span>
                </div>
              </div>

              {/* Illustrative card — decorative, never filled with real digits.
                  dir=ltr so the brand stays on the left, as a bank card reads. */}
              <div
                dir="ltr"
                className={`relative mt-2.5 flex h-[88px] flex-col justify-between overflow-hidden rounded-2xl bg-sky-700 p-3 text-white shadow-xl transition-all duration-300 [@media(max-height:700px)]:hidden sm:mt-4 sm:flex sm:h-[168px] sm:p-4 ${
                  cardValid && method === 'card'
                    ? 'ring-2 ring-teal-300 ring-offset-2 ring-offset-white shadow-teal-500/30'
                    : 'shadow-sky-500/25'
                }`}
              >
                <div className="flex items-start justify-between">
                  <span className="text-[16px] font-bold tracking-tight">AttenDo</span>
                  <span className="flex items-center gap-1.5">
                    {cardValid && method === 'card' && (
                      <span className="flex items-center gap-1 rounded-full bg-white/25 px-2 py-0.5 text-[11px] font-bold">
                        <Check className="h-3 w-3" />
                        {t('paymentSummary.inApp.cardReady')}
                      </span>
                    )}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="h-5 w-8 rounded-[3px] bg-amber-300 sm:mt-3.5 sm:h-6 sm:w-9" />
                  <p className="font-mono text-[14px] tracking-[0.14em] text-white/90 sm:mt-2.5 sm:text-[15px]">
                    •••• •••• •••• ••••
                  </p>
                </div>
                <div dir={isRTL ? 'rtl' : 'ltr'} className="hidden items-end justify-between sm:mt-2 sm:flex">
                  <div>
                    <p className="text-[10px] leading-tight text-white/60">
                      {t('paymentSummary.inApp.cardHolderLabel')}
                    </p>
                    <p className="mt-0.5 text-[12px] font-medium text-white/85">—</p>
                  </div>
                  <div className="text-end">
                    <p className="text-[10px] leading-tight text-white/60">
                      {t('paymentSummary.inApp.expLabel')}
                    </p>
                    <p className="mt-0.5 text-[12px] font-medium text-white/85">MM/YY</p>
                  </div>
                </div>
              </div>
              <p className="mt-1.5 hidden text-[12px] text-gray-400 dark:text-muted-foreground sm:block">
                {t('paymentSummary.inApp.cardHint')}
              </p>
            </div>

            <div className="flex min-h-0 flex-1 flex-col px-4 pb-2 pt-3 sm:px-6 sm:py-6">
              {walletAvailable && phase !== 'paid' && (
                <div className="mb-3 grid shrink-0 grid-cols-2 gap-1 rounded-2xl bg-gray-100 p-1 dark:bg-muted">
                  {(['card', 'wallet'] as const).map((option) => (
                    <button
                      key={option}
                      type="button"
                      onClick={() => {
                        setMethod(option);
                        setWalletError(null);
                        if (option === 'wallet') {
                          stopPolling();
                          setPhase('ready');
                        }
                      }}
                      disabled={phase === 'confirming'}
                      className={`flex h-11 items-center justify-center gap-2 rounded-xl text-[15px] font-bold transition-colors disabled:opacity-60 sm:h-12 ${
                        method === option
                          ? 'bg-white text-gray-900 shadow-sm dark:bg-card dark:text-foreground'
                          : 'text-gray-500 dark:text-muted-foreground'
                      }`}
                    >
                      {option === 'card' ? <CreditCard className="h-4 w-4" /> : <Wallet className="h-4 w-4" />}
                      {option === 'card'
                        ? t('paymentSummary.inApp.cardTab')
                        : t('paymentSummary.inApp.walletTab')}
                    </button>
                  ))}
                </div>
              )}

              {/* The one method picker lives below the card; this column never
                  repeats it. If the form ever grows past the screen it scrolls
                  inside this box, so the button and the security note below
                  can never be pushed out of view. */}
              <div className="min-h-0 flex-1 overflow-y-auto">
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
                      onClick={() => setReloadKey((n) => n + 1)}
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
                      onClick={() => setReloadKey((n) => n + 1)}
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
                ) : (
                  <div className="rounded-2xl border border-gray-200 bg-white p-2 dark:border-border dark:bg-card sm:p-3">
                    <div id={containerId} className="min-h-[206px]" />
                  </div>
                )}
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
                <p className="mt-2 flex items-start justify-center gap-1.5 pb-[max(0.5rem,env(safe-area-inset-bottom))] text-center text-[12.5px] leading-snug text-gray-500 dark:text-muted-foreground">
                  <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-teal-600" />
                  <span>{t('paymentSummary.inApp.securityNote')}</span>
                </p>
              </div>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

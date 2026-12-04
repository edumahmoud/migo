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
 *
 * `variant` only skins OUR chrome (header, spacing, surface). The card fields
 * themselves are drawn by Paymob inside the container — see the note next to
 * the container for what is actually ours to style.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowRight, Check, CreditCard, Loader2, Lock, ShieldCheck } from 'lucide-react';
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

export type InAppSheetVariant = 'sheet' | 'summary' | 'focus' | 'login' | 'full' | 'bank';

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
  /** What the student is paying for (course name), when known. */
  courseLabel?: string;
  variant?: InAppSheetVariant;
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

const FULL_SHELL =
  'inset-0 h-[100dvh] max-h-none! w-full max-w-none translate-x-0 translate-y-0 rounded-none border-0 bg-white p-0 shadow-none overflow-hidden dark:bg-card ' +
  'sm:top-[50%] sm:left-[50%] sm:h-[min(93dvh,620px)] sm:max-h-[93dvh]! sm:max-w-md sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-xl sm:bg-white/95 sm:shadow-2xl sm:backdrop-blur-sm dark:sm:bg-card/95';

const BANK_SHELL = FULL_SHELL.replace('sm:max-w-md', 'sm:max-w-3xl').replace('sm:h-[min(93dvh,620px)]', 'sm:h-[min(93dvh,570px)]');

const SURFACE: Record<InAppSheetVariant, { content: string; title: string; sub: string; muted: string }> = {
  sheet: {
    content:
      'sm:max-w-md border-0 p-0 overflow-hidden rounded-t-[28px] sm:rounded-3xl top-auto bottom-0 translate-y-0 sm:top-[50%] sm:bottom-auto sm:-translate-y-1/2',
    title: 'text-xs font-medium text-muted-foreground',
    sub: 'text-[13px] text-muted-foreground',
    muted: 'text-muted-foreground',
  },
  summary: {
    content: 'sm:max-w-md rounded-2xl border border-border/70 p-0 overflow-hidden',
    title: 'text-base font-semibold',
    sub: 'text-[13px] text-muted-foreground',
    muted: 'text-muted-foreground',
  },
  focus: {
    content: 'sm:max-w-md rounded-[28px] border-0 p-0 overflow-hidden bg-teal-950 text-white',
    title: 'text-[13px] font-medium text-teal-200/80',
    sub: 'text-[13px] text-teal-100/70',
    muted: 'text-teal-100/60',
  },
  // Same language as the platform's login card: white/95 + backdrop blur,
  // shadow-2xl, rounded-xl, centered header over a flat teal chip,
  // gray-50 inputs with a sky focus ring, and a flat teal button.
  login: {
    content: 'sm:max-w-md rounded-xl border-0 bg-white/95 dark:bg-card/95 shadow-2xl backdrop-blur-sm p-0 overflow-hidden',
    title: 'text-xl font-bold text-gray-900 dark:text-foreground',
    sub: 'text-xs sm:text-sm text-gray-500 dark:text-muted-foreground',
    muted: 'text-gray-500 dark:text-muted-foreground',
  },
  // Full-screen on the phone (the sheet IS the screen), the same login-card
  // language inside, and a centered medium card from `sm` up.
  full: {
    content: FULL_SHELL,
    title: 'text-lg font-bold text-gray-900 dark:text-foreground',
    sub: 'text-xs text-gray-500 dark:text-muted-foreground',
    muted: 'text-gray-500 dark:text-muted-foreground',
  },
  // Same full-screen shell, but laid out like a checkout: order summary, the
  // payment method, an illustrative card, then Paymob's fields.
  bank: {
    content: BANK_SHELL,
    title: 'text-[15px] font-bold text-gray-900 dark:text-foreground',
    sub: 'text-xs text-gray-500 dark:text-muted-foreground',
    muted: 'text-gray-500 dark:text-muted-foreground',
  },
};

export default function InAppCheckoutSheet({
  open,
  clientSecret,
  publicKey,
  orderId,
  amountLabel,
  courseLabel,
  variant = 'sheet',
  onPaid,
  onClose,
  onUseHostedCheckout,
}: InAppCheckoutSheetProps) {
  const { t, isRTL } = useTranslations();
  const [phase, setPhase] = useState<Phase>('loading');
  // The only card signal Pixel exposes: whether the fields pass its own
  // validation. No brand, no digits, no name — by design.
  const [cardValid, setCardValid] = useState(false);
  const containerId = 'paymob-elements-in-app';
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const paidRef = useRef(false);
  const pixelRef = useRef<{ pay?: () => void } | null>(null);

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
    setCardValid(false);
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
        pixelRef.current = new window.Pixel({
          publicKey,
          clientSecret,
          paymentMethods: ['card'],
          elementId: containerId,
          // The bank direction shows Paymob's own save-card control and hides
          // Paymob's pay button, because our own CTA carries the amount.
          showSaveCard: variant === 'bank',
          forceSaveCard: false,
          disablePay: variant === 'bank',
          cardValidationChanged: (isValid: boolean) => setCardValid(Boolean(isValid)),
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
  }, [open, clientSecret, publicKey, isRTL, variant, startConfirming, stopPolling]);

  const busy = phase === 'loading' || phase === 'confirming' || phase === 'paid';
  const skin = SURFACE[variant];
  const dark = variant === 'focus';

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && phase !== 'paid') onClose();
      }}
    >
      <DialogContent
        className={`${skin.content} ${dark ? '[&_[data-slot=dialog-close]]:text-white/70 [&_[data-slot=dialog-close]]:hover:text-white' : ''}`}
        dir={isRTL ? 'rtl' : 'ltr'}
        showCloseButton={variant !== 'full' && variant !== 'bank'}
      >
        {variant === 'bank' && (
          <div className="flex h-full min-h-0 flex-col bg-white dark:bg-card">
            {/* Top bar: back arrow, title, cancel. */}
            <div className="relative flex shrink-0 items-center justify-center border-b border-gray-100 px-4 pb-2.5 pt-[max(0.6rem,env(safe-area-inset-top))] dark:border-border">
              <button
                type="button"
                onClick={onClose}
                aria-label={t('paymentSummary.inApp.close')}
                className="absolute start-3 flex h-9 w-9 items-center justify-center rounded-full text-gray-700 outline-none transition-colors hover:bg-gray-100 dark:text-foreground"
              >
                <ArrowRight className="h-5 w-5" />
              </button>
              <span className="text-[15px] font-bold text-gray-900 dark:text-foreground">
                {t('paymentSummary.inApp.title')}
              </span>
              <button
                type="button"
                onClick={onClose}
                className="absolute end-3 text-[13px] font-medium text-sky-600 outline-none transition-colors hover:text-sky-700"
              >
                {t('paymentSummary.inApp.close')}
              </button>
            </div>

            {/* Phone: one column, full screen. Desktop: summary beside the form. */}
            <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
              <div className="shrink-0 border-b border-gray-100 px-4 pb-3 pt-3.5 dark:border-border sm:w-[42%] sm:overflow-y-auto sm:border-b-0 sm:border-e sm:bg-sky-50/50 sm:px-6 sm:py-6 dark:sm:bg-sky-950/15">
                <div className="rounded-xl border border-gray-200 bg-gray-50/70 px-3 py-2.5 sm:rounded-none sm:border-0 sm:bg-transparent sm:p-0 dark:border-border dark:bg-muted/30 dark:sm:bg-transparent">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-[11px] font-semibold text-gray-500 dark:text-muted-foreground">
                        {t('paymentSummary.inApp.orderSummary')}
                      </p>
                      {courseLabel && (
                        <p className="truncate text-[12px] font-medium text-gray-900 dark:text-foreground">{courseLabel}</p>
                      )}
                    </div>
                    <span dir="ltr" className="shrink-0 font-mono text-[16px] font-bold text-gray-900 dark:text-foreground">
                      {amountLabel}
                    </span>
                  </div>
                </div>

                <p className="mb-1.5 mt-3 text-[12px] font-semibold text-gray-900 dark:text-foreground sm:mt-4 sm:text-[13px]">
                  {t('paymentSummary.inApp.method')}
                </p>
                <div className="flex items-center justify-between rounded-xl border border-sky-200 bg-sky-50/70 px-3 py-2 dark:border-sky-900/40 dark:bg-sky-950/25 sm:py-2.5">
                  <span className="flex items-center gap-2 text-[13px] font-medium text-gray-900 dark:text-foreground">
                    <span className="flex h-4 w-4 items-center justify-center rounded-full border-[5px] border-sky-600 bg-white" />
                    {t('paymentSummary.inApp.cardMethod')}
                  </span>
                  <CreditCard className="h-4 w-4 text-sky-600" />
                </div>

                {/* Illustrative card — decorative, never filled with real digits. */}
                <div
                  className={`relative mt-2.5 flex h-[104px] flex-col justify-between overflow-hidden rounded-2xl bg-sky-700 p-3 text-white shadow-xl transition-all duration-300 [@media(max-height:700px)]:hidden sm:mt-4 sm:block sm:h-auto sm:p-4 ${
                    cardValid ? 'ring-2 ring-teal-300 ring-offset-2 ring-offset-white shadow-teal-500/30' : 'shadow-sky-500/25'
                  }`}
                >
                  <div className="flex items-start justify-between">
                    <span className="text-[15px] font-bold tracking-tight">AttenDo</span>
                    <span className="flex items-center gap-1.5">
                      {cardValid && (
                        <span className="flex items-center gap-1 rounded-full bg-white/25 px-2 py-0.5 text-[9px] font-semibold">
                          <Check className="h-2.5 w-2.5" />
                          {t('paymentSummary.inApp.cardReady')}
                        </span>
                      )}
                      <span className="rounded-full bg-white/20 px-2 py-0.5 text-[9px] font-medium">
                        {t('paymentSummary.inApp.illustrative')}
                      </span>
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="h-4 w-6 rounded-[3px] bg-amber-300 sm:mt-3.5 sm:h-6 sm:w-9" />
                    <p dir="ltr" className="font-mono text-[13px] tracking-[0.14em] text-white/90 sm:mt-2.5 sm:text-[15px]">
                      •••• •••• •••• ••••
                    </p>
                  </div>
                  <div className="flex items-end justify-between sm:mt-2.5">
                    <div>
                      <p className="hidden text-[8px] uppercase tracking-wider text-white/55 sm:block">CARD HOLDER</p>
                      <p className="hidden text-[11px] font-medium text-white/85 sm:block">—</p>
                    </div>
                    <div className="text-end">
                      <p className="text-[8px] uppercase tracking-wider text-white/55">EXP</p>
                      <p className="text-[10px] font-medium text-white/85 sm:text-[11px]">MM/YY</p>
                    </div>
                  </div>
                </div>
                <p className="mt-1.5 hidden text-[10px] text-gray-400 dark:text-muted-foreground sm:block">
                  {t('paymentSummary.inApp.cardHint')}
                </p>
              </div>

              <div className="flex min-h-0 flex-1 flex-col px-4 pb-2 pt-3 sm:px-6 sm:py-6">
                <div className="min-h-0 flex-none">
                  {phase === 'failed' ? (
                    <div className="space-y-3 rounded-2xl border border-rose-100 bg-rose-50/60 p-4 dark:border-rose-900/30 dark:bg-rose-950/20">
                      <p className="text-sm text-rose-700 dark:text-rose-300">
                        {t('paymentSummary.inApp.loadFailed')}
                      </p>
                      <Button variant="outline" className="h-11 w-full bg-white" onClick={onUseHostedCheckout}>
                        {t('paymentSummary.inApp.openHosted')}
                      </Button>
                    </div>
                  ) : (
                    <div className="rounded-2xl border border-gray-200 bg-white p-2 dark:border-border dark:bg-card sm:p-3">
                      <div id={containerId} className="min-h-[206px]" />
                    </div>
                  )}
                </div>

                <div className="mt-auto shrink-0 pt-2">
                  {phase === 'loading' && (
                    <p className="mb-2 flex items-center justify-center gap-2 text-xs text-gray-500 dark:text-muted-foreground">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      {t('paymentSummary.inApp.loading')}
                    </p>
                  )}
                  {phase === 'confirming' && (
                    <p className="mb-2 flex items-center justify-center gap-2 rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      {t('paymentSummary.inApp.confirming')}
                    </p>
                  )}
                  {phase === 'paid' && (
                    <p className="mb-2 rounded-xl bg-emerald-50 px-3 py-2 text-center text-xs text-emerald-800 dark:bg-emerald-900/20 dark:text-emerald-300">
                      {t('paymentSummary.inApp.paid')}
                    </p>
                  )}
                  <button
                    type="button"
                    disabled={phase !== 'ready' && phase !== 'confirming'}
                    onClick={() => window.dispatchEvent(new Event('payFromOutside'))}
                    className="flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-teal-600 text-[14px] font-bold text-white shadow-lg shadow-sky-500/25 transition-opacity disabled:opacity-50 sm:h-12 sm:text-[15px]"
                  >
                    <Check className="h-4 w-4" />
                    {t('paymentSummary.inApp.confirmPay')}
                    <span dir="ltr" className="font-mono">{amountLabel}</span>
                  </button>
                  <p className="mt-1.5 flex items-start justify-center gap-1.5 pb-[max(0.25rem,env(safe-area-inset-bottom))] text-center text-[9.5px] leading-snug text-gray-500 dark:text-muted-foreground sm:mt-2 sm:text-[10px] sm:leading-relaxed">
                    <ShieldCheck className="mt-0.5 h-3 w-3 shrink-0 text-teal-600" />
                    <span>{t('paymentSummary.inApp.securityNote')}</span>
                  </p>
                </div>
              </div>
            </div>
          </div>
        )}
        {variant === 'full' && (
          <div className="flex h-full min-h-0 flex-col bg-white dark:bg-card">
            {/* Top bar: title centered, close at the leading edge. */}
            <div className="relative flex shrink-0 items-center justify-center border-b border-gray-100 px-4 pb-2.5 pt-[max(0.6rem,env(safe-area-inset-top))] dark:border-border">
              <button
                type="button"
                onClick={onClose}
                aria-label={t('paymentSummary.inApp.close')}
                className="absolute start-3 flex h-9 w-9 items-center justify-center rounded-full bg-gray-100 text-gray-500 outline-none transition-colors hover:bg-gray-200 hover:text-gray-700 focus-visible:outline-none dark:bg-muted dark:text-muted-foreground"
              >
                <span aria-hidden className="text-lg leading-none">×</span>
              </button>
              <span className="text-[13px] font-semibold text-gray-900 dark:text-foreground">
                {t('paymentSummary.inApp.title')}
              </span>
            </div>

            {/* Hero — the login card's chip, the amount as the hero. */}
            <div className="relative shrink-0 overflow-hidden bg-sky-50/60 px-5 pb-1 pt-4 text-center sm:pt-3 dark:from-sky-950/25 dark:via-card dark:to-card">
              <div className="mx-auto mb-2.5 flex h-14 w-14 items-center justify-center rounded-2xl bg-teal-600 shadow-lg shadow-sky-500/25 sm:mb-2 sm:h-12 sm:w-12">
                <CreditCard className="h-6 w-6 text-white sm:h-5 sm:w-5" />
              </div>
              <p className="text-[11px] font-medium text-gray-400 dark:text-muted-foreground">
                {t('paymentSummary.inApp.amount')}
              </p>
              <p
                dir="ltr"
                className="mt-0.5 font-mono text-[32px] font-bold leading-tight tracking-tight text-gray-900 sm:text-[30px] dark:text-foreground"
              >
                {amountLabel}
              </p>
              {courseLabel && (
                <p className="mt-1 text-[13px] font-medium text-gray-600 dark:text-muted-foreground">{courseLabel}</p>
              )}
              <p className="mt-1.5 text-[11px] leading-relaxed text-gray-400 dark:text-muted-foreground">
                {t('paymentSummary.inApp.subtitle')}
              </p>
            </div>

            {/* Body — the card fields live inside Paymob's container. */}
            <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-2 pt-3.5 sm:min-h-[330px]">
              {phase === 'failed' ? (
                <div className="space-y-3 rounded-2xl border border-rose-100 bg-rose-50/60 p-4 dark:border-rose-900/30 dark:bg-rose-950/20">
                  <p className="text-sm text-rose-700 dark:text-rose-300">
                    {t('paymentSummary.inApp.loadFailed')}
                  </p>
                  <Button variant="outline" className="h-11 w-full bg-white" onClick={onUseHostedCheckout}>
                    {t('paymentSummary.inApp.openHosted')}
                  </Button>
                </div>
              ) : (
                <>
                  <div className="rounded-2xl border border-gray-200 bg-gray-50/70 p-3 dark:border-border dark:bg-muted/30">
                    <div id={containerId} className="min-h-[212px]" />
                  </div>
                  <div className="mt-3 space-y-2">
                    {phase === 'loading' && (
                      <p className="flex items-center justify-center gap-2 py-1 text-xs text-gray-500 dark:text-muted-foreground">
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        {t('paymentSummary.inApp.loading')}
                      </p>
                    )}
                    {phase === 'confirming' && (
                      <p className="flex items-center justify-center gap-2 rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        {t('paymentSummary.inApp.confirming')}
                      </p>
                    )}
                    {phase === 'paid' && (
                      <p className="rounded-xl bg-emerald-50 px-3 py-2 text-center text-xs text-emerald-800 dark:bg-emerald-900/20 dark:text-emerald-300">
                        {t('paymentSummary.inApp.paid')}
                      </p>
                    )}
                  </div>
                </>
              )}
            </div>

            {/* Footer — trust line, plus the login card's quiet secondary link. */}
            <div className="shrink-0 border-t border-gray-100 px-5 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 dark:border-border">
              <p className="flex items-start justify-center gap-1.5 text-center text-[11px] leading-relaxed text-gray-500 dark:text-muted-foreground">
                <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-teal-600" />
                <span>{t('paymentSummary.inApp.securityNote')}</span>
              </p>
              {phase !== 'paid' && (
                <button
                  type="button"
                  onClick={onClose}
                  disabled={phase === 'confirming'}
                  className="mx-auto mt-1.5 block text-[13px] font-medium text-sky-600 outline-none transition-colors hover:text-sky-700 disabled:opacity-50 focus-visible:outline-none"
                >
                  {t('paymentSummary.inApp.close')}
                </button>
              )}
            </div>
          </div>
        )}
        {variant !== 'full' && variant !== 'bank' && (
          <>
        {variant === 'sheet' && (
          <div className="flex justify-center pt-2.5">
            <span className="h-1.5 w-10 rounded-full bg-muted-foreground/25" aria-hidden />
          </div>
        )}

        <div className={variant === 'summary' ? 'px-5 pt-5' : 'px-5 pt-4'}>
          <DialogHeader
            className={`gap-1.5 border-0 bg-transparent p-0 ${
              variant === 'focus' || variant === 'login' ? 'text-center' : 'text-start'
            }`}
          >
            {variant === 'login' && (
              <div className="mx-auto mb-1 flex h-14 w-14 items-center justify-center rounded-2xl bg-teal-600 shadow-lg">
                <CreditCard className="h-6 w-6 text-white" />
              </div>
            )}
            <DialogTitle className={`flex items-center gap-2 ${skin.title} ${variant === 'focus' || variant === 'login' ? 'justify-center' : ''}`}>
              {variant === 'sheet' ? (
                <>
                  <CreditCard className="h-3.5 w-3.5 text-teal-600" />
                  {t('paymentSummary.inApp.title')}
                </>
              ) : variant === 'login' ? (
                <>{t('paymentSummary.inApp.title')}</>
              ) : variant === 'summary' ? (
                <>
                  <span className="flex h-8 w-8 items-center justify-center rounded-full bg-teal-50 text-teal-700">
                    <CreditCard className="h-4 w-4" />
                  </span>
                  {t('paymentSummary.inApp.title')}
                </>
              ) : (
                <>
                  <ShieldCheck className="h-3.5 w-3.5" />
                  {t('paymentSummary.inApp.title')}
                </>
              )}
            </DialogTitle>

            {/* Amount is the hero on the two focused variants. */}
            {variant !== 'summary' ? (
              <div className={variant === 'focus' ? 'pt-2' : 'pt-1'}>
                <p
                  dir="ltr"
                  className={`font-mono font-bold tracking-tight ${
                    variant === 'focus'
                      ? 'text-center text-[34px] leading-tight text-white'
                      : variant === 'login'
                        ? 'text-center text-[28px] leading-tight text-gray-900 dark:text-foreground'
                        : 'text-right text-[30px] leading-tight'
                  }`}
                >
                  {amountLabel}
                </p>
                {courseLabel && (
                  <p className={`mt-0.5 ${skin.sub} ${variant === 'focus' || variant === 'login' ? 'text-center' : 'text-right'}`}>
                    {courseLabel}
                  </p>
                )}
              </div>
            ) : (
              <div className="mt-3 flex items-center justify-between gap-3 rounded-xl bg-muted/50 px-3 py-2.5">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13px] font-medium">{courseLabel ?? t('paymentSummary.inApp.amount')}</p>
                  <p className={`truncate text-[11px] ${skin.muted}`}>{t('paymentSummary.inApp.amount')}</p>
                </div>
                <p dir="ltr" className="shrink-0 whitespace-nowrap font-mono text-sm font-bold">{amountLabel}</p>
              </div>
            )}

            <DialogDescription className={`mt-1.5 ${skin.sub}`}>
              {t('paymentSummary.inApp.subtitle')}
            </DialogDescription>
          </DialogHeader>
        </div>

        <div className={variant === 'summary' ? 'px-5 pb-5 pt-3' : 'px-5 pb-4 pt-2'}>
          <div className="space-y-3">
            {phase === 'failed' ? (
              <div className="space-y-3">
                <p className={`text-sm ${dark ? 'text-rose-300' : 'text-rose-700 dark:text-rose-400'}`}>
                  {t('paymentSummary.inApp.loadFailed')}
                </p>
                <Button
                  variant="outline"
                  className={`w-full ${dark ? 'border-white/25 bg-white/10 text-white hover:bg-white/15 hover:text-white' : ''}`}
                  onClick={onUseHostedCheckout}
                >
                  {t('paymentSummary.inApp.openHosted')}
                </Button>
              </div>
            ) : (
              <>
                {/* The card fields below are Paymob's. Ours is the container. */}
                <div
                  id={containerId}
                  className={
                    variant === 'summary'
                      ? 'min-h-[190px] rounded-xl border border-border/70 p-3'
                      : variant === 'login'
                        ? 'mt-2 min-h-[190px]'
                      : dark
                        ? 'min-h-[190px] rounded-2xl bg-white/[0.06] p-3 ring-1 ring-white/10'
                        : 'mt-1 min-h-[190px]'
                  }
                />
                {phase === 'loading' && (
                  <p className={`flex items-center justify-center gap-2 py-2 text-xs ${skin.muted}`}>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    {t('paymentSummary.inApp.loading')}
                  </p>
                )}
                {phase === 'confirming' && (
                  <p
                    className={`flex items-center justify-center gap-2 rounded-xl px-3 py-2 text-xs ${
                      dark ? 'bg-amber-400/15 text-amber-200' : 'bg-amber-50 text-amber-800 dark:bg-amber-900/20 dark:text-amber-300'
                    }`}
                  >
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    {t('paymentSummary.inApp.confirming')}
                  </p>
                )}
                {phase === 'paid' && (
                  <p
                    className={`rounded-xl px-3 py-2 text-xs ${
                      dark ? 'bg-emerald-400/15 text-emerald-200' : 'bg-emerald-50 text-emerald-800 dark:bg-emerald-900/20 dark:text-emerald-300'
                    }`}
                  >
                    {t('paymentSummary.inApp.paid')}
                  </p>
                )}
              </>
            )}

            <p className={`flex items-start gap-1.5 text-[11px] leading-relaxed ${skin.muted}`}>
              {dark ? (
                <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              ) : (
                <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-teal-600" />
              )}
              {t('paymentSummary.inApp.securityNote')}
            </p>

            {phase !== 'paid' &&
              (variant === 'login' ? (
                <span
                  role="button"
                  tabIndex={0}
                  aria-disabled={busy && phase === 'confirming'}
                  onClick={() => {
                    if (!(busy && phase === 'confirming')) onClose();
                  }}
                  onKeyDown={(e) => {
                    if ((e.key === 'Enter' || e.key === ' ') && !(busy && phase === 'confirming')) onClose();
                  }}
                  className="block w-full cursor-pointer text-center text-sm font-medium text-sky-600 outline-none transition-colors hover:text-sky-700 focus-visible:outline-none"
                >
                  {t('paymentSummary.inApp.close')}
                </span>
              ) : (
                <Button
                  variant="ghost"
                  size="sm"
                  className={`w-full outline-none focus-visible:ring-0 focus-visible:outline-none ${dark ? 'text-teal-100 hover:bg-white/10 hover:text-white' : ''}`}
                  onClick={onClose}
                  disabled={busy && phase === 'confirming'}
                >
                  {t('paymentSummary.inApp.close')}
                </Button>
              ))}
          </div>
        </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

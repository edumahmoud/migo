'use client';

/**
 * /payment/return — the page the gateway sends the student's browser back to.
 *
 * Why a page of its own: the card step hands the whole window to the bank for
 * 3DS, so the sheet is gone by the time the student comes back. Landing them on
 * the home page with a toast left them with no idea whether the money moved.
 *
 * Rules:
 *   - No login required. The browser that returns may be the phone's system
 *     browser with no session. Trust comes from the gateway's signature on the
 *     redirect params, checked server-side by /api/payment/redirect-confirm.
 *   - Nothing on this page decides that a payment succeeded. It asks the server,
 *     and the server only trusts the signed redirect / the webhook.
 *   - The course name and amount in the URL are labels for the student's eyes.
 *     They are never used to decide anything.
 */

import { useEffect, useState } from 'react';
import { CheckCircle2, Clock, Loader2, XCircle } from 'lucide-react';
import { appReturnIntentUrl, shouldOfferAppReturn } from '@/lib/app-return';

type Phase = 'checking' | 'paid' | 'pending' | 'failed' | 'unknown' | 'noparams';

const POLL_MS = 3000;
/** The whole check has a hard deadline: a stuck request must never trap the
 *  student on a spinner, and the way out opens when the deadline passes. */
const CHECK_DEADLINE_MS = 60_000;
/** One request may not hang the whole loop. */
const REQUEST_TIMEOUT_MS = 8000;

/** Standard Arabic (فصحى), matching the rest of the platform. */
const COPY: Record<Exclude<Phase, 'checking'>, { title: string; body: string }> = {
  paid: {
    title: 'تم تأكيد الدفع بنجاح',
    body: 'تم تفعيل المقرر.',
  },
  pending: {
    title: 'لم يتم تأكيد الدفع بعد',
    body: 'تعذر تأكيد العملية من هذه الصفحة الآن. في حال خصم المبلغ من حسابك، ستُحدَّث الحالة تلقائياً خلال دقائق. يمكنك العودة إلى المقررات والاطلاع على حالة الطلب.',
  },
  failed: {
    title: 'لم تكتمل عملية الدفع',
    body: 'لم يتم خصم أي مبلغ. يمكنك المحاولة مرة أخرى من صفحة المقررات.',
  },
  unknown: {
    title: 'تعذر تأكيد حالة الدفع',
    body: 'يرجى الاطلاع على حالة الطلب من صفحة المقررات. في حال خصم المبلغ من حسابك، ستُحدَّث الحالة تلقائياً خلال دقائق.',
  },
  noparams: {
    title: 'لا توجد عملية دفع لتأكيدها',
    body: 'تُفتح هذه الصفحة تلقائياً بعد إتمام الدفع. يمكنك العودة إلى المقررات.',
  },
};

export default function PaymentReturnPage() {
  const [phase, setPhase] = useState<Phase>('checking');
  const [course, setCourse] = useState('');
  const [amount, setAmount] = useState('');
  const [offerApp, setOfferApp] = useState(false);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    setCourse((params.get('c') ?? '').trim());
    setAmount((params.get('a') ?? '').trim());
    try {
      setOfferApp(shouldOfferAppReturn(navigator.userAgent || ''));
    } catch {
      // the app button is a convenience, never a requirement
    }

    const urlParams: Record<string, string> = {};
    params.forEach((value, key) => {
      urlParams[key] = value;
    });
    // A real return carries the gateway's signature. Without one there is
    // nothing to confirm and we must not invent a status.
    const signed = Boolean(
      urlParams.hmac || urlParams.signature || urlParams.success || urlParams.payment_callback === 'success',
    );
    if (!signed) {
      setPhase('noparams');
      return;
    }

    let cancelled = false;
    (async () => {
      const deadline = Date.now() + CHECK_DEADLINE_MS;
      while (Date.now() < deadline) {
        if (cancelled) return;
        let next: Phase | null = null;
        const controller = new AbortController();
        const budget = Math.min(REQUEST_TIMEOUT_MS, Math.max(1000, deadline - Date.now()));
        const abortTimer = setTimeout(() => controller.abort(), budget);
        try {
          const res = await fetch('/api/payment/redirect-confirm', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ urlParams }),
            signal: controller.signal,
          });
          const data = (await res.json().catch(() => ({}))) as { status?: unknown; unbound?: unknown };
          const status = typeof data.status === 'string' ? data.status : '';
          // A return the server could not bind to any order: nothing will ever
          // settle it from this page, so stop asking and say it is still being
          // confirmed instead of spinning until the deadline.
          if (status === 'pending' && data.unbound === true) {
            if (!cancelled) setPhase('pending');
            return;
          }
          if (status === 'activated' || status === 'already_paid' || status === 'paid') next = 'paid';
          else if (status === 'not_successful') next = 'failed';
          else if (status === 'pending') next = 'pending';
          // Money may have moved but we could not auto-activate: keep it in
          // "still confirming" rather than telling the student it failed.
          else if (status === 'amount_mismatch' || status === 'not_activated') next = 'pending';
          else if (res.status === 403 || res.status === 400 || status === 'unknown_order') next = 'unknown';
        } catch {
          // network blip or a request that ran out of time: keep polling
        } finally {
          clearTimeout(abortTimer);
        }
        if (cancelled) return;
        if (next === 'paid' || next === 'failed' || next === 'unknown') {
          setPhase(next);
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, Math.min(POLL_MS, Math.max(0, deadline - Date.now()))));
      }
      // Deadline reached: say it honestly and let the student go.
      if (!cancelled) setPhase((current) => (current === 'checking' ? 'pending' : current));
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  const copy = phase === 'checking' ? null : COPY[phase];

  return (
    <main
      dir="rtl"
      className="flex min-h-[100dvh] flex-col items-center justify-center bg-gray-50 px-4 py-10 dark:bg-background"
    >
      <div className="w-full max-w-md rounded-3xl border border-gray-200 bg-white p-6 text-center shadow-xl dark:border-border dark:bg-card">
        <div className="flex justify-center">
          {phase === 'checking' && <Loader2 className="h-14 w-14 animate-spin text-teal-600" />}
          {phase === 'paid' && <CheckCircle2 className="h-14 w-14 text-emerald-600" />}
          {phase === 'pending' && <Clock className="h-14 w-14 text-amber-500" />}
          {(phase === 'failed' || phase === 'unknown' || phase === 'noparams') && (
            <XCircle className="h-14 w-14 text-rose-500" />
          )}
        </div>

        <h1 className="mt-4 text-[22px] font-extrabold leading-snug text-gray-900 dark:text-foreground">
          {phase === 'checking' ? 'جارٍ تأكيد الدفع...' : copy?.title}
        </h1>
        <p className="mt-2 text-[14px] leading-relaxed text-gray-600 dark:text-muted-foreground">
          {phase === 'checking'
            ? 'يتم التحقق من العملية مع بوابة الدفع. يرجى عدم إغلاق الصفحة.'
            : copy?.body}
        </p>

        {(course || amount) && (
          <div className="mt-5 space-y-2 rounded-2xl bg-gray-50 p-4 text-start dark:bg-muted/40">
            {course && (
              <div className="flex items-baseline justify-between gap-3">
                <span className="text-[13px] font-semibold text-gray-500 dark:text-muted-foreground">المقرر</span>
                <span className="text-[15px] font-bold text-gray-900 dark:text-foreground">{course}</span>
              </div>
            )}
            {amount && (
              <div className="flex items-baseline justify-between gap-3">
                <span className="text-[13px] font-semibold text-gray-500 dark:text-muted-foreground">المبلغ</span>
                <span dir="ltr" className="text-[18px] font-extrabold tabular-nums text-teal-700 dark:text-teal-400">
                  {amount}
                </span>
              </div>
            )}
          </div>
        )}

        <div className="mt-6 space-y-2">
          {/* While we are still asking the server, the way out stays closed:
              leaving mid-check is how a student ends up not knowing whether
              the money moved. It opens the moment the state is settled. */}
          {/* A full page load, not a client-side link: the dashboard mounts
              fresh and re-reads the courses, so the course the student just
              paid for is there on arrival, and goto=subjects opens the courses
              tab instead of the home tab. */}
          {phase === 'checking' ? (
            <>
              <button
                type="button"
                disabled
                aria-busy="true"
                className="flex w-full cursor-not-allowed items-center justify-center gap-2 rounded-2xl bg-gray-200 px-4 py-3.5 text-[16px] font-bold text-gray-400 dark:bg-muted dark:text-muted-foreground"
              >
                <Loader2 className="h-4 w-4 animate-spin" />
                جارٍ تأكيد الدفع...
              </button>
              <p className="text-[12.5px] leading-relaxed text-gray-500 dark:text-muted-foreground">
                سيتاح الزر بعد اكتمال مراجعة العملية.
              </p>
            </>
          ) : (
            <a
              href="/?goto=subjects"
              className="flex w-full items-center justify-center rounded-2xl bg-teal-600 px-4 py-3.5 text-[16px] font-bold text-white shadow-lg shadow-teal-500/20 transition-colors hover:bg-teal-700"
            >
              العودة إلى المقررات
            </a>
          )}
          {offerApp && (
            <button
              type="button"
              onClick={() => {
                window.location.href = appReturnIntentUrl(window.location.host);
              }}
              className="w-full rounded-2xl border border-gray-200 px-4 py-3 text-[14px] font-semibold text-gray-700 transition-colors hover:bg-gray-50 dark:border-border dark:text-foreground"
            >
              فتح التطبيق
            </button>
          )}
        </div>
      </div>
    </main>
  );
}

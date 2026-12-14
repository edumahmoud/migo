'use client';

import { Suspense, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { supabase } from '@/lib/supabase';
import { CheckCircle2, XCircle, Loader2, Mail } from 'lucide-react';
import { shouldAutoOpenApp, isInsideAppWebView } from '@/lib/app-return';

// ?email_confirmed=1 makes the landing page show the login form with a
// persistent "email confirmed" notice (signup flow only).
// The app opens our own https host through the intent filter in its manifest,
// so the host has to follow wherever the site is served. NEXT_PUBLIC_APP_URL is
// baked at build time; window.location is the truth at runtime (this page is
// only ever reached in a browser, after an email link).
function appHost(): string {
  const fallback = process.env.NEXT_PUBLIC_APP_URL || 'https://attendo-lms.netlify.app';
  const base = typeof window !== 'undefined' ? window.location.origin : fallback;
  return base.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
}

function appIntent(confirmed: boolean): string {
  const suffix = confirmed ? '/?email_confirmed=1' : '/';
  return `intent://${appHost()}${suffix}#Intent;scheme=https;package=app.attendo.lms;end`;
}

const VALID_TYPES = new Set(['signup', 'recovery', 'magiclink', 'email_change', 'invite']);

type Status = 'ready' | 'verifying' | 'success' | 'error';
type ResendState = 'idle' | 'sending' | 'sent' | 'failed';

function ConfirmInner() {
  const params = useSearchParams();
  const tokenHash = params.get('token_hash');
  const type = params.get('type');
  const linkIsValid = !!tokenHash && !!type && VALID_TYPES.has(type);

  // The link is NOT verified on page load. Mail providers and link scanners
  // prefetch URLs in emails, and verifying on load spends the one-time token
  // before the person ever sees the page. The click is the confirmation.
  const [status, setStatus] = useState<Status>(linkIsValid ? 'ready' : 'error');
  const [flowType, setFlowType] = useState<string>(type ?? 'signup');
  const [failure, setFailure] = useState<string | null>(
    linkIsValid ? null : 'الرابط غير صالح أو منتهي الصلاحية.',
  );
  const [email, setEmail] = useState('');
  const [resendState, setResendState] = useState<ResendState>('idle');
  const [resendMessage, setResendMessage] = useState<string | null>(null);

  const appIntentUrl = appIntent(flowType === 'signup');
  // Inside the app there is nowhere to hand the person to: the intent:// URL is
  // a navigation this WebView cannot load, and loading it drops them on the
  // bundled "no internet" page. Only a real Android browser gets the hand-off.
  const [insideApp, setInsideApp] = useState(false);
  useEffect(() => {
    const native = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } })
      .Capacitor?.isNativePlatform?.() === true;
    setInsideApp(isInsideAppWebView(navigator.userAgent || '', native));
  }, []);
  const browserContinueUrl = flowType === 'signup' ? '/?email_confirmed=1' : '/';

  const confirm = async () => {
    if (!tokenHash || !type) return;
    setStatus('verifying');
    setFailure(null);
    try {
      const { error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type: type as never });
      if (!error) {
        setFlowType(type);
        setStatus('success');
        return;
      }
      // A failed call keeps the token usable only when it never reached the
      // server. Whatever happened, offer retry first, then a fresh link.
      const msg = (error.message || '').toLowerCase();
      setFailure(
        msg.includes('expired') || msg.includes('invalid')
          ? 'انتهت صلاحية الرابط أو تم استخدامه من قبل. اطلب رابط تأكيد جديد بالأسفل.'
          : 'تعذّر تأكيد البريد الآن. جرّب مرة أخرى، وإذا تكرر اطلب رابطاً جديداً.',
      );
      setStatus('error');
    } catch (err) {
      // The call threw, so the request never completed and the token was not spent.
      // That is not always the network: a blocked cross-origin request and a broken
      // script throw the same way. Say which, and keep the real message visible
      // instead of telling everyone their internet is down.
      const name = err instanceof Error ? err.name : '';
      const detail = err instanceof Error ? err.message : '';
      const looksOffline = name === 'TypeError' || name === 'AbortError' || /fetch|network|load failed/i.test(detail);
      setFailure(
        looksOffline
          ? 'تعذّر الاتصال بالخادم. تأكد من الشبكة ثم اضغط «إعادة المحاولة».'
          : `تعذّر تأكيد البريد (${detail || 'خطأ غير معروف'}). اضغط «إعادة المحاولة»، وإن تكرر اطلب رابطاً جديداً.`,
      );
      setStatus('error');
    }
  };

  const resend = async () => {
    const clean = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) {
      setResendMessage('أدخل بريدك الإلكتروني أولاً.');
      return;
    }
    setResendState('sending');
    setResendMessage(null);
    try {
      const res = await fetch('/api/auth/resend-confirmation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: clean }),
      });
      const json = (await res.json().catch(() => null)) as { success?: boolean; emailSent?: boolean; error?: string; message?: string | null } | null;
      if (!res.ok || !json?.success) {
        setResendState('failed');
        setResendMessage(json?.error || 'تعذّر إرسال الرابط. حاول بعد قليل.');
        return;
      }
      // What Supabase said, not a blanket "sending limit": usually the previous email went out
      // and it is only asking us to wait a few seconds.
      setResendState(json.emailSent ? 'sent' : 'failed');
      setResendMessage(
        json.emailSent
          ? 'أرسلنا رابط تأكيد جديد. افتحه من بريدك لإكمال التفعيل.'
          : (json.message || 'تعذّر إرسال البريد الآن. حاول بعد قليل.'),
      );
    } catch {
      setResendState('failed');
      setResendMessage('تعذّر الاتصال بالإنترنت. حاول مرة أخرى.');
    }
  };

  // Password recovery continues on the reset-password page (the verifyOtp
  // session is already set by the time we redirect).
  useEffect(() => {
    if (status === 'success' && flowType === 'recovery') {
      const t = setTimeout(() => window.location.replace('/auth/reset-password'), 800);
      return () => clearTimeout(t);
    }
  }, [status, flowType]);

  // On Android, offer the app automatically once confirmation succeeds.
  // The app's intent filter matches whatever host it was built against;
  // installed APK, so this intent URL opens it without a new build.
  useEffect(() => {
    if (status !== 'success') return;
    if (typeof navigator === 'undefined') return;
    const native = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } })
      .Capacitor?.isNativePlatform?.() === true;
    if (!shouldAutoOpenApp(navigator.userAgent || '', native)) return;
    const t = setTimeout(() => {
      window.location.href = appIntentUrl;
    }, 1500);
    return () => clearTimeout(t);
  }, [status, appIntentUrl]);

  return (
    <div
      dir="rtl"
      className="flex min-h-screen items-center justify-center bg-gradient-to-b from-sky-50 to-teal-50 p-4 dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border"
    >
      <div className="w-full max-w-md rounded-2xl border border-sky-100 bg-white dark:bg-none dark:bg-card p-8 text-center shadow-lg">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/api/icon/192" alt="AttenDo" className="mx-auto mb-4 h-16 w-16 rounded-2xl" />

        {status === 'ready' && (
          <>
            <Mail className="mx-auto mb-4 h-12 w-12 text-sky-500" />
            <h1 className="text-xl font-bold text-gray-800 dark:text-foreground">تأكيد البريد الإلكتروني</h1>
            <p className="mt-2 text-sm text-gray-500 dark:text-muted-foreground">
              اضغط الزر بالأسفل لتأكيد بريدك وإكمال تسجيلك.
            </p>
            <button
              onClick={confirm}
              className="mt-6 block w-full rounded-xl bg-gradient-to-l from-sky-500 to-teal-500 px-4 py-3 font-semibold text-white transition hover:opacity-90 dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border"
            >
              تأكيد بريدي الإلكتروني
            </button>
          </>
        )}

        {status === 'verifying' && (
          <>
            <Loader2 className="mx-auto mb-4 h-10 w-10 animate-spin text-sky-500" />
            <h1 className="text-xl font-bold text-gray-800 dark:text-foreground">جارٍ تأكيد بريدك الإلكتروني...</h1>
            <p className="mt-2 text-sm text-gray-500 dark:text-muted-foreground">لحظات ويكون كل شيء جاهز.</p>
          </>
        )}

        {status === 'success' && (
          <>
            <CheckCircle2 className="mx-auto mb-4 h-12 w-12 text-teal-500" />
            <h1 className="text-xl font-bold text-gray-800 dark:text-foreground">
              {flowType === 'email_change'
                ? 'تم تأكيد بريدك الإلكتروني الجديد بنجاح'
                : flowType === 'recovery'
                  ? 'تم التحقق بنجاح'
                  : 'تم تأكيد بريدك الإلكتروني بنجاح'}
            </h1>
            <p className="mt-2 text-sm text-gray-500 dark:text-muted-foreground">
              {flowType === 'recovery'
                ? 'جارٍ تحويلك لإعادة تعيين كلمة المرور...'
                : 'يمكنك الآن تسجيل الدخول واستخدام المنصة.'}
            </p>
            {!insideApp && (
              <a
                href={appIntentUrl}
                className="mt-6 block w-full rounded-xl bg-gradient-to-l from-sky-500 to-teal-500 px-4 py-3 font-semibold text-white transition hover:opacity-90 dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border"
              >
                فتح في تطبيق AttenDo
              </a>
            )}
            <a
              href={browserContinueUrl}
              className="mt-3 block w-full rounded-xl border border-sky-200 px-4 py-3 font-semibold text-sky-700 dark:text-foreground transition hover:bg-sky-50 dark:hover:bg-sky-900/30 dark:border-border"
            >
              {insideApp ? 'متابعة' : 'متابعة على المتصفح'}
            </a>
          </>
        )}

        {status === 'error' && (
          <>
            <XCircle className="mx-auto mb-4 h-12 w-12 text-rose-400" />
            <h1 className="text-xl font-bold text-gray-800 dark:text-foreground">لم يتم تأكيد البريد بعد</h1>
            <p className="mt-2 text-sm text-gray-500 dark:text-muted-foreground">
              {failure ?? 'الرابط غير صالح أو منتهي الصلاحية.'}
            </p>

            {tokenHash && type && (
              <button
                onClick={confirm}
                className="mt-5 block w-full rounded-xl bg-gradient-to-l from-sky-500 to-teal-500 px-4 py-3 font-semibold text-white transition hover:opacity-90 dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border"
              >
                إعادة المحاولة
              </button>
            )}

            <div className="mt-5 rounded-xl border border-sky-100 p-3 text-start dark:border-border">
              <p className="text-xs font-semibold text-foreground">إعادة إرسال رابط التأكيد</p>
              <div className="mt-2 flex gap-2">
                <input
                  type="email"
                  dir="ltr"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@example.com"
                  className="min-w-0 flex-1 rounded-lg border px-3 py-2 text-sm dark:bg-card"
                />
                <button
                  onClick={resend}
                  disabled={resendState === 'sending'}
                  className="rounded-lg border border-sky-200 px-3 py-2 text-xs font-semibold text-sky-700 disabled:opacity-60 dark:text-foreground dark:border-border"
                >
                  {resendState === 'sending' ? 'جارٍ الإرسال...' : 'إرسال'}
                </button>
              </div>
              <p className="mt-2 text-[11px] text-muted-foreground">
                كل رابط تأكيد جديد يُلغي الرابط السابق، افتح أحدث رسالة فقط.
              </p>
              {resendMessage && (
                <p className={`mt-2 text-[11px] ${resendState === 'sent' ? 'text-teal-700 dark:text-teal-300' : 'text-rose-600 dark:text-rose-300'}`}>
                  {resendMessage}
                </p>
              )}
            </div>

            <a
              href="/"
              className="mt-4 block w-full rounded-xl border border-sky-200 px-4 py-3 font-semibold text-sky-700 dark:text-foreground transition hover:bg-sky-50 dark:hover:bg-sky-900/30 dark:border-border"
            >
              الانتقال إلى تسجيل الدخول
            </a>
          </>
        )}
      </div>
    </div>
  );
}

export default function ConfirmPage() {
  return (
    <Suspense>
      <ConfirmInner />
    </Suspense>
  );
}

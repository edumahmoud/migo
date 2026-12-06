'use client';

import { Suspense, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { supabase } from '@/lib/supabase';
import { CheckCircle2, XCircle, Loader2 } from 'lucide-react';

// ?email_confirmed=1 makes the landing page show the login form with a
// persistent "email confirmed" notice (signup flow only).
const APP_INTENT_URL =
  'intent://lms-attendo.vercel.app/#Intent;scheme=https;package=app.attendo.lms;end';
const APP_INTENT_CONFIRMED_URL =
  'intent://lms-attendo.vercel.app/?email_confirmed=1#Intent;scheme=https;package=app.attendo.lms;end';

const VALID_TYPES = new Set(['signup', 'recovery', 'magiclink', 'email_change', 'invite']);

type Status = 'verifying' | 'success' | 'error';

function ConfirmInner() {
  const params = useSearchParams();
  const [status, setStatus] = useState<Status>('verifying');
  const [flowType, setFlowType] = useState<string>('signup');
  const appIntentUrl = flowType === 'signup' ? APP_INTENT_CONFIRMED_URL : APP_INTENT_URL;
  const browserContinueUrl = flowType === 'signup' ? '/?email_confirmed=1' : '/';

  useEffect(() => {
    const tokenHash = params.get('token_hash');
    const type = params.get('type');
    if (!tokenHash || !type || !VALID_TYPES.has(type)) {
      setStatus('error');
      return;
    }
    setFlowType(type);
    let cancelled = false;
    supabase.auth
      .verifyOtp({ token_hash: tokenHash, type: type as never })
      .then(({ error }) => {
        if (cancelled) return;
        setStatus(error ? 'error' : 'success');
      })
      .catch(() => {
        if (!cancelled) setStatus('error');
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Password recovery continues on the reset-password page (the verifyOtp
  // session is already set by the time we redirect).
  useEffect(() => {
    if (status === 'success' && flowType === 'recovery') {
      const t = setTimeout(() => window.location.replace('/auth/reset-password'), 800);
      return () => clearTimeout(t);
    }
  }, [status, flowType]);

  // On Android, offer the app automatically once confirmation succeeds.
  // The https://lms-attendo.vercel.app intent filter already exists in the
  // installed APK, so this intent URL opens it without a new build.
  useEffect(() => {
    if (status !== 'success') return;
    if (typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent)) {
      const t = setTimeout(() => {
        window.location.href = appIntentUrl;
      }, 1500);
      return () => clearTimeout(t);
    }
  }, [status, appIntentUrl]);

  return (
    <div
      dir="rtl"
      className="flex min-h-screen items-center justify-center bg-gradient-to-b from-sky-50 to-teal-50 p-4 dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border"
    >
      <div className="w-full max-w-md rounded-2xl border border-sky-100 bg-white dark:bg-none dark:bg-card p-8 text-center shadow-lg">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/api/icon/192" alt="AttenDo" className="mx-auto mb-4 h-16 w-16 rounded-2xl" />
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
            <a
              href={appIntentUrl}
              className="mt-6 block w-full rounded-xl bg-gradient-to-l from-sky-500 to-teal-500 px-4 py-3 font-semibold text-white transition hover:opacity-90 dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border"
            >
              فتح في تطبيق AttenDo
            </a>
            <a
              href={browserContinueUrl}
              className="mt-3 block w-full rounded-xl border border-sky-200 px-4 py-3 font-semibold text-sky-700 dark:text-foreground transition hover:bg-sky-50 dark:hover:bg-sky-900/30 dark:border-border"
            >
              متابعة على المتصفح
            </a>
          </>
        )}
        {status === 'error' && (
          <>
            <XCircle className="mx-auto mb-4 h-12 w-12 text-rose-400" />
            <h1 className="text-xl font-bold text-gray-800 dark:text-foreground">الرابط غير صالح أو منتهي</h1>
            <p className="mt-2 text-sm text-gray-500 dark:text-muted-foreground">
              سجّل الدخول واطلب إرسال رابط تأكيد جديد إذا لم يتم تأكيد بريدك بعد.
            </p>
            <a
              href="/"
              className="mt-6 block w-full rounded-xl bg-gradient-to-l from-sky-500 to-teal-500 px-4 py-3 font-semibold text-white transition hover:opacity-90 dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border"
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

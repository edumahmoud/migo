'use client';

import { tr } from '@/lib/tr';
import { useEffect, useRef, useState } from 'react';
import { ClipboardPaste, Loader2 } from 'lucide-react';
import { pasteCodeFromClipboard, pasteErrorMessage } from '@/lib/paste-code';
import { motion, AnimatePresence } from 'framer-motion';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

const RESEND_SECONDS = 45;

/**
 * Login with a 6-digit code.
 *
 * The platform picks the channel, so this panel names the channel it actually speaks instead of
 * always saying Telegram. Telegram codes work today. When the platform is set to WhatsApp or SMS,
 * there is no code to request from this screen yet, and the panel says so plainly and sends the user
 * back to the password form rather than offering a button that cannot deliver.
 */
export default function TelegramLogin({
  initialEmail,
  onBack,
  onLoggedIn,
  channel = 'telegram',
  waLogin = false,
}: {
  initialEmail: string;
  onBack: () => void;
  onLoggedIn: (email: string, tokenHash: string, proof?: string) => Promise<void>;
  channel?: 'telegram' | 'authevo' | 'sms';
  /** Whether a WhatsApp sign-in code can actually be requested today. */
  waLogin?: boolean;
}) {
  const [email, setEmail] = useState(initialEmail);
  const [step, setStep] = useState<0 | 1>(0);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [wait, setWait] = useState(0);
  // WhatsApp is the platform channel, but a Telegram-linked account must not lose the method that
  // already works: this switches the panel to Telegram on request.
  const [useTelegram, setUseTelegram] = useState(false);
  const sentRef = useRef(false);

  useEffect(() => {
    if (wait <= 0) return;
    const t = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);

  const validEmail = email.trim().length >= 3;
  const activeChannel = useTelegram ? 'telegram' : channel;

  const send = async () => {
    if (!validEmail || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(activeChannel === 'authevo' ? '/api/auth/wa-login/send' : '/api/auth/tg-login/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: email.trim() }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) { setError(j.error || tr('تعذر الإرسال، حاول مرة أخرى', 'Could not send, try again')); return; }
      setStep(1);
      setCode('');
      setWait(RESEND_SECONDS);
      sentRef.current = true;
    } catch {
      setError(tr('لا يوجد اتصال بالإنترنت، تأكد وحاول مرة أخرى', 'No internet connection, check and try again'));
    } finally {
      setBusy(false);
    }
  };

  const verify = async (c: string) => {
    if (c.length !== 6 || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(activeChannel === 'authevo' ? '/api/auth/wa-login/verify' : '/api/auth/tg-login/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: email.trim(), code: c }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.tokenHash) {
        setError(j.error || tr('الرمز غير صحيح', 'Incorrect code'));
        setCode('');
        return;
      }
      await onLoggedIn(j.email, j.tokenHash, j.proof);
    } catch {
      setError(tr('لا يوجد اتصال بالإنترنت، تأكد وحاول مرة أخرى', 'No internet connection, check and try again'));
    } finally {
      setBusy(false);
    }
  };

  // WhatsApp is the platform channel but the code path is not switched on: say what is true and keep
  // the method that works reachable, rather than offering a button that sends nothing.
  if (channel === 'authevo' && !waLogin) {
    return (
      <div className="space-y-4" dir="rtl">
        <div>
          <h3 className="text-base font-semibold">{tr('الدخول برمز واتساب', 'Login with a WhatsApp code')}</h3>
          <p className="mt-1 text-xs text-muted-foreground">
            {tr('المنصة بتبعت أكواد التحقق على واتساب، لكن كود الدخول على واتساب لسه مش متاح. سجّل الدخول بكلمة المرور، أو استخدم رمز تليجرام لو حسابك مربوط بالبوت.', 'This platform sends verification codes on WhatsApp, but a WhatsApp sign-in code is not available yet. Sign in with your password, or use a Telegram code if your account is linked to the bot.')}
          </p>
        </div>
        <button
          type="button"
          onClick={() => setUseTelegram(true)}
          className="w-full rounded-lg border border-border px-3 py-2 text-sm font-medium text-sky-700 hover:bg-muted dark:text-foreground"
        >
          {tr('حسابي مربوط بتليجرام — استخدم رمز تليجرام', 'My account is linked to Telegram — use a Telegram code')}
        </button>
        <Button type="button" variant="outline" className="w-full" onClick={onBack}>
          {tr('الرجوع إلى الدخول بكلمة المرور', 'Back to password login')}
        </Button>
      </div>
    );
  }

  if (channel === 'sms') {
    return (
      <div className="space-y-4" dir="rtl">
        <div>
          <h3 className="text-base font-semibold">{tr('الدخول برمز SMS', 'Login with an SMS code')}</h3>
          <p className="mt-1 text-xs text-muted-foreground">
            {tr('الرسائل النصية SMS مش مفعّلة على المنصة لسه. سجّل الدخول بكلمة المرور في الوقت الحالي.', 'SMS is not enabled on this platform yet. Sign in with your password for now.')}
          </p>
        </div>
        <Button type="button" variant="outline" className="w-full" onClick={onBack}>
          {tr('الرجوع إلى الدخول بكلمة المرور', 'Back to password login')}
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-4" dir="rtl">
      <div>
        <h3 className="text-base font-semibold">
          {activeChannel === 'authevo'
            ? tr('الدخول برمز واتساب', 'Login with a WhatsApp code')
            : tr('الدخول برمز تليجرام', 'Login with a Telegram code')}
        </h3>
        <p className="mt-1 text-xs text-muted-foreground">
          {activeChannel === 'authevo'
            ? (step === 0
              ? tr('هنبعت رمز على واتساب على الرقم المتأكد في حسابك. لو الرقم مش متأكد، سجّل الدخول بكلمة المرور.', 'We will send a code on WhatsApp to the number already verified on your account. If your number is not verified, sign in with your password.')
              : tr('لو رقمك متأكد على واتساب هيوصلك رمز من 6 أرقام خلال ثوانٍ. اكتبه هنا.', 'If your number is verified on WhatsApp you will get a 6-digit code in a few seconds. Enter it here.'))
            : (step === 0
              ? tr('سنرسل لك رمزًا من بوت AttenDo على تليجرام. تعمل هذه الطريقة فقط إذا ربطت حسابك بالبوت وقت التسجيل.', 'We will send you a code from the AttenDo Telegram bot. It only works if you linked your account to the bot when you signed up.')
              : tr('إذا كان حسابك مربوطًا بالبوت فسيصلك رمز من 6 أرقام خلال ثوانٍ. افتح تليجرام وانسخه هنا.', 'If your account is linked to the bot you will get a 6-digit code in a few seconds. Open Telegram and enter it here.'))}
        </p>
      </div>

      {step === 0 ? (
        <div className="space-y-2">
          <Label htmlFor="tg-email" className="text-xs sm:text-sm">{tr('الإيميل أو رمز المستخدم أو رقم الهاتف المسجل', 'Email, user code or registered phone number')}</Label>
          <Input
            id="tg-email"
            type="text"
            dir="ltr"
            autoFocus
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') void send(); }}
            disabled={busy}
            maxLength={200}
            className="h-11"
          />
        </div>
      ) : (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground" dir="ltr">{email.trim()}</p>
          <div className="relative" dir="ltr">
            <div className="flex items-center justify-center gap-2 sm:gap-3" aria-hidden="true">
              {Array.from({ length: 6 }).map((_, i) => {
                const ch = code[i];
                const active = !busy && i === Math.min(code.length, 5);
                return (
                  <motion.div
                    key={i}
                    animate={{ scale: ch ? 1.06 : 1, backgroundColor: active ? 'rgba(14,165,233,0.14)' : ch ? 'rgba(14,165,233,0.08)' : 'rgba(148,163,184,0.16)' }}
                    transition={{ type: 'spring', stiffness: 420, damping: 26 }}
                    className="h-12 w-10 sm:h-14 sm:w-12 rounded-xl flex items-center justify-center text-xl sm:text-2xl font-semibold text-foreground"
                  >
                    <AnimatePresence mode="popLayout" initial={false}>
                      {ch ? (
                        <motion.span key={ch + i} initial={{ y: 10, opacity: 0, scale: 0.6 }} animate={{ y: 0, opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.6 }} transition={{ duration: 0.16 }}>
                          {ch}
                        </motion.span>
                      ) : active ? (
                        <motion.span key="caret" className="h-6 w-0.5 rounded bg-sky-600 dark:bg-white/10 dark:border dark:border-border" animate={{ opacity: [1, 0, 1] }} transition={{ duration: 1, repeat: Infinity }} />
                      ) : null}
                    </AnimatePresence>
                  </motion.div>
                );
              })}
            </div>
            <input
              dir="ltr"
              autoFocus
              inputMode="numeric"
              autoComplete="one-time-code"
              aria-label={tr('رمز التحقق', 'Verification code')}
              value={code}
              onChange={(e) => {
                const v = e.target.value.replace(/\D/g, '').slice(0, 6);
                setCode(v);
                if (v.length === 6) void verify(v);
              }}
              disabled={busy}
              className="absolute inset-0 h-full w-full opacity-0 cursor-text caret-transparent border-0 outline-none bg-transparent"
            />
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={async () => {
              const r = await pasteCodeFromClipboard();
              if ('error' in r) { setError(pasteErrorMessage(r.error, true)); return; }
              setError(null);
              setCode(r.code);
              void verify(r.code);
            }}
            className="mx-auto flex items-center gap-1.5 rounded-full border border-sky-200 px-4 py-2 text-xs font-medium text-sky-800 dark:text-foreground hover:bg-sky-50 dark:hover:bg-sky-900/30 dark:border-border"
          >
            <ClipboardPaste className="h-4 w-4" />{tr('لصق الرمز', 'Paste code')}
          </button>
        </div>
      )}

      {error && <p className="text-sm text-red-600 dark:text-rose-300" role="alert">{error}</p>}

      {step === 0 ? (
        <Button type="button" onClick={send} disabled={!validEmail || busy} className="w-full h-11 bg-gradient-to-l from-sky-700 to-teal-600 text-white dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border">
          {busy ? <Loader2 className="h-5 w-5 animate-spin" /> : tr('أرسل الرمز', 'Send code')}
        </Button>
      ) : (
        <div className="space-y-2">
          <Button type="button" onClick={() => verify(code)} disabled={code.length !== 6 || busy} className="w-full h-11 bg-gradient-to-l from-sky-700 to-teal-600 text-white dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border">
            {busy ? <Loader2 className="h-5 w-5 animate-spin" /> : tr('دخول', 'Login')}
          </Button>
          <div className="flex items-center justify-between text-sm">
            <button type="button" onClick={send} disabled={wait > 0 || busy} className="font-medium text-sky-700 dark:text-foreground disabled:text-muted-foreground">
              {wait > 0 ? tr(`إعادة الإرسال بعد ${wait} ثانية`, `Resend in ${wait}s`) : tr('إعادة إرسال الرمز', 'Resend code')}
            </button>
            <button type="button" onClick={() => { setStep(0); setError(null); setCode(''); }} disabled={busy} className="text-muted-foreground">
              {tr('تغيير البيانات', 'Change details')}
            </button>
          </div>
        </div>
      )}

      <button type="button" onClick={onBack} disabled={busy} className="w-full text-center text-sm text-muted-foreground hover:text-foreground">
        {channel === 'authevo' && !useTelegram && (
          <button
            type="button"
            onClick={() => { setUseTelegram(true); setStep(0); setError(null); }}
            className="mt-2 w-full text-center text-xs font-medium text-sky-700 hover:text-sky-800 dark:text-foreground"
          >
            {tr('حسابي مربوط بتليجرام — استخدم رمز تليجرام', 'My account is linked to Telegram — use a Telegram code')}
          </button>
        )}
        {channel === 'authevo' && useTelegram && (
          <button
            type="button"
            onClick={() => { setUseTelegram(false); setStep(0); setError(null); }}
            className="mt-2 w-full text-center text-xs font-medium text-sky-700 hover:text-sky-800 dark:text-foreground"
          >
            {tr('استخدم رمز واتساب', 'Use a WhatsApp code')}
          </button>
        )}
        {tr('الرجوع إلى الدخول بكلمة المرور', 'Back to password login')}
      </button>
    </div>
  );
}

'use client';

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { CheckCircle2, ClipboardPaste, Loader2, ShieldCheck } from 'lucide-react';
import { motion } from 'framer-motion';
import { toast } from 'sonner';
import { supabase } from '@/lib/supabase';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { InputOTP, InputOTPGroup, InputOTPSlot } from '@/components/ui/input-otp';
import { useTranslations } from '@/i18n/use-translations';
import { getCachedAuthHeaders } from '@/lib/client-auth';
import { pasteCodeFromClipboard, pasteErrorMessage } from '@/lib/paste-code';

const txt = (ar: string, en: string, locale: string) => (locale === 'en' ? en : ar);


/** Arabic-Indic / Persian digits to Latin, drop everything else. */
function normalizeDigits(raw: string): string {
  return raw
    .replace(/[٠-٩۰-۹]/g, (d) => {
      const c = d.charCodeAt(0);
      return String(c - (c >= 0x06f0 ? 0x06f0 : 0x0660));
    })
    .replace(/\D/g, '')
    .slice(0, 6);
}

/** Six separate boxes: paste, auto-advance, backspace, Arabic digits, always left-to-right. */
export function TotpCodeInput({ value, onChange, onComplete, disabled, autoFocus }: {
  value: string; onChange: (v: string) => void; onComplete?: (v: string) => void; disabled?: boolean; autoFocus?: boolean;
}) {
  return (
    <div dir="ltr" className="flex justify-center">
      <InputOTP
        maxLength={6}
        value={value}
        onChange={(v) => onChange(normalizeDigits(v))}
        onComplete={(v) => onComplete?.(normalizeDigits(v))}
        pasteTransformer={normalizeDigits}
        inputMode="numeric"
        autoComplete="one-time-code"
        disabled={disabled}
        autoFocus={autoFocus}
        containerClassName="gap-2"
      >
        <InputOTPGroup className="gap-2">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <InputOTPSlot key={i} index={i} className="h-12 w-10 sm:h-14 sm:w-12 rounded-xl border text-xl font-mono font-semibold first:rounded-xl first:border-l last:rounded-xl data-[active=true]:border-sky-500 data-[active=true]:ring-sky-400/40 data-[active=true]:shadow-[0_0_14px_rgba(14,165,233,0.35)]" />
          ))}
        </InputOTPGroup>
      </InputOTP>
    </div>
  );
}

async function firstVerifiedTotpId(): Promise<string | null> {
  const { data } = await supabase.auth.mfa.listFactors();
  return data?.totp?.[0]?.id ?? null; // listFactors().totp only holds verified factors
}

/**
 * Wraps the admin dashboard. If the admin turned on an authenticator and this
 * session has not entered the code yet (aal1), ask for it before showing anything.
 */
export function AdminMfaGate({ children, onSignOut }: { children: ReactNode; onSignOut?: () => void }) {
  const { locale } = useTranslations();
  const [state, setState] = useState<'checking' | 'ok' | 'challenge' | 'telegram'>('checking');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [success, setSuccess] = useState(false);
  const [wait, setWait] = useState(0);

  useEffect(() => {
    if (wait <= 0) return;
    const t = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);

  const sendTelegram = useCallback(async () => {
    try {
      const headers = await getCachedAuthHeaders();
      const res = await fetch('/api/auth/2fa/send', { method: 'POST', headers });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) { toast.error(j.error || txt('تعذر إرسال الرمز', 'Could not send the code', locale)); return; }
      setWait(45);
    } catch {
      toast.error(txt('لا يوجد اتصال بالإنترنت', 'No internet connection', locale));
    }
  }, [locale]);

  const check = useCallback(async () => {
    try {
      await (window as unknown as { __attendoOtpPass?: Promise<void> }).__attendoOtpPass;
      const headers = await getCachedAuthHeaders();
      const res = await fetch('/api/auth/2fa/status', { headers });
      const j = await res.json().catch(() => ({}));
      if (res.ok && j.otpLoginPassed) { setState('ok'); return; } // signed in with a Telegram code: no second code
      const { data } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
      if (data && data.nextLevel === 'aal2' && data.currentLevel !== 'aal2') { setState('challenge'); return; }
      if (res.ok && j.telegramEnabled && !j.telegramVerified) { setState('telegram'); void sendTelegram(); return; }
      setState('ok');
    } catch {
      setState('ok'); // never block on a lookup failure; the server still enforces
    }
  }, [sendTelegram]);

  useEffect(() => { void check(); }, [check]);

  const finish = async (method: string) => {
    setSuccess(true);
    // The login only counts now: record it.
    void (async () => {
      try {
        const tok = (await supabase.auth.getSession()).data.session?.access_token;
        if (tok) await fetch('/api/audit/login', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` }, body: JSON.stringify({ method }) });
      } catch { /* best effort */ }
    })();
    await new Promise((r) => setTimeout(r, 1700));
    setCode('');
    setSuccess(false);
    setState('ok');
  };

  const submit = async (override?: string) => {
    const c = override ?? code;
    if (busy) return;
    if (!/^\d{6}$/.test(c)) { toast.error(txt('اكتب الرمز المكوّن من 6 أرقام', 'Enter the 6-digit code', locale)); return; }
    setBusy(true);
    try {
      if (state === 'telegram') {
        const headers = { ...(await getCachedAuthHeaders()), 'Content-Type': 'application/json' };
        const res = await fetch('/api/auth/2fa/verify', { method: 'POST', headers, body: JSON.stringify({ code: c }) });
        const j = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(j.error || 'bad');
        await finish('password+telegram');
        return;
      }
      const factorId = await firstVerifiedTotpId();
      if (!factorId) { setState('ok'); return; }
      const ch = await supabase.auth.mfa.challenge({ factorId });
      if (ch.error) throw ch.error;
      const v = await supabase.auth.mfa.verify({ factorId, challengeId: ch.data.id, code: c });
      if (v.error) throw v.error;
      await finish('password+totp');
    } catch {
      setCode('');
      toast.error(txt('الرمز غير صحيح', 'Incorrect code', locale));
    } finally {
      setBusy(false);
    }
  };

  if (state === 'ok') return <>{children}</>;
  if (state === 'checking') {
    return <div className="flex min-h-screen items-center justify-center bg-gradient-to-br from-sky-50 to-teal-50 dark:from-background dark:via-background dark:to-background"><Loader2 className="h-6 w-6 animate-spin text-sky-700 dark:text-foreground" /></div>;
  }
  return <MfaChallengeCard code={code} setCode={setCode} busy={busy} success={success} onSubmit={(v) => { void submit(v); }} onSignOut={onSignOut} locale={locale}
    method={state === 'telegram' ? 'telegram' : 'totp'} resendWait={wait} onResend={sendTelegram} />;
}

const PARTICLE_COLORS = ['#0ea5e9', '#14b8a6', '#10b981', '#f59e0b', '#38bdf8', '#2dd4bf'];

/** Digits as small tiles orbiting a centre while the code is checked. */
function VerifyingOrbit({ code }: { code: string }) {
  const digits = code.padEnd(6, '•').slice(0, 6).split('');
  return (
    <div className="relative mx-auto my-2 h-44 w-44" dir="ltr" aria-hidden>
      <div className="absolute inset-3 rounded-full border border-dashed border-sky-300/70" />
      <motion.div className="absolute inset-0" animate={{ rotate: 360 }} transition={{ repeat: Infinity, duration: 4, ease: 'linear' }}>
        {digits.map((d, i) => {
          const a = (i / digits.length) * Math.PI * 2 - Math.PI / 2;
          return (
            <motion.div
              key={i}
              className="absolute flex h-10 w-10 items-center justify-center rounded-xl border-2 border-sky-500/80 bg-white text-lg font-mono font-semibold text-sky-800 shadow-md dark:text-foreground"
              style={{ left: `calc(50% + ${Math.cos(a) * 66}px - 20px)`, top: `calc(50% + ${Math.sin(a) * 66}px - 20px)` }}
              animate={{ rotate: -360 }}
              transition={{ repeat: Infinity, duration: 4, ease: 'linear' }}
            >
              {d}
            </motion.div>
          );
        })}
      </motion.div>
      <motion.div className="absolute left-1/2 top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-teal-500 dark:bg-white/10 dark:border dark:border-border"
        animate={{ scale: [1, 1.6, 1], opacity: [1, 0.5, 1] }} transition={{ repeat: Infinity, duration: 1.2 }} />
    </div>
  );
}

/** Green check with a ring and a burst of particles. */
function VerifiedBurst() {
  return (
    <div className="relative mx-auto my-2 flex h-44 w-44 items-center justify-center" aria-hidden>
      <motion.div className="absolute inset-3 rounded-full border border-dashed border-emerald-400"
        initial={{ scale: 0.6, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={{ duration: 0.5 }} />
      {Array.from({ length: 18 }).map((_, i) => {
        const a = (i / 18) * Math.PI * 2;
        const r = 62 + (i % 3) * 14;
        return (
          <motion.span
            key={i}
            className="absolute left-1/2 top-1/2 h-2 w-2 rounded-full"
            style={{ backgroundColor: PARTICLE_COLORS[i % PARTICLE_COLORS.length] }}
            initial={{ x: 0, y: 0, opacity: 1, scale: 1 }}
            animate={{ x: Math.cos(a) * r, y: Math.sin(a) * r, opacity: 0, scale: 0.3 }}
            transition={{ duration: 1.1, ease: 'easeOut', delay: 0.15 }}
          />
        );
      })}
      <motion.div
        className="flex h-16 w-16 items-center justify-center rounded-2xl bg-gradient-to-br from-emerald-500 to-teal-500 shadow-lg dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border"
        initial={{ scale: 0 }} animate={{ scale: [0, 1.2, 1] }} transition={{ duration: 0.5, delay: 0.1 }}
      >
        <CheckCircle2 className="h-9 w-9 text-white" />
      </motion.div>
    </div>
  );
}

export function MfaChallengeCard({ code, setCode, busy, success, onSubmit, onSignOut, locale, method = 'totp', resendWait = 0, onResend }: {
  code: string; setCode: (v: string) => void; busy: boolean; success?: boolean; onSubmit: (v?: string) => void; onSignOut?: () => void; locale: string;
  method?: 'totp' | 'telegram'; resendWait?: number; onResend?: () => void;
}) {
  const phase: 'input' | 'verifying' | 'success' = success ? 'success' : busy ? 'verifying' : 'input';
  const title = phase === 'success' ? txt('تم التحقق بنجاح', 'Verified successfully', locale)
    : phase === 'verifying' ? txt('جارٍ التحقق...', 'Verifying...', locale)
    : txt('تأكيد الدخول', 'Confirm sign-in', locale);
  const desc = phase === 'success' ? txt('تم التحقق وتأمين الدخول. جارٍ فتح حسابك.', 'Verified and secure. Opening your dashboard.', locale)
    : phase === 'verifying' ? txt('نعالج المصادقة الأمنية', 'Processing security authentication', locale)
    : method === 'telegram' ? txt('أرسلنا رمزًا من 6 أرقام إلى بوت AttenDo على تليجرام. اكتبه هنا.', 'We sent a 6-digit code to the AttenDo Telegram bot. Enter it here.', locale)
    : txt('اكتب الرمز المكوّن من 6 أرقام من تطبيق المصادقة (Google Authenticator أو ما يماثله).', 'Enter the 6-digit code from your authenticator app.', locale);
  return (
    <div className="min-h-screen bg-gradient-to-br from-sky-50 via-slate-50 to-teal-50 dark:from-background dark:via-background dark:to-background p-3 sm:p-6 flex items-center justify-center" dir={locale === 'en' ? 'ltr' : 'rtl'}>
      <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5 }} className="w-full max-w-md">
        <Card className="border-0 shadow-2xl bg-white/95 dark:bg-none dark:bg-card/95 backdrop-blur-sm overflow-hidden">
          <CardHeader className="text-center pb-1 pt-6">
            <motion.div
              initial={{ scale: 0 }} animate={{ scale: 1 }}
              transition={{ delay: 0.2, type: 'spring', stiffness: 200 }}
              className={`mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl shadow-lg ${phase === 'success' ? 'bg-gradient-to-br from-emerald-500 to-teal-500 dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border' : 'bg-gradient-to-br from-sky-600 to-teal-500 dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border'}`}
            >
              <ShieldCheck className="h-7 w-7 text-white" />
            </motion.div>
            <CardTitle className={`text-xl font-bold ${phase === 'success' ? 'text-emerald-700' : ''}`}>{title}</CardTitle>
            <CardDescription className="text-sm mt-1">{desc}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4 pt-4 pb-6">
            {phase === 'input' && (
              <>
                <TotpCodeInput value={code} onChange={setCode} onComplete={(v) => { onSubmit(v); }} disabled={busy} autoFocus />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="mx-auto flex h-9 gap-1.5 rounded-full px-4 text-xs border-sky-200 text-sky-800 dark:text-foreground hover:bg-sky-50 dark:hover:bg-sky-900/30 dark:border-border"
                  onClick={async () => {
                    const r = await pasteCodeFromClipboard();
                    if ('error' in r) { toast.error(pasteErrorMessage(r.error, locale !== 'en')); return; }
                    setCode(r.code);
                    onSubmit(r.code);
                  }}
                >
                  <ClipboardPaste className="h-4 w-4" />{txt('لصق الرمز', 'Paste code', locale)}
                </Button>
                <Button
                  onClick={() => onSubmit()}
                  disabled={busy || code.length !== 6}
                  className="w-full h-11 text-base font-semibold bg-gradient-to-l from-sky-700 to-teal-600 hover:from-sky-800 hover:to-teal-700 dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border"
                >
                  <CheckCircle2 className="h-5 w-5 me-2" />{txt('تأكيد', 'Confirm', locale)}
                </Button>
                {method === 'telegram' && onResend && (
                  <Button variant="outline" className="w-full" disabled={resendWait > 0} onClick={onResend}>
                    {resendWait > 0 ? txt(`إعادة الإرسال بعد ${resendWait} ثانية`, `Resend in ${resendWait}s`, locale) : txt('إعادة إرسال الرمز', 'Resend code', locale)}
                  </Button>
                )}
                {onSignOut && (
                  <Button variant="ghost" className="w-full text-muted-foreground" onClick={onSignOut}>{txt('تسجيل الخروج', 'Sign out', locale)}</Button>
                )}
              </>
            )}
            {phase === 'verifying' && <VerifyingOrbit code={code} />}
            {phase === 'success' && (
              <>
                <VerifiedBurst />
                <p className="flex items-center justify-center gap-1.5 text-xs font-medium text-emerald-700 dark:text-foreground">
                  <ShieldCheck className="h-3.5 w-3.5" />{txt('تم التحقق وتأمين الدخول', 'Verified and secure', locale)}
                </p>
              </>
            )}
          </CardContent>
        </Card>
      </motion.div>
    </div>
  );
}

/** Settings card (all roles): turn two-factor sign-in on or off, choosing the authenticator app or a Telegram code. */
export function AdminMfaSettings() {
  const { locale } = useTranslations();
  const [loading, setLoading] = useState(true);
  const [factorId, setFactorId] = useState<string | null>(null);
  const [tg, setTg] = useState<{ enabled: boolean; linked: boolean }>({ enabled: false, linked: false });
  const [enroll, setEnroll] = useState<{ id: string; qr: string; secret: string } | null>(null);
  const [tgStep, setTgStep] = useState(false);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setFactorId(await firstVerifiedTotpId());
      const res = await fetch('/api/auth/2fa/status', { headers: await getCachedAuthHeaders() });
      const j = await res.json().catch(() => ({}));
      if (res.ok) setTg({ enabled: !!j.telegramEnabled, linked: !!j.telegramLinked });
    } finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const start = async () => {
    setBusy(true);
    try {
      // Remove any half-finished (unverified) factor first so enroll does not collide.
      const all = await supabase.auth.mfa.listFactors();
      for (const f of (all.data?.all ?? []).filter((x) => x.factor_type === 'totp' && x.status !== 'verified')) {
        await supabase.auth.mfa.unenroll({ factorId: f.id });
      }
      const { data, error } = await supabase.auth.mfa.enroll({ factorType: 'totp', friendlyName: 'AttenDo' });
      if (error || !data) throw error ?? new Error('enroll');
      setEnroll({ id: data.id, qr: data.totp.qr_code, secret: data.totp.secret });
    } catch {
      toast.error(txt('تعذّر بدء التفعيل', 'Could not start setup', locale));
    } finally { setBusy(false); }
  };

  const confirm = async () => {
    if (!enroll || !/^\d{6}$/.test(code)) { toast.error(txt('اكتب الرمز المكوّن من 6 أرقام', 'Enter the 6-digit code', locale)); return; }
    setBusy(true);
    try {
      const ch = await supabase.auth.mfa.challenge({ factorId: enroll.id });
      if (ch.error) throw ch.error;
      const v = await supabase.auth.mfa.verify({ factorId: enroll.id, challengeId: ch.data.id, code });
      if (v.error) throw v.error;
      const id = enroll.id;
      setEnroll(null); setCode('');
      setFactorId(id); // update the card at once; do not wait for a re-read
      toast.success(txt('تم تفعيل رمز المصادقة', 'Authenticator enabled', locale));
      void supabase.auth.refreshSession().catch(() => {});
    } catch {
      toast.error(txt('الرمز غير صحيح', 'Incorrect code', locale));
    } finally { setBusy(false); }
  };

  const disable = async () => {
    if (!factorId) return;
    setBusy(true);
    try {
      const { error } = await supabase.auth.mfa.unenroll({ factorId });
      if (error) throw error;
      setFactorId(null);
      toast.success(txt('تم إيقاف رمز المصادقة', 'Authenticator disabled', locale));
      void supabase.auth.refreshSession().catch(() => {});
    } catch {
      toast.error(txt('تعذّر الإيقاف. سجّل الدخول بالرمز أولاً ثم أعد المحاولة', 'Could not disable. Sign in with the code first and retry', locale));
    } finally { setBusy(false); }
  };

  const tgStart = async () => {
    setBusy(true);
    try {
      const res = await fetch('/api/auth/2fa/send', { method: 'POST', headers: await getCachedAuthHeaders() });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) { toast.error(j.error || txt('تعذر إرسال الرمز', 'Could not send the code', locale)); return; }
      setTgStep(true); setCode('');
    } catch {
      toast.error(txt('لا يوجد اتصال بالإنترنت', 'No internet connection', locale));
    } finally { setBusy(false); }
  };

  const tgConfirm = async () => {
    if (!/^\d{6}$/.test(code)) { toast.error(txt('اكتب الرمز المكوّن من 6 أرقام', 'Enter the 6-digit code', locale)); return; }
    setBusy(true);
    try {
      const res = await fetch('/api/auth/2fa/verify', { method: 'POST', headers: { ...(await getCachedAuthHeaders()), 'Content-Type': 'application/json' }, body: JSON.stringify({ code, enable: true }) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || 'bad');
      setTgStep(false); setCode('');
      setTg((x) => ({ ...x, enabled: true }));
      toast.success(txt('تم تفعيل المصادقة عبر تليجرام', 'Telegram verification enabled', locale));
    } catch (e) {
      setCode('');
      toast.error(e instanceof Error && e.message !== 'bad' ? e.message : txt('الرمز غير صحيح', 'Incorrect code', locale));
    } finally { setBusy(false); }
  };

  const tgDisable = async () => {
    setBusy(true);
    try {
      const res = await fetch('/api/auth/2fa/disable', { method: 'POST', headers: await getCachedAuthHeaders() });
      if (!res.ok) throw new Error('x');
      setTg((x) => ({ ...x, enabled: false }));
      toast.success(txt('تم إيقاف المصادقة عبر تليجرام', 'Telegram verification disabled', locale));
    } catch {
      toast.error(txt('تعذّر الإيقاف', 'Could not disable', locale));
    } finally { setBusy(false); }
  };

  return (
    <div className="rounded-xl border bg-card shadow-sm overflow-hidden">
      <div className="flex items-center gap-2 border-b px-4 py-2.5 bg-muted/30">
        <ShieldCheck className="h-4 w-4 text-emerald-600 dark:text-foreground" />
        <h3 className="font-semibold text-foreground text-sm">{txt('المصادقة الثنائية', 'Two-factor authentication', locale)}</h3>
      </div>
      <div className="space-y-3 p-4 text-sm">
        {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : factorId ? (
          <>
            <p className="text-emerald-700 dark:text-foreground">{txt('مفعّلة عبر Google Authenticator: يُطلب رمز عند كل تسجيل دخول.', 'Enabled with an authenticator app: a code is required at each sign-in.', locale)}</p>
            <Button variant="outline" size="sm" onClick={disable} disabled={busy}>{txt('إيقاف', 'Disable', locale)}</Button>
          </>
        ) : tg.enabled ? (
          <>
            <p className="text-emerald-700 dark:text-foreground">{txt('مفعّلة عبر رمز تليجرام: يصلك رمز على بوت AttenDo عند كل تسجيل دخول.', 'Enabled with a Telegram code: a code is sent to the AttenDo bot at each sign-in.', locale)}</p>
            <Button variant="outline" size="sm" onClick={tgDisable} disabled={busy}>{txt('إيقاف', 'Disable', locale)}</Button>
          </>
        ) : enroll ? (
          <>
            <p className="text-muted-foreground">{txt('امسح الـQR بتطبيق المصادقة ثم اكتب الرمز.', 'Scan the QR with your authenticator app, then enter the code.', locale)}</p>
            <img loading="lazy" decoding="async" src={enroll.qr} alt="QR" className="mx-auto h-44 w-44 rounded bg-white p-2" />
            <p className="break-all text-center font-mono text-xs" dir="ltr">{enroll.secret}</p>
            <TotpCodeInput value={code} onChange={setCode} disabled={busy} />
            <div className="flex gap-2">
              <Button size="sm" onClick={confirm} disabled={busy}>{txt('تأكيد وتفعيل', 'Verify and enable', locale)}</Button>
              <Button size="sm" variant="ghost" onClick={() => { setEnroll(null); setCode(''); }} disabled={busy}>{txt('إلغاء', 'Cancel', locale)}</Button>
            </div>
          </>
        ) : tgStep ? (
          <>
            <p className="text-muted-foreground">{txt('أرسلنا رمزًا إلى بوت AttenDo على تليجرام. اكتبه لتأكيد التفعيل.', 'We sent a code to the AttenDo Telegram bot. Enter it to confirm.', locale)}</p>
            <TotpCodeInput value={code} onChange={setCode} disabled={busy} autoFocus />
            <div className="flex gap-2">
              <Button size="sm" onClick={tgConfirm} disabled={busy}>{txt('تأكيد وتفعيل', 'Verify and enable', locale)}</Button>
              <Button size="sm" variant="ghost" onClick={() => { setTgStep(false); setCode(''); }} disabled={busy}>{txt('إلغاء', 'Cancel', locale)}</Button>
            </div>
          </>
        ) : (
          <>
            <p className="text-muted-foreground">{txt('اختياري: يضيف خطوة تأكيد بعد كلمة المرور. اختر الطريقة:', 'Optional: adds a confirmation step after your password. Choose a method:', locale)}</p>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" onClick={start} disabled={busy}>{txt('Google Authenticator', 'Authenticator app', locale)}</Button>
              <Button size="sm" variant="outline" onClick={tgStart} disabled={busy || !tg.linked}>{txt('رمز تليجرام', 'Telegram code', locale)}</Button>
            </div>
            {!tg.linked && <p className="text-xs text-muted-foreground">{txt('رمز تليجرام يتطلب توثيق رقم هاتفك عبر بوت AttenDo أولًا.', 'A Telegram code needs your phone verified through the AttenDo bot first.', locale)}</p>}
          </>
        )}
      </div>
    </div>
  );
}

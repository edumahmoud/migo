'use client';

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { CheckCircle2, Loader2, ShieldCheck } from 'lucide-react';
import { motion } from 'framer-motion';
import { toast } from 'sonner';
import { supabase } from '@/lib/supabase';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { InputOTP, InputOTPGroup, InputOTPSlot } from '@/components/ui/input-otp';
import { useTranslations } from '@/i18n/use-translations';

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
            <InputOTPSlot key={i} index={i} className="h-12 w-10 sm:h-14 sm:w-12 rounded-xl border text-xl font-mono font-semibold first:rounded-xl first:border-l last:rounded-xl" />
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
  const [state, setState] = useState<'checking' | 'ok' | 'challenge'>('checking');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);

  const check = useCallback(async () => {
    try {
      const { data } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
      setState(data && data.nextLevel === 'aal2' && data.currentLevel !== 'aal2' ? 'challenge' : 'ok');
    } catch {
      setState('ok'); // never block on a lookup failure; the server still enforces
    }
  }, []);

  useEffect(() => { void check(); }, [check]);

  const submit = async (override?: string) => {
    const c = override ?? code;
    if (busy) return;
    if (!/^\d{6}$/.test(c)) { toast.error(txt('اكتب الكود المكوّن من 6 أرقام', 'Enter the 6-digit code', locale)); return; }
    setBusy(true);
    try {
      const factorId = await firstVerifiedTotpId();
      if (!factorId) { setState('ok'); return; }
      const ch = await supabase.auth.mfa.challenge({ factorId });
      if (ch.error) throw ch.error;
      const v = await supabase.auth.mfa.verify({ factorId, challengeId: ch.data.id, code: c });
      if (v.error) throw v.error;
      setCode('');
      setState('ok');
    } catch {
      setCode('');
      toast.error(txt('الكود غير صحيح', 'Incorrect code', locale));
    } finally {
      setBusy(false);
    }
  };

  if (state === 'ok') return <>{children}</>;
  if (state === 'checking') {
    return <div className="flex min-h-screen items-center justify-center bg-gradient-to-br from-sky-50 to-teal-50"><Loader2 className="h-6 w-6 animate-spin text-sky-700" /></div>;
  }
  return <MfaChallengeCard code={code} setCode={setCode} busy={busy} onSubmit={(v) => { void submit(v); }} onSignOut={onSignOut} locale={locale} />;
}

export function MfaChallengeCard({ code, setCode, busy, onSubmit, onSignOut, locale }: {
  code: string; setCode: (v: string) => void; busy: boolean; onSubmit: (v?: string) => void; onSignOut?: () => void; locale: string;
}) {
  return (
    <div className="min-h-screen bg-gradient-to-br from-sky-50 via-slate-50 to-teal-50 p-3 sm:p-6 flex items-center justify-center" dir={locale === 'en' ? 'ltr' : 'rtl'}>
      <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5 }} className="w-full max-w-md">
        <Card className="border-0 shadow-2xl bg-white/95 dark:bg-card/95 backdrop-blur-sm">
          <CardHeader className="text-center pb-1 pt-6">
            <motion.div
              initial={{ scale: 0 }} animate={{ scale: 1 }}
              transition={{ delay: 0.2, type: 'spring', stiffness: 200 }}
              className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-sky-600 to-teal-500 shadow-lg"
            >
              <ShieldCheck className="h-7 w-7 text-white" />
            </motion.div>
            <CardTitle className="text-xl font-bold">{txt('تأكيد الدخول', 'Confirm sign-in', locale)}</CardTitle>
            <CardDescription className="text-sm mt-1">
              {txt('اكتب الكود المكوّن من 6 أرقام من تطبيق المصادقة (Google Authenticator أو ما يماثله).', 'Enter the 6-digit code from your authenticator app.', locale)}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4 pt-4 pb-6">
            <TotpCodeInput value={code} onChange={setCode} onComplete={(v) => { onSubmit(v); }} disabled={busy} autoFocus />
            <Button
              onClick={() => onSubmit()}
              disabled={busy || code.length !== 6}
              className="w-full h-11 text-base font-semibold bg-gradient-to-l from-sky-700 to-teal-600 hover:from-sky-800 hover:to-teal-700"
            >
              {busy ? <Loader2 className="h-5 w-5 animate-spin" /> : <><CheckCircle2 className="h-5 w-5 me-2" />{txt('تأكيد', 'Confirm', locale)}</>}
            </Button>
            {onSignOut && (
              <Button variant="ghost" className="w-full text-muted-foreground" onClick={onSignOut}>{txt('تسجيل الخروج', 'Sign out', locale)}</Button>
            )}
          </CardContent>
        </Card>
      </motion.div>
    </div>
  );
}

/** Settings card (admin / superadmin): turn the authenticator on or off. */
export function AdminMfaSettings() {
  const { locale } = useTranslations();
  const [loading, setLoading] = useState(true);
  const [factorId, setFactorId] = useState<string | null>(null);
  const [enroll, setEnroll] = useState<{ id: string; qr: string; secret: string } | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try { setFactorId(await firstVerifiedTotpId()); } finally { setLoading(false); }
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
      const { data, error } = await supabase.auth.mfa.enroll({ factorType: 'totp', friendlyName: 'AttenDo admin' });
      if (error || !data) throw error ?? new Error('enroll');
      setEnroll({ id: data.id, qr: data.totp.qr_code, secret: data.totp.secret });
    } catch {
      toast.error(txt('تعذّر بدء التفعيل', 'Could not start setup', locale));
    } finally { setBusy(false); }
  };

  const confirm = async () => {
    if (!enroll || !/^\d{6}$/.test(code)) { toast.error(txt('اكتب الكود المكوّن من 6 أرقام', 'Enter the 6-digit code', locale)); return; }
    setBusy(true);
    try {
      const ch = await supabase.auth.mfa.challenge({ factorId: enroll.id });
      if (ch.error) throw ch.error;
      const v = await supabase.auth.mfa.verify({ factorId: enroll.id, challengeId: ch.data.id, code });
      if (v.error) throw v.error;
      setEnroll(null); setCode('');
      toast.success(txt('تم تفعيل كود المصادقة', 'Authenticator enabled', locale));
      await load();
    } catch {
      toast.error(txt('الكود غير صحيح', 'Incorrect code', locale));
    } finally { setBusy(false); }
  };

  const disable = async () => {
    if (!factorId) return;
    setBusy(true);
    try {
      const { error } = await supabase.auth.mfa.unenroll({ factorId });
      if (error) throw error;
      toast.success(txt('تم إيقاف كود المصادقة', 'Authenticator disabled', locale));
      await load();
    } catch {
      toast.error(txt('تعذّر الإيقاف. سجّل الدخول بالكود أولاً ثم أعد المحاولة', 'Could not disable. Sign in with the code first and retry', locale));
    } finally { setBusy(false); }
  };

  return (
    <div className="rounded-xl border bg-card shadow-sm overflow-hidden">
      <div className="flex items-center gap-2 border-b px-4 py-2.5 bg-muted/30">
        <ShieldCheck className="h-4 w-4 text-emerald-600" />
        <h3 className="font-semibold text-foreground text-sm">{txt('كود المصادقة (TOTP) للأدمن', 'Admin authenticator code (TOTP)', locale)}</h3>
      </div>
      <div className="space-y-3 p-4 text-sm">
        {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : factorId ? (
          <>
            <p className="text-emerald-700 dark:text-emerald-400">{txt('مفعّل: يُطلب كود عند كل تسجيل دخول.', 'Enabled: a code is required at each sign-in.', locale)}</p>
            <Button variant="outline" size="sm" onClick={disable} disabled={busy}>{txt('إيقاف', 'Disable', locale)}</Button>
          </>
        ) : enroll ? (
          <>
            <p className="text-muted-foreground">{txt('امسح الـQR بتطبيق المصادقة ثم اكتب الكود.', 'Scan the QR with your authenticator app, then enter the code.', locale)}</p>
            <img src={enroll.qr} alt="QR" className="mx-auto h-44 w-44 rounded bg-white p-2" />
            <p className="break-all text-center font-mono text-xs" dir="ltr">{enroll.secret}</p>
            <TotpCodeInput value={code} onChange={setCode} disabled={busy} />
            <Button size="sm" onClick={confirm} disabled={busy}>{txt('تأكيد وتفعيل', 'Verify and enable', locale)}</Button>
          </>
        ) : (
          <>
            <p className="text-muted-foreground">{txt('اختياري: يضيف خطوة كود من تطبيق المصادقة لحسابات الأدمن.', 'Optional: adds an authenticator-code step for admin accounts.', locale)}</p>
            <Button size="sm" onClick={start} disabled={busy}>{txt('تفعيل', 'Enable', locale)}</Button>
          </>
        )}
      </div>
    </div>
  );
}

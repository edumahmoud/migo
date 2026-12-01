'use client';

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Loader2, ShieldCheck } from 'lucide-react';
import { toast } from 'sonner';
import { supabase } from '@/lib/supabase';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useTranslations } from '@/i18n/use-translations';

const txt = (ar: string, en: string, locale: string) => (locale === 'en' ? en : ar);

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

  const submit = async () => {
    if (!/^\d{6}$/.test(code)) { toast.error(txt('اكتب الكود المكوّن من 6 أرقام', 'Enter the 6-digit code', locale)); return; }
    setBusy(true);
    try {
      const factorId = await firstVerifiedTotpId();
      if (!factorId) { setState('ok'); return; }
      const ch = await supabase.auth.mfa.challenge({ factorId });
      if (ch.error) throw ch.error;
      const v = await supabase.auth.mfa.verify({ factorId, challengeId: ch.data.id, code });
      if (v.error) throw v.error;
      setCode('');
      setState('ok');
    } catch {
      toast.error(txt('الكود غير صحيح', 'Incorrect code', locale));
    } finally {
      setBusy(false);
    }
  };

  if (state === 'ok') return <>{children}</>;
  if (state === 'checking') {
    return <div className="flex min-h-screen items-center justify-center"><Loader2 className="h-6 w-6 animate-spin" /></div>;
  }
  return (
    <div className="flex min-h-screen items-center justify-center p-4" dir={locale === 'en' ? 'ltr' : 'rtl'}>
      <div className="w-full max-w-sm space-y-4 rounded-xl border bg-card p-6 shadow-sm">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-5 w-5 text-emerald-600" />
          <h2 className="font-semibold">{txt('تأكيد الدخول', 'Confirm sign-in', locale)}</h2>
        </div>
        <p className="text-sm text-muted-foreground">
          {txt('اكتب الكود من تطبيق المصادقة (Google Authenticator أو ما يماثله).', 'Enter the code from your authenticator app.', locale)}
        </p>
        <Input
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={6}
          dir="ltr"
          className="text-center tracking-[0.5em] text-lg"
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
          onKeyDown={(e) => { if (e.key === 'Enter') void submit(); }}
        />
        <Button className="w-full" onClick={submit} disabled={busy}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : txt('تأكيد', 'Confirm', locale)}
        </Button>
        {onSignOut && (
          <Button variant="ghost" className="w-full" onClick={onSignOut}>{txt('تسجيل الخروج', 'Sign out', locale)}</Button>
        )}
      </div>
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
            <Input inputMode="numeric" maxLength={6} dir="ltr" className="text-center tracking-[0.4em]" value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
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

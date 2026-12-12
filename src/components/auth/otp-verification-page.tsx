'use client';

import { useState, useCallback, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { motion } from 'framer-motion';
import { Loader2, RefreshCw, LogOut, CheckCircle2, Phone, Send, Pencil } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { toast } from 'sonner';
import { useAuthStore } from '@/stores/auth-store';
import { useAppStore } from '@/stores/app-store';
import { getCachedAuthHeaders } from '@/lib/client-auth';
import { phoneVerificationHintKey } from '@/lib/messaging/phone-verification-copy';
import { useInstitutionStore } from '@/stores/institution-store';
import { useTranslations } from '@/i18n/use-translations';
import { normalizePhoneToE164 } from '@/lib/phone-utils';

type SessionStatus =
  | 'loading'           // initial load
  | 'pending_start'     // waiting for user to click Start in Telegram
  | 'otp_sent'          // OTP sent, user should enter it
  | 'verified'          // success — phone verified
  | 'expired'           // session timed out
  | 'init_error'        // failed to create session
  | 'bot_not_configured'; // env vars missing

export default function OtpVerificationPage() {
  const { t } = useTranslations();
  const { institution, loaded, fetchInstitution } = useInstitutionStore();
  useEffect(() => { if (!loaded) void fetchInstitution(); }, [loaded, fetchInstitution]);
  const router = useRouter();
  const { signOut, user, setUser } = useAuthStore();
  const { reset: resetAppStore } = useAppStore();

  const [otpCode, setOtpCode] = useState('');
  const [verifying, setVerifying] = useState(false);
  const [initiating, setInitiating] = useState(true);
  const [cooldown, setCooldown] = useState(0);
  const [status, setStatus] = useState<SessionStatus>('loading');
  const [deepLink, setDeepLink] = useState<string | null>(null);
  const [botUsername, setBotUsername] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  // Which channel the current session used. WhatsApp needs no Telegram step: the code
  // is already on its way, so the screen goes straight to the input.
  const [channel, setChannel] = useState<'telegram' | 'authevo'>('telegram');
  const [editingPhone, setEditingPhone] = useState(false);
  const [newPhone, setNewPhone] = useState('');
  const [savingPhone, setSavingPhone] = useState(false);

  const phone = (user as { phone?: string } | null)?.phone ?? null;

  // sessionStorage keys let a page reload (e.g. after the user followed the
  // Telegram link inside the in-app webview and pressed back) resume the SAME
  // session instead of starting a new one and invalidating the code that was
  // already sent to Telegram.
  const TG_LINK_KEY = 'tg_verify_deep_link';
  const TG_BOT_KEY = 'tg_verify_bot';
  const saveSessionLink = (link: string | null, bot: string | null) => {
    try {
      if (link) sessionStorage.setItem(TG_LINK_KEY, link); else sessionStorage.removeItem(TG_LINK_KEY);
      if (bot) sessionStorage.setItem(TG_BOT_KEY, bot); else sessionStorage.removeItem(TG_BOT_KEY);
    } catch { /* storage unavailable — resume after reload just won't work */ }
  };
  const clearSessionLink = () => {
    try { sessionStorage.removeItem(TG_LINK_KEY); sessionStorage.removeItem(TG_BOT_KEY); } catch {}
  };

  // 1. Open a verification session on mount. If one is already in progress
  //    (page reloaded after following the Telegram link), resume it: landing
  //    back on the code-entry step when the code was already sent, instead of
  //    restarting the flow and invalidating that code.
  const init = useCallback(async (forceNew = false) => {
    setInitiating(true);
    setStatus('loading');
    setErrorMessage(null);
    try {
      const headers = await getCachedAuthHeaders();

      if (!forceNew) {
        const stRes = await fetch('/api/auth/verification-status', { headers });
        const st = await stRes.json();
        if (st.status === 'otp_sent') {
          setChannel(st.channel === 'authevo' ? 'authevo' : 'telegram');
          clearSessionLink();
          setStatus('otp_sent');
          return;
        }
        if (st.status === 'verified') {
          clearSessionLink();
          setStatus('verified');
          return;
        }
        if (st.status === 'pending_start') {
          let savedLink: string | null = null;
          let savedBot: string | null = null;
          try {
            savedLink = sessionStorage.getItem(TG_LINK_KEY);
            savedBot = sessionStorage.getItem(TG_BOT_KEY);
          } catch {}
          if (savedLink) {
            setDeepLink(savedLink);
            setBotUsername(savedBot);
            setStatus('pending_start');
            return;
          }
          // No saved link (app was killed) — fall through to a fresh session.
        }
      }

      const res = await fetch('/api/auth/initiate-telegram-verification', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
      });
      const json = await res.json();
      if (json.success && json.channel === 'authevo') {
        setChannel('authevo');
        setStatus('otp_sent');
        setCooldown(json.cooldown_seconds ?? 30);
      } else if (json.success) {
        setChannel('telegram');
        setDeepLink(json.deep_link);
        setBotUsername(json.bot_username);
        saveSessionLink(json.deep_link, json.bot_username ?? null);
        setStatus('pending_start');
        setCooldown(60);
      } else if (json.code === 'OTP_ALREADY_PENDING') {
        // A code is already on its way to WhatsApp: ask for it instead of sending another.
        setChannel('authevo');
        setStatus('otp_sent');
        setCooldown(json.cooldown_seconds ?? 30);
      } else if (json.code === 'RATE_LIMIT_EXCEEDED') {
        setChannel('authevo');
        setStatus('otp_sent');
        setCooldown(json.retry_after_seconds ?? 30);
        setErrorMessage(json.error || null);
      } else {
        setStatus('init_error');
        setErrorMessage(json.code === 'SMS_OTP_UNAVAILABLE' ? t('otp.smsOtpUnavailable') : json.error || t('otp.sessionStartFailed'));
      }
    } catch {
      setStatus('init_error');
      setErrorMessage(t('common.unexpectedError'));
    } finally {
      setInitiating(false);
    }
  }, [t]);

  useEffect(() => { init(); }, [init]);

  // 2. Cooldown timer
  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = setInterval(() => setCooldown(c => c - 1), 1000);
    return () => clearInterval(timer);
  }, [cooldown]);

  // 3. Poll /api/auth/verification-status while status === 'pending_start'
  //    (no page reload — just internal state update)
  useEffect(() => {
    if (status !== 'pending_start') return;
    const interval = setInterval(async () => {
      try {
        const res = await fetch('/api/auth/verification-status', {
          headers: await getCachedAuthHeaders(),
        });
        const json = await res.json();
        if (json.status === 'otp_sent') {
          clearSessionLink();
          setStatus('otp_sent');
          toast.success(t('otp.codeSentToast'));
        } else if (json.status === 'verified') {
          setStatus('verified');
          toast.success(t('otp.verifiedOpeningActivation'));
          // CRITICAL: refresh the auth-store user before redirecting,
          // so page.tsx routing sees the updated account_status='pending'
          // (was 'pending_verification' before OTP verification).
          // Without this refresh, the cached user still has the old
          // status and routing may render the wrong page.
          try {
            const meRes = await fetch('/api/auth/me', {
              headers: await getCachedAuthHeaders(),
            });
            const meJson = await meRes.json();
            if (meJson.profile) {
              setUser(meJson.profile);
            }
          } catch {
            // silent — the redirect will still trigger a page reload
          }
          setTimeout(() => router.push('/'), 1000);
        } else if (json.status === 'expired') {
          clearSessionLink();
          setStatus('expired');
        }
      } catch {
        // silent — keep polling
      }
    }, 3000);
    return () => clearInterval(interval);
  }, [status, router, setUser]);

  // 4. Verify OTP
  const handleVerify = async () => {
    if (otpCode.length !== 6) { toast.error(t('otp.enterSixDigitCode')); return; }
    setVerifying(true);
    try {
      const res = await fetch('/api/auth/verify-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(await getCachedAuthHeaders()) },
        body: JSON.stringify({ code: otpCode.trim() }),
      });
      const json = await res.json();
      if (json.success) {
        clearSessionLink();
        setStatus('verified');
        toast.success(t('otp.phoneVerifiedSuccess'));
        // CRITICAL: refresh auth-store user before redirecting, so
        // page.tsx routing sees account_status='pending' (was
        // 'pending_verification' before OTP verification).
        try {
          const meRes = await fetch('/api/auth/me', {
            headers: await getCachedAuthHeaders(),
          });
          const meJson = await meRes.json();
          if (meJson.profile) {
            setUser(meJson.profile);
          }
        } catch {
          // silent — redirect still triggers page reload
        }
        setTimeout(() => router.push('/'), 1000);
      } else {
        toast.error(json.error || t('auth.invalidCode'));
      }
    } catch {
      toast.error(t('common.unexpectedError'));
    } finally {
      setVerifying(false);
    }
  };

  // 5. Resend (restart the verification flow)
  const handleResend = async () => {
    setOtpCode('');
    clearSessionLink();
    await init(true);
  };

  // 6. Update phone (when stored phone is wrong/missing)
  const handleSavePhone = async () => {
    const normalized = normalizePhoneToE164(newPhone.trim());
    if (!normalized) {
      toast.error(t('otp.invalidPhoneExample'));
      return;
    }
    setSavingPhone(true);
    try {
      // Re-call initiate with the new phone — it will normalize + persist
      // and create a new session in one step.
      const res = await fetch('/api/auth/initiate-telegram-verification', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(await getCachedAuthHeaders()) },
        body: JSON.stringify({ phone: newPhone.trim() }),
      });
      const json = await res.json();
      if (json.success && json.channel === 'authevo') {
        toast.success(t('otp.phoneUpdatedNewSession'));
        setEditingPhone(false);
        setNewPhone('');
        setChannel('authevo');
        setStatus('otp_sent');
        setCooldown(json.cooldown_seconds ?? 30);
      } else if (json.success) {
        toast.success(t('otp.phoneUpdatedNewSession'));
        setEditingPhone(false);
        setNewPhone('');
        setChannel('telegram');
        setDeepLink(json.deep_link);
        setBotUsername(json.bot_username);
        saveSessionLink(json.deep_link, json.bot_username ?? null);
        setStatus('pending_start');
      } else {
        toast.error(json.error || t('otp.phoneUpdateFailed'));
      }
    } catch {
      toast.error(t('common.unexpectedError'));
    } finally {
      setSavingPhone(false);
    }
  };

  const handleSignOut = () => {
    resetAppStore();
    try { signOut(); } catch {}
    router.push('/');
  };

  // Loading screen
  if (initiating) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-sky-50 to-teal-50 dark:from-background dark:via-background dark:to-background">
        <div className="flex items-center gap-2 text-sky-700 dark:text-foreground">
          <Loader2 className="h-5 w-5 animate-spin" />
          <span>{t('otp.preparingSession')}</span>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-sky-50 via-slate-50 to-teal-50 dark:from-background dark:via-background dark:to-background p-3 sm:p-6 flex items-center justify-center">
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.5 }}
        className="w-full max-w-md"
      >
        <Card className="border-0 shadow-2xl bg-white/95 dark:bg-none dark:bg-card/95 backdrop-blur-sm">
          <CardHeader className="text-center pb-1 pt-6">
            <motion.div
              initial={{ scale: 0 }}
              animate={{ scale: 1 }}
              transition={{ delay: 0.2, type: 'spring', stiffness: 200 }}
              className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-sky-600 to-teal-500 shadow-lg dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border"
            >
              <Send className="h-7 w-7 text-white" />
            </motion.div>
            <CardTitle className="text-xl font-bold">{t('otp.confirmPhoneTitle')}</CardTitle>
            <CardDescription className="text-sm mt-1">
              {status === 'otp_sent'
                ? channel === 'authevo'
                  ? t('otp.codeSentWhatsApp')
                  : t('otp.codeSentDesc')
                : status === 'pending_start'
                  ? t('otp.openTelegramDesc')
                  : t(phoneVerificationHintKey(institution?.messaging_channel, institution?.sms_provider))}
            </CardDescription>
          </CardHeader>

          <CardContent className="pt-2 px-6 pb-6 space-y-4">
            {/* Phone info */}
            {phone && !editingPhone && (
              <div className="flex items-center justify-center gap-2 text-sm text-muted-foreground">
                <Phone className="h-4 w-4" />
                <span dir="ltr">{phone}</span>
                <button
                  type="button"
                  onClick={() => { setEditingPhone(true); setNewPhone(phone || ''); }}
                  className="text-xs text-sky-600 hover:underline inline-flex items-center gap-1 dark:text-foreground"
                  title={t('otp.editNumber')}
                >
                  <Pencil className="h-3 w-3" />
                </button>
              </div>
            )}

            {/* Phone edit form */}
            {editingPhone && (
              <div className="rounded-lg border border-sky-200 bg-sky-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm p-3 space-y-2 dark:border-border">
                <Label htmlFor="new-phone" className="text-xs font-medium">
                  {t('otp.enterCorrectNumber')}
                </Label>
                <Input
                  id="new-phone"
                  type="tel"
                  value={newPhone}
                  onChange={(e) => setNewPhone(e.target.value)}
                  placeholder="01000000000"
                  dir="ltr"
                  disabled={savingPhone}
                  className="text-sm h-10"
                  autoFocus
                />
                <div className="text-[10px] text-muted-foreground">
                  {t('otp.willBeConvertedTo')} <span dir="ltr" className="font-mono">{normalizePhoneToE164(newPhone) || '—'}</span>
                </div>
                <div className="flex gap-2">
                  <Button
                    type="button"
                    size="sm"
                    onClick={handleSavePhone}
                    disabled={savingPhone || !newPhone.trim()}
                    className="h-8 text-xs"
                  >
                    {savingPhone ? (
                      <><Loader2 className="h-3 w-3 animate-spin me-1" />{t('otp.saving')}</>
                    ) : (
                      t('otp.saveAndResend')
                    )}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => { setEditingPhone(false); setNewPhone(''); }}
                    disabled={savingPhone}
                    className="h-8 text-xs"
                  >
                    {t('common.cancel')}
                  </Button>
                </div>
              </div>
            )}

            {/* STEP 1: Open Telegram */}
            {status === 'pending_start' && deepLink && !editingPhone && (
              <div className="space-y-3">
                <div className="rounded-lg bg-sky-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm border border-sky-200 dark:border-border p-3 text-sm text-sky-700 dark:text-foreground space-y-1">
                  <div className="font-semibold">{t('otp.step1OpenTelegram')}</div>
                  <div className="text-xs opacity-80">
                    {t('otp.step1Desc')}
                  </div>
                </div>
                <a href={deepLink} target="_blank" rel="noopener noreferrer">
                  <Button
                    type="button"
                    className="w-full h-11 text-base font-semibold bg-gradient-to-l from-sky-700 to-teal-600 hover:from-sky-800 hover:to-teal-700 dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border"
                  >
                    <Send className="h-5 w-5 me-2" /> {t('otp.openTelegram')}
                  </Button>
                </a>
                <div className="text-center text-xs text-muted-foreground flex items-center justify-center gap-2">
                  <Loader2 className="h-3 w-3 animate-spin" />
                  <span>{t('otp.waitingForStart')}</span>
                </div>
              </div>
            )}

            {/* STEP 2: Enter OTP */}
            {status === 'otp_sent' && (
              <div className="space-y-3">
                <div className="rounded-lg bg-teal-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm border border-teal-200 dark:border-border p-3 text-sm text-teal-700 dark:text-foreground space-y-1">
                  <div className="font-semibold">
                    {channel === 'authevo' ? t('otp.codeSentTitleWhatsApp') : t('otp.codeSentTitle')}
                  </div>
                  <div className="text-xs opacity-80">
                    {channel === 'authevo' ? t('otp.codeSentDescWhatsApp') : t('otp.enterCodeFromBot')}
                  </div>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="otp-input" className="text-sm font-medium text-center block">
                    {t('otp.enterVerificationCode')}
                  </Label>
                  <Input
                    id="otp-input"
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    placeholder="••••••"
                    value={otpCode}
                    onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    className="text-center text-2xl font-mono tracking-[0.5em] h-14"
                    disabled={verifying}
                    onKeyDown={(e) => { if (e.key === 'Enter' && otpCode.length === 6) handleVerify(); }}
                    autoFocus
                  />
                </div>
                <Button
                  onClick={handleVerify}
                  disabled={verifying || otpCode.length !== 6}
                  className="w-full h-11 text-base font-semibold bg-gradient-to-l from-sky-700 to-teal-600 hover:from-sky-800 hover:to-teal-700 dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border"
                >
                  {verifying ? (
                    <><Loader2 className="h-5 w-5 animate-spin me-2" />{t('otp.verifying')}</>
                  ) : (
                    <><CheckCircle2 className="h-5 w-5 me-2" />{t('otp.confirmCode')}</>
                  )}
                </Button>
              </div>
            )}

            {/* Init error */}
            {status === 'init_error' && errorMessage && (
              <div className="rounded-lg bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-500/30 p-3 text-sm text-rose-700 dark:text-rose-300">
                {errorMessage}
              </div>
            )}

            {/* Expired */}
            {status === 'expired' && (
              <div className="rounded-lg bg-amber-50 dark:bg-amber-500/15 border border-amber-200 dark:border-amber-500/30 p-3 text-sm text-amber-700 dark:text-foreground space-y-2">
                <div className="font-semibold">{t('otp.sessionExpired')}</div>
                <Button onClick={handleResend} size="sm" variant="outline">{t('otp.requestNewCode')}</Button>
              </div>
            )}

            {/* Verified — redirecting */}
            {status === 'verified' && (
              <div className="rounded-lg bg-teal-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm border border-teal-200 dark:border-border p-3 text-sm text-teal-700 dark:text-foreground space-y-2 text-center">
                <Loader2 className="h-5 w-5 animate-spin mx-auto" />
                <div>{t('otp.verifiedRedirecting')}</div>
              </div>
            )}

            {/* Footer: resend + logout */}
            <div className="flex items-center justify-between">
              <button
                onClick={handleResend}
                disabled={cooldown > 0 || initiating}
                className="text-xs text-sky-600 hover:text-sky-700 font-medium disabled:opacity-50 flex items-center gap-1 dark:text-foreground dark:hover:text-foreground"
              >
                {cooldown > 0 ? (
                  <><RefreshCw className="h-3 w-3" />{t('otp.resendCooldown', { seconds: cooldown })}</>
                ) : (
                  <><RefreshCw className="h-3 w-3" />{t('otp.requestNewCode')}</>
                )}
              </button>
              <button
                onClick={handleSignOut}
                className="text-xs text-muted-foreground hover:text-foreground flex items-center gap-1"
              >
                <LogOut className="h-3 w-3" />{t('auth.logout')}
              </button>
            </div>

            {/* Bot username footer */}
            {botUsername && (
              <p className="text-center text-xs text-muted-foreground">
                {t('otp.botLabel')} <span dir="ltr">@{botUsername}</span>
              </p>
            )}
          </CardContent>
        </Card>
      </motion.div>
    </div>
  );
}

'use client';

import { useState, useEffect, useCallback } from 'react';
import { motion } from 'framer-motion';
import { Mail, ArrowRight, Loader2, CheckCircle2, Clock } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { InstitutionLogo } from '@/components/shared/institution-logo';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { useTranslations } from '@/i18n/use-translations';
import { useInstitutionStore } from '@/stores/institution-store';
import { toast } from 'sonner';

// ─── Constants ───
const REQUEST_TIMEOUT_MS = 15_000; // 15 seconds timeout for the API call
const COOLDOWN_SECONDS = 60; // Cooldown between reset emails (Supabase free plan = 2 emails/hour)
const STORAGE_KEY = 'attendo_reset_pwd_last_sent';

// ─── Helpers ───
function getLastSentTime(): number {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? parseInt(raw, 10) : 0;
  } catch {
    return 0;
  }
}

function setLastSentTime(ts: number) {
  try {
    localStorage.setItem(STORAGE_KEY, String(ts));
  } catch { /* ignore */ }
}

/** Basic email format check — avoids sending obviously invalid emails to the API */
function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}

/**
 * Wrap a Supabase promise with a timeout.
 *
 * CRITICAL: Supabase clients resolve with { data, error } even on failure —
 * they don't throw. The previous version of this wrapper only checked for
 * thrown errors, which meant Supabase errors were silently swallowed and
 * the success branch ran (showing a false "email sent" message).
 *
 * Now: extracts the inner `error` from the Supabase response so the caller
 * can check a single `error` variable for both timeout/connection errors
 * AND Supabase-returned errors.
 */
function withSupabaseTimeout<Res extends { data: unknown; error: { message: string; status?: number; code?: string } | null }>(
  promise: Promise<Res>,
  ms: number,
  t: (key: string, params?: Record<string, string | number | Date>) => string,
): Promise<{ data: Res['data'] | null; error: { message: string; status?: number; code?: string } | null }> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      resolve({ data: null, error: { message: t('auth.requestTimeoutSeconds', { seconds: String(Math.round(ms / 1000)) }) } });
    }, ms);

    promise
      .then((res) => {
        clearTimeout(timer);
        // Forward Supabase errors so the caller sees them in `error`
        if (res.error) {
          resolve({ data: null, error: { message: res.error.message, status: res.error.status, code: (res.error as any).code } });
        } else {
          resolve({ data: res.data, error: null });
        }
      })
      .catch((err) => {
        clearTimeout(timer);
        resolve({ data: null, error: { message: err?.message || t('auth.connectionErrorOccurred'), status: err?.status, code: (err as any)?.code } });
      });
  });
}

interface ForgotPasswordFormProps {
  onBackToLogin: () => void;
}

export default function ForgotPasswordForm({ onBackToLogin }: ForgotPasswordFormProps) {
  const [email, setEmail] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [emailSent, setEmailSent] = useState(false);
  const [cooldownRemaining, setCooldownRemaining] = useState(0);
  const { t, direction } = useTranslations();
  const { institution, fetchInstitution, loaded } = useInstitutionStore();
  useEffect(() => {
    if (!loaded) fetchInstitution();
  }, [loaded, fetchInstitution]);
  const displayName = institution?.name || t('common.appName');

  // ─── Cooldown timer ───
  // Prevents the user from sending another reset email until the cooldown expires.
  // This protects against Supabase's 2 emails/hour limit.
  useEffect(() => {
    const lastSent = getLastSentTime();
    const elapsed = Math.floor((Date.now() - lastSent) / 1000);
    const remaining = Math.max(0, COOLDOWN_SECONDS - elapsed);

    if (remaining > 0) {
      setCooldownRemaining(remaining);
    }

    const interval = setInterval(() => {
      setCooldownRemaining(prev => {
        if (prev <= 1) {
          clearInterval(interval);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);

    return () => clearInterval(interval);
  }, []);

  const formatCooldown = useCallback((seconds: number) => {
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    if (m > 0) return `${m}:${s.toString().padStart(2, '0')}`;
    return `${s} ${t('auth.seconds')}`;
  }, [t]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    // ── Pre-flight checks ──
    if (!email.trim()) {
      toast.error(t('auth.pleaseEnterEmail'));
      return;
    }
    if (!isValidEmail(email)) {
      toast.error(t('auth.invalidEmailFormat'));
      return;
    }
    if (cooldownRemaining > 0) {
      toast.error(t('auth.pleaseWaitTime', { time: formatCooldown(cooldownRemaining) }));
      return;
    }
    if (!isSupabaseConfigured) {
      toast.error(t('auth.serverConfigErrorContact'));
      console.error('[ForgotPassword] Supabase is not configured — NEXT_PUBLIC_SUPABASE_URL or ANON_KEY is missing');
      return;
    }

    setIsLoading(true);
    try {
      // ── Call Supabase with a timeout wrapper ──
      // The wrapper extracts both thrown errors and Supabase-returned errors
      // into a single `error` field so we never miss a failure.
      const { error } = await withSupabaseTimeout(
        supabase.auth.resetPasswordForEmail(email, {
          redirectTo: `${window.location.origin}/auth/reset-password`,
        }),
        REQUEST_TIMEOUT_MS,
        t as (key: string, params?: Record<string, string | number | Date>) => string,
      );

      if (error) {
        console.error('[ForgotPassword] Error:', error.message, 'Status:', error.status, 'Code:', error.code);

        const msg = error.message?.toLowerCase() || '';
        const status = error.status;
        const errorCode = error.code;

        if (status === 429 || msg.includes('rate limit') || msg.includes('too many') || msg.includes('429') || msg.includes('email rate limit exceeded')) {
          // Rate limit hit — start cooldown so the user doesn't retry too quickly
          setLastSentTime(Date.now());
          setCooldownRemaining(COOLDOWN_SECONDS);
          toast.error(t('auth.rateLimitExceeded'));
        } else if (msg.includes('timeout') || msg.includes('timed out') || msg.includes('abort') || msg.includes('انتهت مهلة')) {
          toast.error(t('auth.connectionTimeoutCheck'));
        } else if (
          msg.includes('email not found') || msg.includes('user not found') ||
          msg.includes('no user found')
        ) {
          // Don't reveal whether the email exists (security best practice)
          setEmailSent(true);
        } else if (
          msg.includes('redirect') || msg.includes('url not allowed') ||
          msg.includes('invalid redirect') || msg.includes('not allowed') ||
          errorCode === 'url_not_allowed' || status === 403 ||
          msg.includes('requested url is not allowed')
        ) {
          toast.error(t('auth.resetLinkConfigError'));
          console.error('[ForgotPassword] Redirect URL not allowed! Add to Supabase Dashboard > Authentication > URL Configuration > Redirect URLs:', `${window.location.origin}/auth/reset-password`);
        } else if (msg.includes('failed to fetch') || msg.includes('network') || msg.includes('net::')) {
          toast.error(t('auth.serverConnectionFailedCheck'));
        } else if (msg.includes('invalid api key') || msg.includes('invalid api') || status === 401) {
          toast.error(t('auth.serverConfigContactTech'));
          console.error('[ForgotPassword] API key issue — check NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY');
        } else {
          // Show the actual error message so the user can report it —
          // a generic message makes debugging impossible.
          const displayMsg = error.message?.length > 100
            ? error.message.substring(0, 100) + '...'
            : error.message;
          toast.error(t('auth.errorWithMessage', { message: displayMsg }));
          console.error('[ForgotPassword] Unhandled error — full details:', JSON.stringify(error));
        }
        return;
      }

      // ── Success ──
      setLastSentTime(Date.now());
      setCooldownRemaining(COOLDOWN_SECONDS);
      setEmailSent(true);
      toast.success(t('auth.resetLinkSentSuccess'));
    } catch (err) {
      console.error('[ForgotPassword] Unexpected error:', err);
      toast.error(t('auth.unexpectedErrorRetry'));
    } finally {
      setIsLoading(false);
    }
  };

  const canResend = cooldownRemaining === 0 && !isLoading;

  return (
    <div dir={direction} className="w-full max-w-md mx-auto flex flex-col h-full sm:h-auto">
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.5, ease: 'easeOut' as const }}
      >
        <Card className="border-0 shadow-2xl bg-white/95 dark:bg-none dark:bg-card/95 backdrop-blur-sm flex-1 sm:flex-none flex flex-col sm:block">
          <CardHeader className="text-center pb-1 pt-3 sm:pt-6 sm:pb-2 px-4 sm:px-6">
            {(
              <motion.div
                initial={{ scale: 0 }}
                animate={{ scale: 1 }}
                transition={{ delay: 0.2, type: 'spring', stiffness: 200 }}
                className="mx-auto mb-2 sm:mb-4 flex h-12 w-12 sm:h-16 sm:w-16 items-center justify-center rounded-2xl bg-gradient-to-br from-sky-600 to-teal-500 shadow-lg overflow-hidden dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border"
              >
                <InstitutionLogo boxClassName="h-full w-full" imgClassName="h-full w-full object-cover" alt={displayName} />
              </motion.div>
            )}
            <CardTitle className="text-xl sm:text-2xl font-bold text-gray-900 dark:text-foreground">
              {t('auth.restorePassword')}
            </CardTitle>
            <CardDescription className="text-gray-500 dark:text-muted-foreground mt-1 sm:mt-2 text-xs sm:text-sm">
              {emailSent
                ? t('auth.resetLinkSentDesc')
                : t('auth.resetPasswordDesc')
              }
            </CardDescription>
          </CardHeader>

          <CardContent className="pt-2 sm:pt-4 px-4 sm:px-6 pb-4 sm:pb-6">
            {emailSent ? (
              <motion.div
                initial={{ opacity: 0, scale: 0.9 }}
                animate={{ opacity: 1, scale: 1 }}
                className="text-center space-y-3 sm:space-y-4"
              >
                <div className="flex h-12 w-12 sm:h-16 sm:w-16 items-center justify-center rounded-full bg-sky-100 mx-auto dark:bg-white/15 dark:border dark:border-border dark:bg-white/15 dark:border dark:border-border dark:border dark:border-border">
                  <CheckCircle2 className="h-8 w-8 text-sky-600 dark:text-foreground" />
                </div>
                <p className="text-sm text-gray-600 dark:text-muted-foreground">
                  {t('auth.resetLinkSentToEmail')} <span className="font-semibold">{email}</span>
                </p>
                <p className="text-xs text-gray-400 dark:text-muted-foreground">
                  {t('auth.checkInboxSpam')}
                </p>

                {/* Resend button with cooldown */}
                {cooldownRemaining > 0 ? (
                  <div className="space-y-2">
                    <div className="flex items-center justify-center gap-2 text-xs text-amber-600 bg-amber-50 rounded-lg py-2 px-3 dark:text-foreground dark:bg-amber-500/15 dark:bg-white/10 dark:border dark:border-border">
                      <Clock className="h-3.5 w-3.5" />
                      <span>{t('auth.canResendAfter', { time: formatCooldown(cooldownRemaining) })}</span>
                    </div>
                    <Button
                      type="button"
                      onClick={() => {
                        setEmailSent(false);
                      }}
                      variant="outline"
                      disabled
                      className="w-full h-10 text-sm font-medium border-gray-200 dark:border-slate-500/60 opacity-50"
                    >
                      <Clock className="h-4 w-4 ms-1" />
                      {t('auth.resendWithTime', { time: formatCooldown(cooldownRemaining) })}
                    </Button>
                  </div>
                ) : (
                  <Button
                    type="button"
                    onClick={() => {
                      setEmailSent(false);
                    }}
                    variant="outline"
                    className="w-full h-10 text-sm font-medium border-gray-200 dark:border-slate-500/60 hover:bg-gray-50 dark:hover:bg-muted/50"
                  >
                    {t('auth.resendLink')}
                  </Button>
                )}

                <Button
                  type="button"
                  onClick={onBackToLogin}
                  variant="outline"
                  className="w-full h-11 text-base font-medium border-gray-200 dark:border-slate-500/60 hover:bg-gray-50 dark:hover:bg-muted/50"
                >
                  {t('common.returnToLogin')}
                </Button>
              </motion.div>
            ) : (
              <form onSubmit={handleSubmit} className="space-y-3 sm:space-y-5">
                <motion.div
                  initial={{ opacity: 0, x: 20 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={{ delay: 0.3 }}
                  className="space-y-2"
                >
                  <Label htmlFor="reset-email" className="text-gray-700 dark:text-slate-200 font-medium text-xs sm:text-sm">
                    {t('auth.email')}
                  </Label>
                  <div className="relative">
                    <Input
                      id="reset-email"
                      type="email"
                      placeholder={t('auth.enterRegisteredEmail')}
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      className="ps-10 h-10 sm:h-11 bg-gray-50/50 dark:bg-input/50 border-gray-200 dark:border-slate-500/60 focus:border-sky-500 focus:ring-sky-500/20"
                      disabled={isLoading || cooldownRemaining > 0}
                      dir="ltr"
                      maxLength={254}
                    />
                    <Mail className="absolute start-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400 dark:text-muted-foreground" />
                  </div>
                </motion.div>

                {/* Cooldown notice on the form */}
                {cooldownRemaining > 0 && (
                  <div className="flex items-center justify-center gap-2 text-xs text-amber-600 bg-amber-50 rounded-lg py-2 px-3 dark:text-foreground dark:bg-amber-500/15 dark:bg-white/10 dark:border dark:border-border">
                    <Clock className="h-3.5 w-3.5" />
                    <span>{t('auth.pleaseWaitNewLink', { time: formatCooldown(cooldownRemaining) })}</span>
                  </div>
                )}

                <motion.div
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ delay: 0.4 }}
                >
                  <Button
                    type="submit"
                    disabled={!canResend}
                    className="w-full h-11 text-base font-semibold bg-gradient-to-l from-sky-700 to-teal-600 hover:from-sky-800 hover:to-teal-700 shadow-lg shadow-sky-500/25 transition-all duration-300 disabled:opacity-50 dark:from-sky-600 dark:to-teal-500 dark:hover:from-sky-700 dark:hover:to-teal-600 dark:shadow-md dark:shadow-black/20 dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border"
                  >
                    {isLoading ? (
                      <>
                        <Loader2 className="h-5 w-5 animate-spin" />
                        <span>{t('auth.sending')}</span>
                      </>
                    ) : cooldownRemaining > 0 ? (
                      <>
                        <Clock className="h-4 w-4 ms-1" />
                        {t('auth.waitTime', { time: formatCooldown(cooldownRemaining) })}
                      </>
                    ) : (
                      t('auth.sendResetLink')
                    )}
                  </Button>
                </motion.div>

                <motion.div
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  transition={{ delay: 0.5 }}
                  className="text-center"
                >
                  <button
                    type="button"
                    onClick={onBackToLogin}
                    className="text-sm text-sky-600 hover:text-sky-700 dark:text-foreground dark:hover:text-foreground font-medium transition-colors inline-flex items-center gap-1"
                  >
                    <ArrowRight className="h-4 w-4" />
                    {t('common.returnToLogin')}
                  </button>
                </motion.div>
              </form>
            )}
          </CardContent>
        </Card>
      </motion.div>
    </div>
  );
}

'use client';

import { supabase } from '@/lib/supabase';
import { tr } from '@/lib/tr';
import { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Mail, Lock, Eye, EyeOff, Loader2, KeyRound, User, Fingerprint, CheckCircle2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { useAuthStore } from '@/stores/auth-store';
import { bioSupported, bioHasLogin, bioInApp, bioLogin, bioOffer } from '@/lib/native-bio';
import { useAppStore } from '@/stores/app-store';
import { useInstitutionStore } from '@/stores/institution-store';
import { useTranslations } from '@/i18n/use-translations';
import { toast } from 'sonner';
import { AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter, AlertDialogAction } from '@/components/ui/alert-dialog';
import TelegramLogin from '@/components/auth/telegram-login';
import { useMessagingState } from '@/hooks/use-messaging-channel';
import { InstitutionLogo } from '@/components/shared/institution-logo';

interface LoginFormProps {
  onSwitchToRegister?: () => void;
  onForgotPassword?: () => void;
  emailConfirmedNotice?: boolean;
}

type LoginMode = 'email' | 'code';

export default function LoginForm({ onSwitchToRegister, onForgotPassword, emailConfirmedNotice }: LoginFormProps) {
  const [email, setEmail] = useState('');
  const [studentCode, setStudentCode] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [mode, setMode] = useState<LoginMode>('email');

  const { signInWithEmail } = useAuthStore();
  const { setCurrentPage } = useAppStore();
  const { institution, fetchInstitution, loaded } = useInstitutionStore();
  const { t, isRTL } = useTranslations();

  // Fetch institution data on mount
  useEffect(() => {
    if (!loaded) fetchInstitution();
  }, [loaded, fetchInstitution]);

  const displayName = loaded ? (institution?.name || t('common.appName')) : '';

  const routeAfterLogin = async () => {
    const user = useAuthStore.getState().user;
    if (user) {
      // No success toast. An admin with an authenticator is NOT signed in yet: the fingerprint offer waits too.
      let mfaPending = false;
      if (user.role === 'superadmin' || user.role === 'admin') {
        try {
          const { data } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
          mfaPending = !!data && data.nextLevel === 'aal2' && data.currentLevel !== 'aal2';
        } catch { /* treat as not pending; the server still enforces */ }
      }
      if (!mfaPending) bioOffer();
      if (user.role === 'superadmin' || user.role === 'admin') {
        setCurrentPage('admin-dashboard');
      } else if (user.role === 'teacher') {
        setCurrentPage('teacher-dashboard');
      } else if (user.role === 'registration_agent') {
        setCurrentPage('agent-portal');
      } else {
        setCurrentPage('student-dashboard');
      }
    }
  };

  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim()) {
      toast.error(t('auth.pleaseEnterEmail'));
      return;
    }
    if (!password.trim()) {
      toast.error(t('auth.pleaseEnterPassword'));
      return;
    }
    setIsLoading(true);
    try {
      const { error } = await signInWithEmail(email, password);
      if (error) {
        toast.error(error);
        return;
      }
      routeAfterLogin();
    } catch {
      toast.error(t('common.unexpectedError'));
    } finally {
      setIsLoading(false);
    }
  };

  const handleCodeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!studentCode.trim()) {
      toast.error(t('auth.pleaseEnterCode'));
      return;
    }
    if (!password.trim()) {
      toast.error(t('auth.pleaseEnterPassword'));
      return;
    }
    setIsLoading(true);
    try {
      // The server checks the code and the password together and only then hands back a one-time token.
      const res = await fetch('/api/auth/code-login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: studentCode.trim(), password }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        toast.error(json.error || t('auth.invalidCode'));
        return;
      }
      const { error } = await signInWithEmail(json.email, '', { tokenHash: json.tokenHash, method: 'code' });
      if (error) {
        toast.error(error);
        return;
      }
      routeAfterLogin();
    } catch {
      toast.error(t('common.unexpectedError'));
    } finally {
      setIsLoading(false);
    }
  };

  const handleSwitchToRegister = () => {
    if (onSwitchToRegister) {
      onSwitchToRegister();
    }
  };

  // Fingerprint login (Android app only). The button sits next to the login button and only prompts when tapped.
  // The device login survives logout; it is erased only by turning fingerprint off in Settings, by a server rejection,
  // or when the phone's fingerprints change.
  const [inApp, setInApp] = useState(false);
  const [bioNote, setBioNote] = useState(false);
  useEffect(() => { setInApp(bioInApp()); }, []);
  const runBio = async () => {
    // Not set up on this phone (nothing enrolled, no sensor, or never turned on): explain how to enable it.
    if (!bioSupported() || !bioHasLogin()) { setBioNote(true); return; }
    setIsLoading(true);
    try {
      const r = await bioLogin(signInWithEmail);
      if (r.ok) routeAfterLogin();
      else if (r.error) toast.error(r.error);
    } finally {
      setIsLoading(false);
    }
  };

  const [tgOpen, setTgOpen] = useState(false);
  // The button and the panel follow the platform's channel, so neither promises Telegram when the
  // platform is set to WhatsApp or SMS.
  const { channel: messagingChannel, waLogin } = useMessagingState();

  // The submit handler depends on the active mode.
  const handleSubmit = mode === 'email' ? handleEmailSubmit : handleCodeSubmit;

  return (
    <div dir={isRTL ? 'rtl' : 'ltr'} className="w-full max-w-md mx-auto flex flex-col h-full sm:h-auto">
      <AlertDialog open={bioNote} onOpenChange={setBioNote}>
        <AlertDialogContent dir={isRTL ? 'rtl' : 'ltr'}>
          <AlertDialogHeader>
            <AlertDialogTitle>{tr('الدخول بالبصمة غير مفعّل', 'Fingerprint login is not set up')}</AlertDialogTitle>
            <AlertDialogDescription>
              {tr(
                'لم يتم تفعيل الدخول بالبصمة على هذا الجهاز بعد. سجّل الدخول بالبريد وكلمة المرور، ثم فعّلها من الإعدادات ثم الأمان. بعد ذلك يمكنك الدخول بلمسة واحدة.',
                'Fingerprint login has not been set up on this device yet. Sign in with your email and password, then turn it on under Settings, then Security. After that you can sign in with one touch.',
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogAction>{tr('حسناً', 'OK')}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.5, ease: 'easeOut' as const }}
      >
        <Card className="auth-login-card border-0 shadow-2xl bg-white/95 dark:bg-none dark:bg-card/95 backdrop-blur-sm flex-1 sm:flex-none flex flex-col sm:block">
          <CardHeader className="text-center pb-1 pt-3 sm:pt-6 sm:pb-2 px-4 sm:px-6">
            {(
              <motion.div
                initial={{ scale: 0 }}
                animate={{ scale: 1 }}
                transition={{ delay: 0.2, type: 'spring', stiffness: 200 }}
                data-login-logo
                className="mx-auto mb-2 sm:mb-4 flex h-12 w-12 sm:h-16 sm:w-16 items-center justify-center rounded-2xl bg-gradient-to-br from-sky-600 to-teal-500 shadow-lg overflow-hidden dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border"
              >
                <InstitutionLogo boxClassName="h-full w-full" imgClassName="h-full w-full object-cover" alt={displayName} />
              </motion.div>
            )}
            <CardTitle className="text-xl sm:text-2xl font-bold text-gray-900 dark:text-foreground">
              {displayName ? t('auth.welcomeTo', { name: displayName }) : t('auth.welcome')}
            </CardTitle>
            <CardDescription className="text-gray-500 dark:text-muted-foreground mt-1 sm:mt-2 text-xs sm:text-sm">
              {t('auth.loginToContinue')}
            </CardDescription>
            {emailConfirmedNotice && (
              <div className="mt-3 flex items-center justify-center gap-2 rounded-xl border border-teal-200 bg-teal-50 px-4 py-3 text-start dark:border-border dark:bg-teal-500/15 dark:bg-white/10 dark:border dark:border-border">
                <CheckCircle2 className="h-5 w-5 shrink-0 text-teal-600 dark:text-foreground" />
                <p className="text-sm font-semibold text-teal-800 dark:text-foreground">
                  {isRTL ? 'تم تأكيد بريدك الإلكتروني بنجاح. سجّل دخولك الآن.' : 'Your email is confirmed. Sign in now.'}
                </p>
              </div>
            )}
          </CardHeader>

          <CardContent className="pt-2 sm:pt-4 px-4 sm:px-6 pb-4 sm:pb-6">
            {/* Mode switcher — by email / by student code */}
            {!tgOpen && (
            <div className="relative grid grid-cols-2 gap-1 p-1 mb-4 rounded-lg bg-gray-100 dark:bg-muted/40 text-sm">
              {([
                { key: 'email', label: t('auth.byEmail'), Icon: Mail },
                { key: 'code', label: t('auth.byCode'), Icon: KeyRound },
              ] as const).map(({ key, label, Icon }) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setMode(key)}
                  className={`relative py-1.5 px-2 rounded-md flex items-center justify-center gap-1.5 transition-colors duration-300 ${
                    mode === key ? 'font-semibold text-sky-700 dark:text-foreground' : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {mode === key && (
                    <motion.span
                      layoutId="login-mode-pill"
                      className="absolute inset-0 rounded-md bg-white dark:bg-background shadow-sm"
                      transition={{ type: 'spring', stiffness: 380, damping: 32 }}
                    />
                  )}
                  <span className="relative z-10 flex items-center gap-1.5">
                    <Icon className="h-4 w-4" />
                    {label}
                  </span>
                </button>
              ))}
            </div>
            )}

            {tgOpen && (
              <TelegramLogin
                channel={messagingChannel}
                waLogin={waLogin}
                initialEmail={email}
                onBack={() => setTgOpen(false)}
                onLoggedIn={async (mail, tokenHash, proof) => {
                  // The second-factor gate waits for this so it never flashes a code screen for a Telegram sign-in.
                  let release: () => void = () => {};
                  (window as unknown as { __attendoOtpPass?: Promise<void> }).__attendoOtpPass = new Promise<void>((r) => { release = r; });
                  const { error } = await signInWithEmail(mail, '', { tokenHash });
                  if (error) { release(); toast.error(error); return; }
                  // Signed in with a Telegram code: tell the server so this session is not asked for a second code.
                  if (proof) {
                    try {
                      const tok = (await supabase.auth.getSession()).data.session?.access_token;
                      if (tok) await fetch('/api/auth/2fa/otp-login', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` }, body: JSON.stringify({ proof }) });
                    } catch { /* the second-factor screen still works as a fallback */ }
                  }
                  release();
                  routeAfterLogin();
                }}
              />
            )}
            {!tgOpen && (
            <form onSubmit={handleSubmit} className="space-y-3 sm:space-y-5">
              <AnimatePresence mode="wait" initial={false}>
              {mode === 'email' ? (
                /* Email Field */
                <motion.div
                  key="email-field"
                  initial={{ opacity: 0, x: 16 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -16 }}
                  transition={{ duration: 0.2 }}
                  className="space-y-2"
                >
                  <Label htmlFor="email" className="text-gray-700 dark:text-slate-200 font-medium text-xs sm:text-sm">
                    {t('auth.email')}
                  </Label>
                  <div className="relative">
                    <Input
                      id="email"
                      type="email"
                      placeholder={t('auth.enterEmail')}
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      className="ps-10 h-10 sm:h-11 bg-gray-50/50 dark:bg-input/50 border-gray-200 dark:border-slate-500/60 focus:border-sky-500 focus:ring-sky-500/20"
                      disabled={isLoading}
                      dir="ltr"
                      maxLength={254}
                    />
                    <Mail className="absolute start-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400 dark:text-muted-foreground" />
                  </div>
                </motion.div>
              ) : (
                /* Student Code Field */
                <motion.div
                  key="code-field"
                  initial={{ opacity: 0, x: 16 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -16 }}
                  transition={{ duration: 0.2 }}
                  className="space-y-2"
                >
                  <Label htmlFor="student-code" className="text-gray-700 dark:text-slate-200 font-medium text-xs sm:text-sm">
                    {t('auth.studentCode')}
                  </Label>
                  <div className="relative">
                    <Input
                      id="student-code"
                      type="text"
                      placeholder={t('auth.studentCodeExample')}
                      value={studentCode}
                      onChange={(e) => setStudentCode(e.target.value.toUpperCase())}
                      className="ps-10 h-10 sm:h-11 bg-gray-50/50 dark:bg-input/50 border-gray-200 dark:border-slate-500/60 focus:border-sky-500 focus:ring-sky-500/20 font-mono tracking-widest"
                      disabled={isLoading}
                      dir="ltr"
                      maxLength={40}
                      autoCapitalize="characters"
                      autoCorrect="off"
                      spellCheck={false}
                    />
                    <KeyRound className="absolute start-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400 dark:text-muted-foreground" />
                  </div>

                </motion.div>
              )}
              </AnimatePresence>

              {/* Password Field */}
              <motion.div
                initial={{ opacity: 0, x: 20 }}
                animate={{ opacity: 1, x: 0 }}
                transition={{ delay: 0.4 }}
                className="space-y-2"
              >
                <Label htmlFor="password" className="text-gray-700 dark:text-slate-200 font-medium text-xs sm:text-sm">
                  {t('auth.password')}
                </Label>
                <div className="relative">
                  <Input
                    id="password"
                    type={showPassword ? 'text' : 'password'}
                    placeholder={t('auth.enterPassword')}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="ps-10 pe-10 h-10 sm:h-11 bg-gray-50/50 dark:bg-input/50 border-gray-200 dark:border-slate-500/60 focus:border-sky-500 focus:ring-sky-500/20"
                    disabled={isLoading}
                    dir="ltr"
                  />
                  <Lock className="absolute start-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400 dark:text-muted-foreground" />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    className="absolute end-3 top-1/2 -translate-y-1/2 text-gray-400 dark:text-muted-foreground hover:text-gray-600 dark:hover:text-foreground transition-colors touch-target flex items-center justify-center"
                    tabIndex={-1}
                    aria-label={showPassword ? t('auth.hidePassword') : t('auth.showPassword')}
                  >
                    {showPassword ? (
                      <EyeOff className="h-4 w-4" />
                    ) : (
                      <Eye className="h-4 w-4" />
                    )}
                  </button>
                </div>
              </motion.div>

              {/* Forgot Password Link */}
              <AnimatePresence initial={false}>
              {onForgotPassword && mode === 'email' && (
                <motion.div
                  key="forgot"
                  initial={{ opacity: 0, height: 0 }}
                  animate={{ opacity: 1, height: 'auto' }}
                  exit={{ opacity: 0, height: 0 }}
                  transition={{ duration: 0.25 }}
                  className="flex ms-auto w-fit overflow-hidden"
                >
                  <button
                    type="button"
                    onClick={onForgotPassword}
                    className="text-sm text-sky-600 hover:text-sky-700 dark:text-foreground dark:hover:text-foreground font-medium transition-colors"
                  >
                    {t('auth.forgotPassword')}
                  </button>
                </motion.div>
              )}
              </AnimatePresence>

              {/* Submit Button */}
              <motion.div
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: 0.5 }}
                className="flex items-stretch gap-2"
              >
                <Button
                  type="submit"
                  disabled={isLoading}
                  className="flex-1 h-11 text-base font-semibold bg-gradient-to-l from-sky-700 to-teal-600 hover:from-sky-800 hover:to-teal-700 shadow-lg shadow-sky-500/25 transition-all duration-300 hover:shadow-sky-500/40 dark:from-sky-600 dark:to-teal-500 dark:hover:from-sky-700 dark:hover:to-teal-600 dark:shadow-md dark:shadow-black/20 dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border"
                >
                  {isLoading ? (
                    <>
                      <Loader2 className="h-5 w-5 animate-spin" />
                      <span>{t('auth.loggingIn')}</span>
                    </>
                  ) : (
                    t('auth.login')
                  )}
                </Button>
                {inApp && (
                  <button
                    type="button"
                    onClick={runBio}
                    disabled={isLoading}
                    aria-label={tr('الدخول بالبصمة', 'Fingerprint login')}
                    className="h-11 w-11 shrink-0 flex items-center justify-center rounded-md border border-teal-600 text-teal-700 dark:text-foreground hover:bg-teal-50 dark:hover:bg-teal-900/30 disabled:opacity-50 transition-colors"
                  >
                    <Fingerprint className="h-6 w-6" />
                  </button>
                )}
              </motion.div>
            </form>
            )}

            {!tgOpen && (
              <button
                type="button"
                onClick={() => setTgOpen(true)}
                disabled={isLoading}
                className="mt-3 w-full text-center text-sm font-medium text-sky-700 hover:text-sky-800 dark:text-foreground dark:hover:text-foreground disabled:opacity-50"
              >
                {messagingChannel === 'authevo' && waLogin
                  ? tr('الدخول برمز واتساب', 'Log in with a WhatsApp code')
                  : messagingChannel === 'sms' && waLogin
                    ? tr('الدخول برمز SMS', 'Log in with an SMS code')
                    : tr('الدخول برمز تليجرام (للحسابات المربوطة بالبوت)', 'Log in with a Telegram code (accounts linked to the bot)')}
              </button>
            )}

            {/* Register Link - uses onSwitchToRegister prop */}
            {onSwitchToRegister && (
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ delay: 0.8 }}
                data-login-register
                className="mt-3 sm:mt-6 text-center"
              >
                <p className="text-sm text-gray-500 dark:text-muted-foreground">
                  {t('auth.noAccount')}{' '}
                  <button
                    type="button"
                    onClick={handleSwitchToRegister}
                    className="font-semibold text-sky-600 hover:text-sky-700 dark:text-foreground dark:hover:text-foreground transition-colors hover:underline"
                  >
                    {t('auth.createAccount')}
                  </button>
                </p>
              </motion.div>
            )}

            {/* Legal links */}
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ delay: 0.9 }}
              className="mt-4 sm:mt-5 text-center"
            >
              <p className="text-xs text-gray-400 dark:text-muted-foreground">
                <a href="/terms" target="_blank" rel="noreferrer" className="hover:text-sky-600 hover:underline transition-colors dark:hover:text-foreground">
                  {t('legal.terms')}
                </a>
                {' · '}
                <a href="/refund" target="_blank" rel="noreferrer" className="hover:text-sky-600 hover:underline transition-colors dark:hover:text-foreground">
                  {t('legal.refund')}
                </a>
                {' · '}
                <a href="/privacy" target="_blank" rel="noreferrer" className="hover:text-sky-600 hover:underline transition-colors dark:hover:text-foreground">
                  {t('legal.privacy')}
                </a>
              </p>
            </motion.div>
          </CardContent>
        </Card>
      </motion.div>
    </div>
  );
}

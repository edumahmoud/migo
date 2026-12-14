'use client';

import { useState, useMemo, useEffect } from 'react';
import { motion } from 'framer-motion';
import {
  Mail,
  Lock,
  Eye,
  EyeOff,
  Loader2,
  GraduationCap,
  User,
  Phone,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { InstitutionLogo } from '@/components/shared/institution-logo';
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardDescription,
} from '@/components/ui/card';
import { useAuthStore } from '@/stores/auth-store';
import { useAppStore } from '@/stores/app-store';
import { phoneVerificationHintKey } from '@/lib/messaging/phone-verification-copy';
import { useInstitutionStore } from '@/stores/institution-store';
import { useTranslations } from '@/i18n/use-translations';
import { normalizePhoneToE164, isParseablePhoneInput } from '@/lib/phone-utils';
import { toast } from 'sonner';

interface RegisterFormProps {
  onSwitchToLogin?: () => void;
}

/** Password strength calculator */
function getPasswordStrength(password: string, t: (key: string) => string): {
  score: number;
  label: string;
  color: string;
} {
  let score = 0;
  if (password.length >= 6) score++;
  if (password.length >= 8) score++;
  if (/[A-Z]/.test(password)) score++;
  if (/[0-9]/.test(password)) score++;
  if (/[^A-Za-z0-9]/.test(password)) score++;

  if (score <= 1) return { score, label: t('auth.passwordStrength.weak'), color: 'bg-red-500 dark:bg-rose-500/20 dark:backdrop-blur-md dark:border dark:border-rose-500/30' };
  if (score <= 2) return { score, label: t('auth.passwordStrength.fair'), color: 'bg-yellow-500 dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border' };
  if (score <= 3) return { score, label: t('auth.passwordStrength.good'), color: 'bg-blue-500 dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border' };
  return { score, label: t('auth.passwordStrength.strong'), color: 'bg-teal-500 dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border' };
}

export default function RegisterForm({ onSwitchToLogin }: RegisterFormProps) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  // v223: after signup, if the confirmation email could not be sent
  // (built-in SMTP hourly cap), show an honest state + a resend button
  // instead of claiming the email was sent.
  const [pendingConfirmEmail, setPendingConfirmEmail] = useState<string | null>(null);
  const [resendState, setResendState] = useState<'idle' | 'sending' | 'sent' | 'already' | 'failed' | 'confirmed'>('idle');
  // v224: countdown matching Supabase's 60s minimum interval between emails
  // to the same user, so the button only activates when a resend can work.
  const [resendCountdown, setResendCountdown] = useState(0);
  useEffect(() => {
    if (resendCountdown <= 0) return;
    const timer = setTimeout(() => setResendCountdown((c) => c - 1), 1000);
    return () => clearTimeout(timer);
  }, [resendCountdown]);
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [isLoading, setIsLoading] = useState(false);

  const { signUpWithEmail } = useAuthStore();
  const { setCurrentPage } = useAppStore();
  const { institution, fetchInstitution, loaded } = useInstitutionStore();
  const { t, isRTL } = useTranslations();

  // Fetch institution data on mount
  useEffect(() => {
    if (!loaded) fetchInstitution();
  }, [loaded, fetchInstitution]);

  const displayName = institution?.name || t('common.appName');

  const passwordStrength = useMemo(() => getPasswordStrength(password, t), [password, t]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!name.trim()) {
      toast.error(t('auth.pleaseEnterName'));
      return;
    }
    if (!email.trim()) {
      toast.error(t('auth.pleaseEnterEmail'));
      return;
    }
    if (!phone.trim()) {
      toast.error(t('auth.pleaseEnterPhone'));
      return;
    }
    // Basic phone validation: digits, +, spaces, min 8 chars
    if (!isParseablePhoneInput(phone.trim())) {
      toast.error(t('auth.invalidPhone'));
      return;
    }
    // Normalize to E.164 before sending — Telegram Gateway requires
    // international format like +201555614624.
    const normalizedPhone = normalizePhoneToE164(phone.trim());
    if (!normalizedPhone) {
      toast.error(t('auth.phoneConversionFailed'));
      return;
    }
    if (!password.trim()) {
      toast.error(t('auth.pleaseEnterPassword'));
      return;
    }
    if (password.length < 6) {
      toast.error(t('auth.passwordMinLength'));
      return;
    }
    if (password !== confirmPassword) {
      toast.error(t('auth.passwordsDontMatch'));
      return;
    }

    setIsLoading(true);
    try {
      const { error, needsConfirmation, emailSent, emailStatus, emailRetryAfterSeconds } = await signUpWithEmail(email, password, name, normalizedPhone);
      if (error) {
        toast.error(error);
        return;
      }

      if (needsConfirmation) {
        // Three honest states: we sent it, Supabase already sent it moments ago and is
        // refusing a duplicate, or nothing went out at all. The middle one is not a failure
        // and must never be shown as one: the email is already in the inbox.
        if (emailStatus === 'already_sent') {
          setPendingConfirmEmail(email);
          setResendState('already');
          setResendCountdown(emailRetryAfterSeconds && emailRetryAfterSeconds > 0 ? emailRetryAfterSeconds : 60);
          toast.success('بريد التأكيد أُرسل بالفعل. تحقّق من صندوق الوارد والبريد المزعج.', { duration: 8000 });
        } else if (emailSent === false) {
          // Honest state: the email was NOT sent (SMTP cap). Show the resend panel.
          setPendingConfirmEmail(email);
          setResendState('failed');
          setResendCountdown(60);
          toast.error('لم نتمكن من إرسال بريد التأكيد الآن. استخدم زر إعادة الإرسال بعد قليل.', { duration: 8000 });
        } else {
          toast.success(t('auth.confirmationSent'), {
            duration: 8000,
          });
          // Even on success, offer the resend panel in case the email never arrives.
          setPendingConfirmEmail(email);
          setResendState('sent');
          setResendCountdown(60);
        }
      } else {
        toast.success(t('auth.accountCreated'));
        // Check the user's role after signup (might be superadmin if first user)
        const user = useAuthStore.getState().user;
        if (user) {
          if (user.role === 'superadmin' || user.role === 'admin') {
            setCurrentPage('admin-dashboard');
          } else if (user.role === 'teacher') {
            setCurrentPage('teacher-dashboard');
          } else if (user.role === 'registration_agent') {
            setCurrentPage('agent-portal');
          } else {
            // v73: Students go to student-dashboard; the dashboard switch
            // in page.tsx will route them to OtpVerificationPage (if
            // pending_verification) or StudentActivationPage (if pending)
            // or StudentDashboard (if active).
            setCurrentPage('student-dashboard');
          }
        }
      }
    } catch {
      toast.error(t('common.unexpectedError'));
    } finally {
      setIsLoading(false);
    }
  };

  const handleResendConfirmation = async () => {
    if (!pendingConfirmEmail || resendState === 'sending') return;
    setResendState('sending');
    try {
      const res = await fetch('/api/auth/resend-confirmation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: pendingConfirmEmail }),
      });
      const body = (await res.json().catch(() => null)) as { success?: boolean; emailSent?: boolean; alreadyConfirmed?: boolean; error?: string } | null;
      if (!res.ok) {
        toast.error(body?.error || 'تعذر إعادة الإرسال الآن. حاول لاحقاً.');
        setResendState('failed');
        return;
      }
      if ((body as { emailStatus?: string } | null)?.emailStatus === 'already_sent') {
        setResendState('already');
        setResendCountdown((body as { retryAfterSeconds?: number | null } | null)?.retryAfterSeconds ?? 60);
        toast.success('بريد التأكيد أُرسل بالفعل. تحقّق من صندوق الوارد والبريد المزعج.', { duration: 8000 });
        return;
      }
      if (body?.alreadyConfirmed) {
        setResendState('confirmed');
        return;
      }
      if (body?.emailSent) {
        setResendState('sent');
        setResendCountdown(60);
        toast.success(t('auth.confirmationSent'), { duration: 8000 });
      } else {
        setResendState('failed');
        setResendCountdown(60);
        toast.error('تعذر إرسال البريد الآن (تم تجاوز الحد المؤقت). حاول مرة أخرى بعد ساعة.');
      }
    } catch {
      setResendState('failed');
      toast.error(t('common.unexpectedError'));
    }
  };

  const handleSwitchToLogin = () => {
    if (onSwitchToLogin) {
      onSwitchToLogin();
    }
  };

  return (
    <div dir={isRTL ? 'rtl' : 'ltr'} className="w-full max-w-md mx-auto flex flex-col h-full sm:h-auto">
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.5, ease: 'easeOut' as const }}
      >
        <Card className="border-0 shadow-2xl bg-white/95 dark:bg-none dark:bg-card/95 backdrop-blur-sm flex-1 sm:flex-none flex flex-col sm:block overflow-y-auto">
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
              {t('auth.registerTitle')}
            </CardTitle>
            <CardDescription className="text-gray-500 dark:text-muted-foreground mt-1 sm:mt-2 text-xs sm:text-sm max-sm:hidden">
              {t('auth.joinPlatform', { name: displayName })}
            </CardDescription>
          </CardHeader>

          <CardContent className="pt-1 sm:pt-4 px-4 sm:px-6 pb-2 sm:pb-6">
            <form onSubmit={handleSubmit} className="space-y-2.5 sm:space-y-4">
              {/* Name Field */}
              <motion.div
                initial={{ opacity: 0, x: 20 }}
                animate={{ opacity: 1, x: 0 }}
                transition={{ delay: 0.25 }}
                className="space-y-1.5 sm:space-y-2"
              >
                <Label htmlFor="reg-name" className="text-gray-700 dark:text-slate-200 font-medium text-xs sm:text-sm">
                  {t('auth.fullName')}
                </Label>
                <div className="relative">
                  <Input
                    id="reg-name"
                    type="text"
                    placeholder={t('auth.enterFullName')}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    className="ps-10 h-10 sm:h-11 bg-gray-50/50 dark:bg-input/50 border-gray-200 dark:border-slate-500/60 focus:border-sky-500 focus:ring-sky-500/20"
                    disabled={isLoading}
                    maxLength={100}
                  />
                  <User className="absolute start-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400 dark:text-muted-foreground" />
                </div>
              </motion.div>

              {/* Phone Field — mandatory for OTP verification */}
              <motion.div
                initial={{ opacity: 0, x: 20 }}
                animate={{ opacity: 1, x: 0 }}
                transition={{ delay: 0.25 }}
                className="space-y-1.5 sm:space-y-2"
              >
                <Label htmlFor="reg-phone" className="text-gray-700 dark:text-slate-200 font-medium text-xs sm:text-sm">
                  {t('auth.phoneNumber')} <span className="text-rose-500">*</span>
                </Label>
                <div className="relative">
                  <Input
                    id="reg-phone"
                    type="tel"
                    placeholder={t('auth.phonePlaceholder')}
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    className="ps-10 h-10 sm:h-11 bg-gray-50/50 dark:bg-input/50 border-gray-200 dark:border-slate-500/60 focus:border-sky-500 focus:ring-sky-500/20"
                    disabled={isLoading}
                    dir="ltr"
                    maxLength={20}
                  />
                  <Phone className="absolute start-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400 dark:text-muted-foreground" />
                </div>
                <p className="text-[10px] text-gray-400 max-sm:hidden dark:text-muted-foreground">
                  {t('auth.phoneAutoConvertHint')}{' '}{t(phoneVerificationHintKey(institution?.messaging_channel, institution?.sms_provider))}
                </p>
              </motion.div>

              {/* Email Field */}
              <motion.div
                initial={{ opacity: 0, x: 20 }}
                animate={{ opacity: 1, x: 0 }}
                transition={{ delay: 0.3 }}
                className="space-y-1.5 sm:space-y-2"
              >
                <Label htmlFor="reg-email" className="text-gray-700 dark:text-slate-200 font-medium text-xs sm:text-sm">
                  {t('auth.email')}
                </Label>
                <div className="relative">
                  <Input
                    id="reg-email"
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

              {/* Password Field with Strength Indicator */}
              <motion.div
                initial={{ opacity: 0, x: 20 }}
                animate={{ opacity: 1, x: 0 }}
                transition={{ delay: 0.35 }}
                className="space-y-1.5 sm:space-y-2"
              >
                <Label htmlFor="reg-password" className="text-gray-700 dark:text-slate-200 font-medium text-xs sm:text-sm">
                  {t('auth.password')}
                </Label>
                <div className="relative">
                  <Input
                    id="reg-password"
                    type={showPassword ? 'text' : 'password'}
                    placeholder={t('auth.createStrongPassword')}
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
                {/* Password Strength Indicator */}
                {password.length > 0 && (
                  <div className="space-y-1">
                    <div className="flex gap-1">
                      {[1, 2, 3, 4, 5].map((level) => (
                        <div
                          key={level}
                          className={`h-1.5 flex-1 rounded-full transition-all duration-300 ${
                            level <= passwordStrength.score
                              ? passwordStrength.color
                              : 'bg-gray-200 dark:bg-gray-800'
                          }`}
                        />
                      ))}
                    </div>
                    <p className={`text-xs font-medium ${
                      passwordStrength.score <= 1 ? 'text-red-500 dark:text-rose-300' :
                      passwordStrength.score <= 2 ? 'text-yellow-600 dark:text-foreground' :
                      passwordStrength.score <= 3 ? 'text-blue-600 dark:text-foreground' :
                      'text-teal-600 dark:text-foreground'
                    }`}>
                      {t('auth.passwordStrengthLabel')}: {passwordStrength.label}
                    </p>
                  </div>
                )}
              </motion.div>

              {/* Confirm Password Field */}
              <motion.div
                initial={{ opacity: 0, x: 20 }}
                animate={{ opacity: 1, x: 0 }}
                transition={{ delay: 0.4 }}
                className="space-y-1.5 sm:space-y-2"
              >
                <Label
                  htmlFor="reg-confirm-password"
                  className="text-gray-700 dark:text-foreground font-medium text-xs sm:text-sm"
                >
                  {t('auth.confirmPassword')}
                </Label>
                <div className="relative">
                  <Input
                    id="reg-confirm-password"
                    type={showConfirmPassword ? 'text' : 'password'}
                    placeholder={t('auth.reenterPassword')}
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    className="ps-10 pe-10 h-10 sm:h-11 bg-gray-50/50 dark:bg-input/50 border-gray-200 dark:border-slate-500/60 focus:border-sky-500 focus:ring-sky-500/20"
                    disabled={isLoading}
                    dir="ltr"
                  />
                  <Lock className="absolute start-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400 dark:text-muted-foreground" />
                  <button
                    type="button"
                    onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                    className="absolute end-3 top-1/2 -translate-y-1/2 text-gray-400 dark:text-muted-foreground hover:text-gray-600 dark:hover:text-foreground transition-colors touch-target flex items-center justify-center"
                    tabIndex={-1}
                    aria-label={showConfirmPassword ? t('auth.hidePassword') : t('auth.showPassword')}
                  >
                    {showConfirmPassword ? (
                      <EyeOff className="h-4 w-4" />
                    ) : (
                      <Eye className="h-4 w-4" />
                    )}
                  </button>
                </div>
              </motion.div>

              {/* Info note about account type */}
              <motion.div
                initial={{ opacity: 0, x: 20 }}
                animate={{ opacity: 1, x: 0 }}
                transition={{ delay: 0.45 }}
                className="max-sm:hidden"
              >
                <div className="rounded-lg bg-sky-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm border border-sky-200 dark:border-border p-2 sm:p-3 text-xs text-sky-700 dark:text-foreground flex items-start gap-2">
                  <GraduationCap className="h-4 w-4 shrink-0 mt-0.5" />
                  <span>
                    {t('auth.studentNote')}
                  </span>
                </div>
              </motion.div>

              {/* Submit Button */}
              <motion.div
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: 0.5 }}
              >
                <Button
                  type="submit"
                  disabled={isLoading}
                  className="w-full h-11 text-base font-semibold bg-gradient-to-l from-sky-700 to-teal-600 hover:from-sky-800 hover:to-teal-700 shadow-lg shadow-sky-500/25 transition-all duration-300 hover:shadow-sky-500/40 dark:from-sky-600 dark:to-teal-500 dark:hover:from-sky-700 dark:hover:to-teal-600 dark:shadow-md dark:shadow-black/20 dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border"
                >
                  {isLoading ? (
                    <>
                      <Loader2 className="h-5 w-5 animate-spin" />
                      <span>{t('auth.registering')}</span>
                    </>
                  ) : (
                    t('auth.register')
                  )}
                </Button>
              </motion.div>
            </form>

            {/* v223: confirmation-email status + resend (honest about SMTP cap) */}
            {pendingConfirmEmail && (
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                className="mt-3 sm:mt-4 rounded-lg border border-sky-200 bg-sky-50 p-3 text-center dark:border-border dark:bg-sky-500/15 dark:bg-white/10 dark:border dark:border-border"
              >
                {resendState === 'confirmed' ? (
                  <p className="text-sm text-teal-700 dark:text-foreground">
                    بريدك الإلكتروني مؤكد بالفعل. يمكنك تسجيل الدخول الآن.
                  </p>
                ) : (
                  <>
                    {resendState === 'sent' ? (
                      <p className="text-sm text-teal-700 dark:text-foreground">
                        تم إرسال بريد التأكيد إلى بريدك الإلكتروني. لم يصلك؟
                      </p>
                    ) : resendState === 'already' ? (
                      <p className="text-sm text-teal-700 dark:text-foreground">
                        بريد التأكيد أُرسل بالفعل إلى بريدك الإلكتروني — تحقّق من صندوق الوارد والبريد المزعج. لم يصلك؟
                      </p>
                    ) : (
                      <p className="text-sm text-amber-700 dark:text-foreground">
                        لم يتم إرسال بريد التأكيد بعد (تم تجاوز الحد المؤقت للإرسال).
                      </p>
                    )}
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={handleResendConfirmation}
                      disabled={resendState === 'sending' || resendCountdown > 0}
                      className="mt-2 border-sky-300 text-sky-700 dark:text-foreground hover:bg-sky-100 dark:hover:bg-sky-900/30 dark:border-border"
                    >
                      {resendState === 'sending' ? (
                        <>
                          <Loader2 className="ml-2 h-4 w-4 animate-spin" />
                          جارٍ الإرسال...
                        </>
                      ) : resendCountdown > 0 ? (
                        `إعادة إرسال بريد التأكيد (${resendCountdown})`
                      ) : (
                        'إعادة إرسال بريد التأكيد'
                      )}
                    </Button>
                  </>
                )}
              </motion.div>
            )}

            {/* Login Link - uses onSwitchToLogin prop */}
            {onSwitchToLogin && (
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ delay: 0.7 }}
                className="mt-3 sm:mt-6 text-center"
              >
                <p className="text-sm text-gray-500 dark:text-muted-foreground">
                  {t('auth.hasAccount')}{' '}
                  <button
                    type="button"
                    onClick={handleSwitchToLogin}
                    className="font-semibold text-sky-600 hover:text-sky-700 dark:text-foreground dark:hover:text-foreground transition-colors hover:underline"
                  >
                    {t('auth.loginYourAccount')}
                  </button>
                </p>
              </motion.div>
            )}
          </CardContent>
        </Card>
      </motion.div>
    </div>
  );
}

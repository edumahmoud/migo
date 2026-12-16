'use client';

import { useState, useRef, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Settings,
  LogOut,
  ChevronDown,
  UserCircle,
  Globe,
  Coins,
} from 'lucide-react';
import { useAppStore } from '@/stores/app-store';
import { useAuthStore } from '@/stores/auth-store';
import { useInstitutionStore } from '@/stores/institution-store';
import { useStatusStore, getStatusDotColor, initInternetListeners, useInternetStore } from '@/stores/status-store';
import { useTranslations } from '@/i18n/use-translations';
import { useLocaleStore } from '@/i18n/locale-store';
import NotificationBell from '@/components/shared/notification-bell';
import UserAvatar from '@/components/shared/user-avatar';
import ThemeToggle from '@/components/shared/theme-toggle';
import { InstitutionLogo } from '@/components/shared/institution-logo';
import { supabase } from '@/lib/supabase';
import { useCoinsEnabled } from '@/lib/use-coins-enabled';
import { notifyCoinsChanged, useCoinBalance, useCoinBalanceRefresh } from '@/lib/use-coin-balance';
import { getCachedAuthHeaders } from '@/lib/client-auth';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import CoinPlansSheet from '@/components/shared/coin-plans-sheet';


// -------------------------------------------------------
// Props
// -------------------------------------------------------
interface AppHeaderProps {
  userName: string;
  userId: string;
  userRole: 'student' | 'teacher' | 'admin' | 'superadmin' | 'registration_agent';
  userGender?: string | null;
  titleId?: string | null;
  avatarUrl?: string;
  onSignOut: () => void;
  onOpenSettings: () => void;
  onToggleSidebar: () => void;
  sidebarCollapsed: boolean;
}

// Academic titles (same as settings-section)
// Labels are i18n keys resolved via t()
const ACADEMIC_TITLES = [
  { value: 'teacher', labelKey: 'titles.teacher', femaleLabelKey: 'titles.teacherFemale' },
  { value: 'instructor', labelKey: 'titles.instructor', femaleLabelKey: 'titles.instructorFemale' },
  { value: 'dr', labelKey: 'titles.dr', femaleLabelKey: 'titles.drFemale' },
  { value: 'prof', labelKey: 'titles.prof', femaleLabelKey: 'titles.profFemale' },
  { value: 'assoc_prof', labelKey: 'titles.assocProf', femaleLabelKey: 'titles.assocProfFemale' },
  { value: 'assist_prof', labelKey: 'titles.assistProf', femaleLabelKey: 'titles.assistProfFemale' },
  { value: 'lecturer', labelKey: 'titles.lecturer', femaleLabelKey: 'titles.lecturerFemale' },
  { value: 'teaching_assist', labelKey: 'titles.teachingAssist', femaleLabelKey: 'titles.teachingAssistFemale' },
] as const;

// -------------------------------------------------------
// Main Component
// -------------------------------------------------------
export default function AppHeader({
  userName,
  userId,
  userRole,
  userGender,
  titleId,
  avatarUrl,
  onSignOut,
  onOpenSettings,
  onToggleSidebar,
  sidebarCollapsed,
}: AppHeaderProps) {
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const { openProfile, setReportsUnreadCount } = useAppStore();
  const isAdminRole = userRole === 'admin' || userRole === 'superadmin';
  const { myStatus, init: initStatusStore } = useStatusStore();
  const isInternetOnline = useInternetStore((s) => s.isOnline);
  const { t, direction } = useTranslations();
  const { locale, setLocale } = useLocaleStore();
  const { updateProfile } = useAuthStore();
  // Both coin reads wait for the session: before it is restored they answer 401 and the chip
  // would never appear on a fresh page load.
  const coinsEnabled = useCoinsEnabled(Boolean(userId));
  const router = useRouter();
  const [coinSheetOpen, setCoinSheetOpen] = useState(false);
  // A slow read only while the plans sheet is open, so a credit that lands elsewhere shows up
  // without a reload; the hook skips it entirely while the tab is hidden.
  const coinBalance = useCoinBalance(coinsEnabled, Boolean(userId), coinSheetOpen ? 20000 : 0);
  // A credited top-up re-reads the balance, so the chip shows the new figure without a reload.
  const refreshCoinBalance = useCoinBalanceRefresh();

  // Returning from a coins top-up: settle what the gateway says, refresh the chip, and strip the
  // gateway's parameters so they do not stay in the address bar after the payment is resolved.
  useEffect(() => {
    if (!coinsEnabled || typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    if (!params.has('coins_topup')) return;
    const succeeded = (params.get('paymentStatus') ?? '').toUpperCase() === 'SUCCESS';
    for (const key of ['coins_topup', 'paymentStatus', 'cardDataToken', 'merchantOrderId', 'transactionId']) {
      params.delete(key);
    }
    const qs = params.toString();
    router.replace(`${window.location.pathname}${qs ? `?${qs}` : ''}`, { scroll: false });
    void (async () => {
      try {
        await fetch('/api/coins/settle-pending', { method: 'POST', headers: await getCachedAuthHeaders() });
      } catch {
        // The webhook still settles it; the refresh below shows whatever is true now.
      }
      notifyCoinsChanged();
      if (succeeded) toast.success(t('coins.credited'));
    })();
  }, [coinsEnabled, t, router]);

  // Initialize status store with userId (critical for Supabase Presence)
  useEffect(() => {
    if (userId) {
      initStatusStore(userId);
    }
    // Initialize internet status listeners for disconnect/reconnect toast
    initInternetListeners();
  }, [initStatusStore, userId]);

  // Pre-fetch reports count for sidebar badge + Realtime subscription for live updates
  // Skip for admin/superadmin — no badge needed on admin interface
  useEffect(() => {
    if (!userId || isAdminRole) return;
    let cancelled = false;

    const fetchCount = async () => {
      try {
        const { data: { session } } = await supabase.auth.getSession();
        if (!session || cancelled) return;
        const res = await fetch('/api/reports/count', {
          headers: { Authorization: `Bearer ${session.access_token}` },
        });
        const result = await res.json();
        if (result.success && result.data && !cancelled) {
          setReportsUnreadCount(result.data.count);
        }
      } catch { /* non-critical */ }
    };

    // Initial fetch
    fetchCount();

    // Subscribe to reports table changes for live badge updates
    const channel = supabase
      .channel('reports-count-badge')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'reports' }, () => {
        if (!cancelled) fetchCount();
      })
      .subscribe();

    return () => {
      cancelled = true;
      supabase.removeChannel(channel);
    };
  }, [userId, isAdminRole, setReportsUnreadCount]);

  // Gender-aware role label
  const isFemale = userGender === 'female';
  const roleLabel = userRole === 'student'
    ? (isFemale ? t('roles.studentWithGender.female') : t('roles.studentWithGender.male'))
    : userRole === 'superadmin'
      ? (isFemale ? t('roles.superadminFemale') : t('roles.superadmin'))
      : userRole === 'admin'
        ? t('roles.supervisor')
        : userRole === 'registration_agent'
          ? (isFemale ? t('roles.registration_agentWithGender.female') : t('roles.registration_agentWithGender.male'))
          : (() => {
            // For teachers, show academic title if available, otherwise default
            const effectiveTitleId = titleId || 'teacher';
            const title = ACADEMIC_TITLES.find(at => at.value === effectiveTitleId);
            if (title) {
              return isFemale ? t(title.femaleLabelKey) : t(title.labelKey);
            }
            return isFemale ? t('titles.teacherFemale') : t('titles.teacher');
          })();

  // Close dropdown on outside click
  useEffect(() => {
    const handleClick = (e: MouseEvent | TouchEvent) => {
      if (
        dropdownOpen &&
        dropdownRef.current &&
        !dropdownRef.current.contains(e.target as Node) &&
        buttonRef.current &&
        !buttonRef.current.contains(e.target as Node)
      ) {
        setDropdownOpen(false);
      }
    };
    // Listen to both mousedown (desktop) and touchstart (mobile) for immediate close
    document.addEventListener('mousedown', handleClick);
    document.addEventListener('touchstart', handleClick as EventListener, { passive: true });
    return () => {
      document.removeEventListener('mousedown', handleClick);
      document.removeEventListener('touchstart', handleClick as EventListener);
    };
  }, [dropdownOpen]);

  return (
    <header className={`fixed top-0 start-0 end-0 z-40 h-14 md:h-16 border-b bg-background shadow-sm dark:bg-none dark:bg-card dark:backdrop-blur-none dark:border-border transition-[inset-inline-start] duration-300 ease-in-out ${
      sidebarCollapsed ? 'md:start-[68px]' : 'md:start-64'
    }`} dir={direction}>
      <div className="flex h-full items-center justify-between px-2 md:px-5">
        {/* ── Start side: Logo + App name ── */}
        <div className="flex items-center gap-1.5 md:gap-3 min-w-0 flex-1">
          {/* Sidebar toggle */}
          <button
            onClick={onToggleSidebar}
            className="touch-target shrink-0 flex items-center justify-center rounded-lg text-muted-foreground hover:bg-muted/60 active:bg-muted/80 hover:text-foreground transition-colors touch-manipulation"
            aria-label={sidebarCollapsed ? t('nav.openMenu') : t('nav.closeMenu')}
          >
            <svg
              className="h-5 w-5"
              fill="none"
              viewBox="0 0 24 24"
              strokeWidth={2}
              stroke="currentColor"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d={sidebarCollapsed ? 'M3.75 6.75h16.5M3.75 12h16.5m-16.5 5.25h16.5' : 'M3.75 6.75h16.5M3.75 12h6.75m-6.75 5.25h16.5'}
              />
            </svg>
          </button>

          {/* Logo — always visible (sidebar no longer shows it on desktop) */}
          <HeaderLogo />

          {/* App name — always visible */}
          <HeaderTitle />

          {/* Section label - hidden on very small screens */}
          <ActiveSectionLabel role={userRole} />
        </div>

        {/* ── End side: Notifications + User ── */}
        <div className="flex items-center gap-0.5 sm:gap-2 shrink-0">
          {/* Coin balance: its own slot beside the bell, so the name keeps all of its space and
              a long name can never be squeezed by it. Hidden entirely when coins are off. */}
          {coinsEnabled ? (
            <button
              type="button"
              onClick={() => setCoinSheetOpen(true)}
              title={t('coins.balance')}
              aria-label={t('coins.balance')}
              className="inline-flex shrink-0 items-center gap-1 rounded-full border border-sky-200 bg-sky-50 px-2 py-1 text-xs font-semibold tabular-nums text-sky-700 transition hover:bg-sky-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
            >
              <Coins className="h-3.5 w-3.5" />
              {coinBalance === null
                ? '—'
                : coinBalance.toLocaleString(locale === 'ar' ? 'ar-EG' : 'en-US')}
            </button>
          ) : null}

          {/* Notification Bell */}
          <NotificationBell />

          {/* User area with dropdown */}
          <div className="relative">
            <button
              ref={buttonRef}
              onClick={() => setDropdownOpen(!dropdownOpen)}
              className="flex items-center gap-1.5 sm:gap-2.5 rounded-lg px-1.5 sm:px-3 py-1.5 sm:py-2 hover:bg-muted/50 active:bg-muted/80 transition-colors min-w-0 touch-manipulation"
            >
              {/* Avatar + Name — whole area opens dropdown */}
              <div className="hidden md:flex items-center gap-2 md:gap-2.5 min-w-0">
                <div className="flex flex-col min-w-0 items-start">
                  <span className="text-sm font-semibold text-foreground truncate max-w-[140px]">
                    {userName}
                  </span>
                  <span className="text-xs text-primary font-medium">
                    {roleLabel}
                  </span>
                </div>
                <div className="relative">
                  <UserAvatar name={userName} avatarUrl={avatarUrl} size="sm" />
                  {/* Status dot on desktop avatar */}
                  <span className={`absolute -bottom-0.5 -end-0.5 h-3 w-3 rounded-full border-2 border-background ${getStatusDotColor(myStatus)}`} />
                </div>
              </div>
              {/* Mobile: Just avatar with status dot */}
              <div className="md:hidden relative">
                <UserAvatar name={userName} avatarUrl={avatarUrl} size="sm" />
                <span className={`absolute -bottom-0.5 -end-0.5 h-3 w-3 rounded-full border-2 border-background ${getStatusDotColor(myStatus)}`} />
              </div>
              <ChevronDown className={`h-3.5 w-3.5 text-muted-foreground shrink-0 transition-transform duration-200 hidden md:block ${dropdownOpen ? 'rotate-180' : ''}`} />
            </button>

            {/* Dropdown menu */}
            <AnimatePresence>
              {dropdownOpen && (
                <motion.div
                  ref={dropdownRef}
                  initial={{ opacity: 0, y: -8, scale: 0.95, pointerEvents: 'none' as const }}
                  animate={{ opacity: 1, y: 0, scale: 1, pointerEvents: 'auto' as const }}
                  exit={{ opacity: 0, pointerEvents: 'none' as const }}
                  transition={{ duration: 0.1 }}
                  className="absolute top-full mt-2 w-56 rounded-xl border bg-background shadow-lg overflow-hidden z-50 end-0"
                  dir={direction}
                >
                  {/* User info in dropdown */}
                  <div className="border-b px-4 py-3 bg-muted/20">
                    <p className="text-sm font-semibold text-foreground truncate">{userName}</p>
                    <p className="text-xs text-primary font-medium mt-0.5">{roleLabel}</p>
                  </div>

                  <div className="py-1">
                    <button
                      onClick={() => {
                        setDropdownOpen(false);
                        openProfile(userId);
                      }}
                      className="flex w-full items-center gap-3 px-4 py-2.5 text-sm text-foreground hover:bg-muted/50 active:bg-muted/80 transition-colors"
                    >
                      <UserCircle className="h-4 w-4 text-muted-foreground" />
                      {t('nav.profile')}
                    </button>
                    {/* v130: Show Settings button for ALL roles including registration_agent.
                        Previously hidden for agents — now visible so they can change password. */}
                    <button
                      onClick={() => {
                        setDropdownOpen(false);
                        onOpenSettings();
                      }}
                      className="flex w-full items-center gap-3 px-4 py-2.5 text-sm text-foreground hover:bg-muted/50 active:bg-muted/80 transition-colors"
                    >
                      <Settings className="h-4 w-4 text-muted-foreground" />
                      {t('nav.settings')}
                    </button>
                    <ThemeToggle />

                    {/* Language Switcher */}
                    <div className="flex items-center justify-between px-4 py-2.5">
                      <div className="flex items-center gap-2">
                        <Globe className="h-4 w-4 text-muted-foreground" />
                        <span className="text-sm text-foreground">{t('settings.language')}</span>
                      </div>
                      <div className="flex gap-1">
                        <button
                          onClick={() => { setLocale('ar'); updateProfile({ locale: 'ar' }); }}
                          className={`px-2 py-0.5 rounded text-[11px] font-medium transition-all ${
                            locale === 'ar'
                              ? 'bg-sky-600 text-white shadow-sm dark:bg-sky-600 dark:text-white'
                              : 'bg-muted text-muted-foreground hover:bg-muted/80'
                          }`}
                        >
                          {t('common.arabic')}
                        </button>
                        <button
                          onClick={() => { setLocale('en'); updateProfile({ locale: 'en' }); }}
                          className={`px-2 py-0.5 rounded text-[11px] font-medium transition-all ${
                            locale === 'en'
                              ? 'bg-sky-600 text-white shadow-sm dark:bg-sky-600 dark:text-white'
                              : 'bg-muted text-muted-foreground hover:bg-muted/80'
                          }`}
                        >
                          {t('common.english')}
                        </button>
                      </div>
                    </div>

                    <button
                      onClick={() => {
                        setDropdownOpen(false);
                        onSignOut();
                      }}
                      className="flex w-full items-center gap-3 px-4 py-2.5 text-sm text-rose-600 hover:bg-rose-50 active:bg-rose-100 dark:bg-white/15 dark:border dark:border-border dark:text-rose-300 dark:hover:bg-rose-900/25 transition-colors dark:active:bg-rose-500/15"
                    >
                      <LogOut className="h-4 w-4" />
                      {t('auth.logout')}
                    </button>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>
      </div>

      <CoinPlansSheet
        open={coinSheetOpen}
        onClose={() => setCoinSheetOpen(false)}
        onCredited={() => refreshCoinBalance()}
      />
    </header>
  );
}

// -------------------------------------------------------
// Active section label (shows current section name on mobile)
// -------------------------------------------------------
function ActiveSectionLabel({ role }: { role: 'student' | 'teacher' | 'admin' | 'superadmin' | 'registration_agent' }) {
  const { studentSection, teacherSection, adminSection } = useAppStore();
  const { t } = useTranslations();

  // A student's own courses and linked teachers carry their own labels.
  const isStudent = role === 'student';
  const sectionLabels: Record<string, string> = {
    dashboard: t('nav.dashboard'),
    subjects: isStudent ? t('nav.studentSubjects') : t('nav.subjects'),
    summaries: t('nav.summaries'),
    assignments: t('nav.assignments'),
    files: t('nav.files'),
    teachers: isStudent ? t('nav.studentTeachers') : t('nav.teachers'),
    students: t('nav.students'),
    analytics: t('nav.analytics'),
    settings: t('nav.settings'),
    users: t('nav.users'),
    reports: t('nav.reports'),
    announcements: t('nav.announcements'),
    banned: t('nav.banned'),
    institution: t('nav.institution'),
    chat: t('nav.chat'),
    notifications: t('nav.notifications'),
    complaints: t('nav.complaints'),
    tracking: t('nav.tracking'),
    questionBank: t('nav.questionBank'),
    videos: t('nav.videos'),
    registration: t('nav.registration'),
    subscriptionHistory: t('nav.subscriptionHistory'),
    grades: t('nav.grades'),
    pendingOrders: t('nav.pendingOrders'),
    cheatAlerts: 'تنبيهات الأجهزة',
  };

  const activeSection = role === 'student' ? studentSection : role === 'teacher' ? teacherSection : (role === 'admin' || role === 'superadmin') ? adminSection : role === 'registration_agent' ? 'registration' : 'dashboard';
  const label = sectionLabels[activeSection] || (activeSection === 'registration' ? (t('nav.registration') || 'الوكلاء') : '');

  return (
    <>
      <span className="hidden md:inline text-muted-foreground/40 mx-1">·</span>
      <span className="hidden md:inline text-xs md:text-sm font-medium text-muted-foreground truncate">
        {label}
      </span>
    </>
  );
}

// -------------------------------------------------------
// Header Logo — shows institution logo or default icon
// -------------------------------------------------------
function HeaderLogo() {
  const { institution, fetchInstitution, loaded } = useInstitutionStore();

  // Fetch institution data on first render
  useEffect(() => {
    if (!loaded) fetchInstitution();
  }, [loaded, fetchInstitution]);

  return (
    <InstitutionLogo
      boxClassName="h-8 w-8 sm:h-9 sm:w-9 rounded-xl border border-primary/20 shadow-sm"
      imgClassName="object-cover"
      alt={institution?.name}
    />
  );
}

// -------------------------------------------------------
// Header Title — shows institution name or default app name
// -------------------------------------------------------
function HeaderTitle() {
  const { institution, fetchInstitution, loaded } = useInstitutionStore();
  const { t } = useTranslations();

  useEffect(() => {
    if (!loaded) fetchInstitution();
  }, [loaded, fetchInstitution]);

  return (
    <div className="flex flex-col min-w-0">
      <h1 className="text-base sm:text-lg font-bold text-primary whitespace-nowrap truncate max-w-[180px] sm:max-w-[250px]">
        {loaded ? (institution?.name || t('common.appName')) : '\u00A0'}
      </h1>
      {loaded && institution?.tagline && (
        <span className="text-[10px] sm:text-xs text-primary/60 whitespace-nowrap truncate max-w-[180px] sm:max-w-[250px] -mt-0.5">
          {institution.tagline}
        </span>
      )}
    </div>
  );
}


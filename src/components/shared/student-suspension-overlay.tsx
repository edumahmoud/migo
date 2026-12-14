'use client';

/**
 * StudentSuspensionOverlay — v115
 *
 * Wraps the student dashboard. On mount, fetches the student's
 * active suspensions from /api/student/suspensions.
 *
 * If a GLOBAL suspension is active → render a full-screen overlay
 * blocking access to the dashboard (similar to BannedUserOverlay
 * but for the softer "suspension" system rather than the hard "ban").
 *
 * If only course-scoped suspensions are active → render the dashboard
 * normally. The per-course suspension UI is handled inside the
 * subjects section when the student tries to open a suspended course.
 */

import { subscribePoll } from '@/lib/shared-poller';
import { dedupedGet } from '@/lib/dedupe-fetch';
import { useEffect, useState, useCallback } from 'react';
import { motion } from 'framer-motion';
import { Ban, Clock, ShieldAlert, LogOut, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAuthStore } from '@/stores/auth-store';
import { useTranslations } from '@/i18n/use-translations';
import { getCachedAuthHeaders } from '@/lib/client-auth';

interface SuspensionInfo {
  id: string;
  reason: string | null;
  suspended_at: string;
  expires_at: string | null;
}

interface StudentSuspensionOverlayProps {
  children: React.ReactNode;
}

export default function StudentSuspensionOverlay({ children }: StudentSuspensionOverlayProps) {
  const { t, direction } = useTranslations();
  const { signOut } = useAuthStore();
  const [globalSuspension, setGlobalSuspension] = useState<SuspensionInfo | null>(null);
  const [checking, setChecking] = useState(true);
  const [timeLeft, setTimeLeft] = useState('');

  const fetchSuspensions = useCallback(async () => {
    try {
      const res = await dedupedGet('/api/student/suspensions', await getCachedAuthHeaders());
      const json = await res.json();
      if (json.success) {
        setGlobalSuspension(json.global ?? null);
      } else {
        setGlobalSuspension(null);
      }
    } catch {
      // Network error — don't block the dashboard if we can't check.
      setGlobalSuspension(null);
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    fetchSuspensions();
    // Picks up new suspensions and lifts expired ones: one shared timer, refreshed on return to
    // the tab, instead of a request every minute from every open tab.
    return subscribePoll('student-suspensions', 120_000, fetchSuspensions);
  }, [fetchSuspensions]);

  // Countdown timer for temporary suspensions
  useEffect(() => {
    if (!globalSuspension || !globalSuspension.expires_at) {
      setTimeLeft('');
      return;
    }
    const update = () => {
      const remaining = new Date(globalSuspension.expires_at!).getTime() - Date.now();
      if (remaining <= 0) {
        setTimeLeft(t('suspensionOverlay.expiredChecking'));
        fetchSuspensions();
        return;
      }
      const days = Math.floor(remaining / (24 * 60 * 60 * 1000));
      const hours = Math.floor((remaining % (24 * 60 * 60 * 1000)) / (60 * 60 * 1000));
      const minutes = Math.floor((remaining % (60 * 60 * 1000)) / (60 * 1000));
      if (days > 0) {
        setTimeLeft(t('suspensionOverlay.timeLeftDays', { days, hours, minutes }));
      } else if (hours > 0) {
        setTimeLeft(t('suspensionOverlay.timeLeftHours', { hours, minutes }));
      } else {
        setTimeLeft(t('suspensionOverlay.timeLeftMinutes', { minutes }));
      }
    };
    update();
    const id = setInterval(update, 30_000);
    return () => clearInterval(id);
  }, [globalSuspension, fetchSuspensions]);

  // While we're still checking on first mount, render children — better
  // UX than a flash of "suspended" if there's a network hiccup.
  if (checking) return <>{children}</>;

  if (!globalSuspension) return <>{children}</>;

  const reason = globalSuspension.reason ?? t('suspensionOverlay.noReason');

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm" dir={direction}>
      <motion.div
        initial={{ scale: 0.95, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        transition={{ duration: 0.3 }}
        className="max-w-md w-full rounded-2xl border border-amber-200 bg-amber-50 dark:bg-amber-500/15 dark:border-amber-500/30 shadow-2xl p-6 text-center"
      >
        <motion.div
          initial={{ scale: 0 }}
          animate={{ scale: 1 }}
          transition={{ delay: 0.15, type: 'spring', stiffness: 200 }}
          className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-amber-100 dark:bg-white/15 dark:border dark:border-border"
        >
          <Ban className="h-9 w-9 text-amber-700 dark:text-foreground" />
        </motion.div>

        <h2 className="text-xl font-bold text-amber-900 dark:text-foreground mb-1">
          {t('suspensionOverlay.title')}
        </h2>
        <p className="text-sm text-amber-700 dark:text-foreground mb-4">
          {t('suspensionOverlay.description')}
        </p>

        <div className="rounded-md bg-amber-100 dark:bg-amber-500/15 px-3 py-2 text-xs space-y-1 mb-4 text-amber-900 dark:text-foreground">
          <div className="flex items-center justify-center gap-1">
            <ShieldAlert className="h-3.5 w-3.5" />
            <span>{t('suspensionOverlay.reasonLabel')}: {reason}</span>
          </div>
          {globalSuspension.expires_at ? (
            <div className="flex items-center justify-center gap-1">
              <Clock className="h-3.5 w-3.5" />
              <span>{t('suspensionOverlay.timeRemaining')}: {timeLeft || '...'}</span>
            </div>
          ) : (
            <div className="flex items-center justify-center gap-1">
              <Clock className="h-3.5 w-3.5" />
              <span>{t('suspensionOverlay.indefinite')}</span>
            </div>
          )}
        </div>

        <div className="flex gap-2 justify-center">
          <Button
            variant="outline"
            onClick={fetchSuspensions}
            className="border-amber-300 text-amber-700 dark:border-amber-500/30 dark:text-foreground hover:bg-amber-100 dark:hover:bg-amber-900/40"
          >
            <RefreshCw className="h-4 w-4 me-1" />
            {t('suspensionOverlay.recheck')}
          </Button>
          <Button
            variant="destructive"
            onClick={() => signOut()}
            className="bg-rose-600 hover:bg-rose-700 dark:bg-rose-500/20 dark:backdrop-blur-md dark:border dark:border-rose-500/30"
          >
            <LogOut className="h-4 w-4 me-1" />
            {t('suspensionOverlay.signOut')}
          </Button>
        </div>
      </motion.div>
    </div>
  );
}

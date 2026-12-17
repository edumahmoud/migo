'use client';

import { useState, useEffect, useCallback, useMemo, useRef, type ReactElement } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  ArrowRight,
  ArrowLeft,
  CheckCircle2,
  XCircle,
  ChevronLeft,
  ChevronRight,
  RotateCcw,
  Eye,
  Home,
  Loader2,
  Link2,
  Trophy,
  ListChecks,
  PenLine,
  ArrowLeftRight,
  Lightbulb,
  Clock,
  AlertTriangle,
  Save,
  EyeOff,
  ListFilter,
} from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { getCachedAuthHeaders } from '@/lib/client-auth';
import { bioProof } from '@/lib/native-bio';
import { questionDir, textDir } from '@/lib/ai/language-utils';
import { useAppStore } from '@/stores/app-store';
import { useTranslations } from '@/i18n/use-translations';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Progress } from '@/components/ui/progress';
import MascotLoader from '@/components/shared/mascot-loader';
import QuizPagedBody, { gradePagedAnswers, type PagedAnswers } from '@/components/shared/quiz-paged-body';
import type { UserProfile, Quiz, QuizQuestion, UserAnswer, Score } from '@/lib/types';

// -------------------------------------------------------
// Quiz Progress Persistence (localStorage)
// -------------------------------------------------------
interface QuizProgress {
  userAnswers: UserAnswer[];
  currentIdx: number;
  shuffledOrder: number[];
  startedAt: number; // timestamp when quiz was first started
  pagedAnswers?: PagedAnswers; // paged mode: raw answers by question index
  pagedPage?: number;          // paged mode: current page
  updatedAt: number; // timestamp of last save
}

const PROGRESS_KEY = (quizId: string) => `quiz-progress-${quizId}`;

function saveProgress(quizId: string, progress: QuizProgress): void {
  try {
    progress.updatedAt = Date.now();
    localStorage.setItem(PROGRESS_KEY(quizId), JSON.stringify(progress));
  } catch {
    // localStorage might be full or unavailable
  }
}

function loadProgress(quizId: string): QuizProgress | null {
  try {
    const raw = localStorage.getItem(PROGRESS_KEY(quizId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as QuizProgress;
    // Validate structure
    if (!Array.isArray(parsed.userAnswers) || typeof parsed.currentIdx !== 'number' || !Array.isArray(parsed.shuffledOrder)) {
      localStorage.removeItem(PROGRESS_KEY(quizId));
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function clearProgress(quizId: string): void {
  try {
    localStorage.removeItem(PROGRESS_KEY(quizId));
  } catch {
    // ignore
  }
}

// -------------------------------------------------------
// Props
// -------------------------------------------------------
interface QuizViewProps {
  quizId: string;
  onBack: () => void;
  profile: UserProfile;
  /** If true, skip the quiz-taking flow and show results + review from saved score */
  reviewMode?: boolean;
}

// -------------------------------------------------------
// Question type labels
// -------------------------------------------------------
// Note: typeLabels is now generated dynamically using translations inside the component

const typeIcons: Record<QuizQuestion['type'], React.ReactNode> = {
  mcq: <ListChecks className="h-3.5 w-3.5" />,
  boolean: <CheckCircle2 className="h-3.5 w-3.5" />,
  completion: <PenLine className="h-3.5 w-3.5" />,
  matching: <ArrowLeftRight className="h-3.5 w-3.5" />,
};

// -------------------------------------------------------
// Animation variants
// -------------------------------------------------------
const pageVariants = {
  hidden: { opacity: 0, x: -30 },
  visible: { opacity: 1, x: 0, transition: { duration: 0.4, ease: 'easeOut' as const } },
  exit: { opacity: 0, x: 30, transition: { duration: 0.25, ease: 'easeIn' as const } },
};

const fadeInUp = {
  hidden: { opacity: 0, y: 16 },
  visible: { opacity: 1, y: 0, transition: { duration: 0.35, ease: 'easeOut' as const } },
};

const staggerContainer = {
  hidden: { opacity: 0 },
  visible: { opacity: 1, transition: { staggerChildren: 0.08 } },
};

// -------------------------------------------------------
// Quiz Not Started Screen \u2014 shown when a scheduled quiz
// hasn't reached its start time yet. Shows countdown and info.
// -------------------------------------------------------
function QuizNotStartedScreen({ quiz, startTime, onBack, direction }: {
  quiz: Quiz;
  startTime: Date;
  onBack: () => void;
  direction: 'rtl' | 'ltr';
}) {
  const { t } = useTranslations();
  const [remaining, setRemaining] = useState<{ d: number; h: number; m: number; s: number } | null>(null);

  useEffect(() => {
    const tick = () => {
      const diff = startTime.getTime() - Date.now();
      if (diff <= 0) {
        setRemaining(null);
        // Auto-reload when time arrives so quiz becomes available
        window.location.reload();
        return;
      }
      setRemaining({
        d: Math.floor(diff / 86_400_000),
        h: Math.floor((diff % 86_400_000) / 3_600_000),
        m: Math.floor((diff % 3_600_000) / 60_000),
        s: Math.floor((diff % 60_000) / 1_000),
      });
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [startTime]);

  const parts: string[] = [];
  if (remaining) {
    if (remaining.d > 0) parts.push(t('exams.dayUnit', { n: remaining.d }));
    if (remaining.h > 0 || remaining.d > 0) parts.push(t('exams.hourUnit', { n: remaining.h }));
    if (remaining.m > 0 || remaining.h > 0 || remaining.d > 0) parts.push(t('exams.minuteUnit', { n: remaining.m }));
    if (remaining.d === 0 && remaining.h === 0) parts.push(t('exams.secondUnit', { n: remaining.s }));
  }

  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center gap-4 px-4" dir={direction}>
      <motion.div
        initial={{ scale: 0.8, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        className="flex h-20 w-20 items-center justify-center rounded-full bg-amber-100 dark:bg-white/15 dark:border dark:border-border"
      >
        <Clock className="h-10 w-10 text-amber-600 dark:text-foreground" />
      </motion.div>
      <p className="text-xl font-bold text-foreground">{t('exams.scheduled')}</p>
      <p className="text-sm text-muted-foreground text-center max-w-sm">{quiz.title}</p>

      {/* Date & Time info */}
      <div className="flex flex-col items-center gap-1.5 mt-2 text-sm text-muted-foreground">
        <span className="flex items-center gap-1.5">
          <Clock className="h-4 w-4" />
          {startTime.toLocaleDateString(direction === 'rtl' ? 'ar-SA' : 'en-US', { year: 'numeric', month: 'short', day: 'numeric' })}
          {' - '}
          {startTime.toLocaleTimeString(direction === 'rtl' ? 'ar-SA' : 'en-US', { hour: '2-digit', minute: '2-digit', hour12: true })}
        </span>
        {quiz.duration && (
          <span className="text-xs">{quiz.duration} {t('common.minutes')}</span>
        )}
      </div>

      {/* Countdown */}
      {remaining && (
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          className="flex items-center gap-2 rounded-lg bg-amber-50 dark:bg-amber-500/15 border border-amber-200 dark:border-amber-500/30 px-4 py-3 mt-2"
        >
          <Clock className="h-4 w-4 text-amber-600 dark:text-foreground animate-pulse" />
          <span className="text-sm font-semibold text-amber-700 dark:text-foreground">
            {t('exams.startsIn')} {parts.join(` ${t('exams.and')} `)}
          </span>
        </motion.div>
      )}

      <Button
        onClick={onBack}
        variant="outline"
        className="gap-2 mt-4 border-sky-300 dark:border-border text-sky-800 dark:text-foreground hover:bg-sky-50 dark:hover:bg-sky-900/20 hover:text-sky-800 dark:hover:text-foreground"
      >
        <ChevronRight className="h-4 w-4" />
        {t('common.back')}
      </Button>
    </div>
  );
}

// -------------------------------------------------------
// Main Component
// -------------------------------------------------------
export default function QuizView({ quizId, onBack, profile, reviewMode }: QuizViewProps) {
  // ─── App store ───
  const { setCurrentPage } = useAppStore();

  // ─── Translations ───
  const { t, direction, locale } = useTranslations();

  // ─── Dynamic type labels ───
  const typeLabels: Record<QuizQuestion['type'], string> = {
    mcq: t('quiz.questionTypes.mcq'),
    boolean: t('quiz.questionTypes.trueFalse'),
    completion: t('quiz.questionTypes.completion'),
    matching: t('quiz.questionTypes.matching'),
  };

  // ─── Quiz state ───
  const [quiz, setQuiz] = useState<Quiz | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [authReady, setAuthReady] = useState(false);

  // Track whether we already have valid data to avoid unnecessary loading resets on mobile.
  // When returning from background, INITIAL_SESSION fires and previously would
  // reset the page to loading — causing the "infinity loading" crash.
  const hasValidDataRef = useRef(false);
  const bioStartTriedRef = useRef(false);
  const bioStartSecretRef = useRef<string | null>(null);
  const facePassRef = useRef<string | null>(null);

  // ─── Quiz taking state ───
  const [currentIdx, setCurrentIdx] = useState(0);
  // Paged mode (questions_per_page): answers + current page, graded on submit.
  const [pagedAnswers, setPagedAnswers] = useState<PagedAnswers>({});
  const [pagedPage, setPagedPage] = useState(0);
  const [userAnswers, setUserAnswers] = useState<UserAnswer[]>([]);
  const [answered, setAnswered] = useState(false);
  const [isCorrect, setIsCorrect] = useState(false);
  const [selectedOption, setSelectedOption] = useState<string | null>(null);
  const [progressRestored, setProgressRestored] = useState(false);
  const [completionInput, setCompletionInput] = useState('');
  const [evaluatingCompletion, setEvaluatingCompletion] = useState(false);

  // ─── Matching state ───
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [selectedValue, setSelectedValue] = useState<string | null>(null);
  const [matchedPairs, setMatchedPairs] = useState<Record<string, string>>({});
  const [matchingFeedback, setMatchingFeedback] = useState<'correct' | 'incorrect' | null>(null);

  // ─── Results state ───
  const [showResults, setShowResults] = useState(false);
  const [showReview, setShowReview] = useState(false);
  const [savingScore, setSavingScore] = useState(false);
  const [alreadyTaken, setAlreadyTaken] = useState(false);
  const [quizCompleted, setQuizCompleted] = useState(false);

  // v135i: client-side UI toggles — student can hide correctness feedback during the quiz,
  // and filter the review to only wrong answers
  const [showCorrectnessDuringQuiz, setShowCorrectnessDuringQuiz] = useState(true);
  const [showWrongOnly, setShowWrongOnly] = useState(false);

  // ─── Shuffle question order state (Feature 8) ───
  const [shuffledOrder, setShuffledOrder] = useState<number[]>([]);

  // ─── Track which question is being AI-evaluated (prevent race condition) ───
  const evaluatingQuestionIdxRef = useRef<number | null>(null);

  // ─── Timer state ───
  const [timeLeft, setTimeLeft] = useState<number | null>(null); // seconds remaining
  const [timerWarning, setTimerWarning] = useState(false);

  // -------------------------------------------------------
  // Fetch quiz
  // -------------------------------------------------------
  const fetchQuiz = useCallback(async () => {
    // Only show loading spinner if we don't already have data.
    // This prevents the page from collapsing to a loading state on mobile
    // when the auth state change triggers a re-fetch after returning from background.
    if (!hasValidDataRef.current) {
      setLoading(true);
    }
    setError(null);
    try {
      // The server sends the questions without the answer key (the key comes back one question at a time).
      let data: Quiz | null = null;
      let fetchError: unknown = null;
      let faceNeeded = false;
      try {
        const res = await fetch('/api/quizzes/take', {
          method: 'POST',
          headers: await getCachedAuthHeaders(),
          body: JSON.stringify({ quizId, review: !!reviewMode, facePass: facePassRef.current }),
        });
        const json = await res.json().catch(() => ({}));
        if (res.ok && json.success && json.quiz) data = json.quiz as Quiz;
        else { fetchError = json?.error || res.status; if (json?.code === 'face_required') faceNeeded = true; }
      } catch (e) {
        fetchError = e;
      }

      // Official exam with camera check: the global face dialog runs the live check, then sends the pass back.
      if (faceNeeded) {
        window.dispatchEvent(new CustomEvent('attendo-face-gate', { detail: { quizId } }));
        return;
      }

      if (fetchError || !data) {
        // If we already have data, don't overwrite with error
        if (!hasValidDataRef.current) {
          setError(t('common.notFound'));
        }
        return;
      }

      const quizData = data as Quiz;
      if (!quizData.questions || quizData.questions.length === 0) {
        if (!hasValidDataRef.current) {
          setError(t('quiz.noQuizzes'));
        }
        return;
      }

      // Official exam: ask for the fingerprint once before the exam starts (flag only, never blocks).
      if (!reviewMode && quizData.require_bio && !bioStartTriedRef.current) {
        bioStartTriedRef.current = true;
        bioStartSecretRef.current = await bioProof();
      }

      // ─── Check if scheduled quiz hasn't started yet ───
      // If the quiz has a scheduled date/time that is in the future,
      // block access — student must wait until the scheduled time.
      if (!reviewMode && quizData.scheduled_date && quizData.scheduled_time) {
        try {
          const [y, m, d] = quizData.scheduled_date.split('-').map(Number);
          const [h, min] = quizData.scheduled_time.split(':').map(Number);
          const startDateTime = new Date(y, m - 1, d, h, min, 0, 0);
          if (!isNaN(startDateTime.getTime()) && startDateTime.getTime() > Date.now()) {
            // Quiz hasn't started yet — show "not started" screen
            setQuiz(quizData);
            hasValidDataRef.current = true;
            setLoading(false);
            return;
          }
        } catch {
          // If parsing fails, allow access (don't block on parse error)
        }
      }

      setQuiz(quizData);
      hasValidDataRef.current = true;

      // ─── Review mode: load saved score and show results + review directly ───
      if (reviewMode) {
        // If teacher disabled show_review, don't load the review
        if (quizData.show_review === false) {
          setAlreadyTaken(true);
          return;
        }

        // Reset any state from a previous (non-review) fetch that would block the review UI
        setAlreadyTaken(false);
        setQuizCompleted(false);

        const { data: savedScore } = await supabase
          .from('scores')
          .select('*')
          .eq('student_id', profile.id)
          .eq('quiz_id', quizId)
          .order('completed_at', { ascending: false })
          .limit(1)
          .maybeSingle();

        if (savedScore) {
          const scoreData = savedScore as Score;
          // Restore user answers from the saved score
          if (scoreData.user_answers && Array.isArray(scoreData.user_answers)) {
            setUserAnswers(scoreData.user_answers as UserAnswer[]);
          }
          setShowResults(true);
          setShowReview(true); // Auto-open review section
          return; // Skip the quiz-taking flow entirely
        }
        // No saved score found in review mode — fall through to normal flow
        // (edge case: score was deleted but review was requested)
      }

      // Check if student already completed this quiz
      const { data: existingScore } = await supabase
        .from('scores')
        .select('id, completed_at')
        .eq('student_id', profile.id)
        .eq('quiz_id', quizId)
        .order('completed_at', { ascending: true })
        .limit(1)
        .maybeSingle();

      if (existingScore) {
        // Student already took this quiz. A re-exam for new students only blocks everyone with an older score.
        const blockedByReexam = !!quizData.reexam_only_new_since && !!existingScore.completed_at && new Date(existingScore.completed_at).getTime() < new Date(quizData.reexam_only_new_since).getTime();
        if (quizData.allow_retake && !blockedByReexam) {
          setQuizCompleted(true);
          // Allow retake - student can still take it
        } else {
          setAlreadyTaken(true);
          return;
        }
      }
    } catch {
      if (!hasValidDataRef.current) {
        setError(t('quiz.unexpectedError'));
      }
    } finally {
      setLoading(false);
    }
  }, [quizId, profile.id, reviewMode]);

  // ─── Review mode: ensure score is loaded when quiz + reviewMode are both ready ───
  // This is a safety net that handles the case where fetchQuiz completes but
  // the review mode score loading didn't trigger (e.g., due to timing issues).
  // It only runs once when both quiz data and reviewMode are available.
  const reviewLoadedRef = useRef(false);
  // Reset review loaded flag when quizId changes
  useEffect(() => {
    reviewLoadedRef.current = false;
  }, [quizId]);
  useEffect(() => {
    if (!reviewMode || !quiz || !profile.id || reviewLoadedRef.current) return;
    reviewLoadedRef.current = true;

    // If teacher disabled show_review, block review mode
    if (quiz.show_review === false) {
      setAlreadyTaken(true);
      return;
    }

    // Clear any blocking state from a non-review fetch
    setAlreadyTaken(false);
    setQuizCompleted(false);

    // If we already have results showing, no need to reload
    if (showResults) return;

    console.log('[QuizView] Review mode safety net: loading saved score');
    (async () => {
      try {
        const { data: savedScore } = await supabase
          .from('scores')
          .select('*')
          .eq('student_id', profile.id)
          .eq('quiz_id', quiz.id)
          .order('completed_at', { ascending: false })
          .limit(1)
          .maybeSingle();

        if (savedScore) {
          const scoreData = savedScore as Score;
          if (scoreData.user_answers && Array.isArray(scoreData.user_answers)) {
            setUserAnswers(scoreData.user_answers as UserAnswer[]);
          }
          setShowResults(true);
          setShowReview(true);
        } else {
          // No score found — student hasn't taken the quiz
          // Just show the quiz normally (they can take it)
          console.warn('[QuizView] Review mode: no saved score found, showing quiz normally');
        }
      } catch (err) {
        console.error('[QuizView] Review mode: failed to load score:', err);
      }
    })();
  }, [reviewMode, quiz, profile.id, showResults]);

  // ─── Auth re-hydration for mobile ───
  // CRITICAL: Only reset to loading if we don't already have data.
  // On mobile, returning from background triggers INITIAL_SESSION, which previously
  // reset the page to loading — causing the "infinity loading" crash.
  useEffect(() => {
    let cancelled = false;
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event) => {
      if (cancelled) return;
      if (event === 'INITIAL_SESSION' || event === 'TOKEN_REFRESHED' || event === 'SIGNED_IN') {
        setAuthReady(true);
        // Only reset to loading if we don't have data yet
        if (!hasValidDataRef.current) {
          setError(null);
          setLoading(true);
        }
        // Always re-fetch in background to refresh data
        fetchQuiz();
      }
    });

    // Also check current session immediately
    supabase.auth.getSession().then(({ data: { session } }) => {
      if (cancelled) return;
      if (session) {
        setAuthReady(true);
      }
    });

    return () => {
      cancelled = true;
      subscription.unsubscribe();
    };
  }, [fetchQuiz]);

  // ─── Supabase Realtime: quiz updates ───
  // When a teacher modifies the quiz (e.g., toggles is_finished), the student sees changes instantly.
  useEffect(() => {
    if (!quiz?.id) return;

    const channel = supabase
      .channel(`quiz-view-${quiz.id}`)
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'quizzes', filter: `id=eq.${quiz.id}` },
        (payload) => {
          const updated = payload.new as Quiz;
          if (updated) {
            setQuiz(prev => prev ? { ...prev, ...updated, questions: prev.questions } : prev);
          }
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [quiz?.id]);

  // ─── Supabase Realtime: score changes for the current student ───
  // When a score is inserted or updated (e.g., teacher re-grades), update userAnswers live.
  useEffect(() => {
    if (!quiz?.id || profile.role !== 'student') return;

    const channel = supabase
      .channel(`quiz-scores-${quiz.id}-${profile.id}`)
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'scores', filter: `student_id=eq.${profile.id}&quiz_id=eq.${quiz.id}` },
        (payload) => {
          const newScore = payload.new as Score;
          if (newScore?.user_answers && Array.isArray(newScore.user_answers)) {
            setUserAnswers(newScore.user_answers as UserAnswer[]);
          }
        }
      )
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'scores', filter: `student_id=eq.${profile.id}&quiz_id=eq.${quiz.id}` },
        (payload) => {
          const updatedScore = payload.new as Score;
          if (updatedScore?.user_answers && Array.isArray(updatedScore.user_answers)) {
            setUserAnswers(updatedScore.user_answers as UserAnswer[]);
          }
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [quiz?.id, profile.id, profile.role]);

  // ─── Loading timeout for mobile ───
  // IMPORTANT: Removed aggressive 30s timeout. The server handles its own timeouts.
  // We use a 5-minute safety net only to prevent truly stuck states.
  useEffect(() => {
    if (!loading) return;
    const timer = setTimeout(() => {
      console.warn('[QuizView] Loading timeout (5min safety net) — forcing error state');
      setLoading(false);
      setError(t('quiz.connectionError'));
    }, 300000); // 5 minutes — safety net only
    return () => clearTimeout(timer);
  }, [loading]);

  // ─── Anti-screenshot & screen recording protection ───
  // NOTE: We do NOT use navigator.mediaDevices.getDisplayMedia() for detection
  // because it triggers a browser permission popup every time — very disruptive.
  // Instead, we rely on keyboard shortcut blocking and visibility change detection.
  // IMPORTANT: We do NOT use window.blur/focus events because they are too aggressive
  // and can trigger browser popups or cause visual glitches on page load.
  useEffect(() => {
    // Track whether protection is ready (delay to avoid triggering on page load)
    let protectionReady = false;
    const readyTimer = setTimeout(() => { protectionReady = true; }, 2000);

    // Blur page content when tab becomes hidden (user switched apps)
    const handleVisibilityChange = () => {
      if (!protectionReady) return;
      if (document.visibilityState === 'hidden') {
        document.body.classList.add('quiz-protected');
      } else {
        document.body.classList.remove('quiz-protected');
      }
    };

    // Block common screenshot shortcuts (PrintScreen, Ctrl+Shift+S, etc.)
    const handleKeyDown = (e: KeyboardEvent) => {
      // PrintScreen key
      if (e.key === 'PrintScreen') {
        e.preventDefault();
        navigator.clipboard?.writeText('').catch(() => {});
        toast.warning(t('quiz.antiCheat.screenRecording'));
        return;
      }
      // Windows: Win+Shift+S
      if (e.metaKey && e.shiftKey && (e.key === 's' || e.key === 'S')) {
        e.preventDefault();
        toast.warning(t('quiz.antiCheat.screenRecording'));
        return;
      }
      // Mac: Cmd+Shift+3 or Cmd+Shift+4 or Cmd+Shift+5
      if (e.metaKey && e.shiftKey && ['3', '4', '5'].includes(e.key)) {
        e.preventDefault();
        toast.warning(t('quiz.antiCheat.screenRecording'));
        return;
      }
      // Ctrl+P (print)
      if (e.ctrlKey && e.key === 'p') {
        e.preventDefault();
        return;
      }
    };

    // Prevent right-click context menu
    const handleContextMenu = (e: MouseEvent) => {
      e.preventDefault();
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('contextmenu', handleContextMenu);

    return () => {
      clearTimeout(readyTimer);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('contextmenu', handleContextMenu);
      document.body.classList.remove('quiz-protected', 'quiz-capture-detected');
    };
  }, []);

  useEffect(() => {
    fetchQuiz();
  }, [fetchQuiz]);

  // Result of the official-exam face check (see FaceGateDialog): a server-issued pass, or null if cancelled / failed.
  useEffect(() => {
    const h = (e: Event) => {
      const d = (e as CustomEvent<{ quizId: string; pass: string | null; error?: string }>).detail;
      if (!d || d.quizId !== quizId) return;
      if (d.pass) { facePassRef.current = d.pass; hasValidDataRef.current = false; void fetchQuiz(); }
      else { setError(d.error || 'التحقق بالوجه مطلوب لفتح هذا الاختبار'); setLoading(false); }
    };
    window.addEventListener('attendo-face-pass', h);
    return () => window.removeEventListener('attendo-face-pass', h);
  }, [quizId, fetchQuiz]);

  // ─── Shuffle questions on first load (Feature 8) — with progress restore ───
  useEffect(() => {
    if (!quiz?.questions?.length) return;
    if (shuffledOrder.length > 0) return;

    // Try to restore saved progress first
    const saved = loadProgress(quizId);
    if (saved && saved.shuffledOrder.length === quiz.questions.length) {
      // Restore progress from localStorage
      setShuffledOrder(saved.shuffledOrder);
      setCurrentIdx(saved.currentIdx);
      setUserAnswers(saved.userAnswers);
      if (saved.pagedAnswers && typeof saved.pagedAnswers === 'object') setPagedAnswers(saved.pagedAnswers);
      if (typeof saved.pagedPage === 'number') setPagedPage(saved.pagedPage);
      setProgressRestored(true);
      // Auto-dismiss the restored indicator after 4 seconds
      setTimeout(() => setProgressRestored(false), 4000);
      return;
    }

    // The teacher's setting decides whether the order is shuffled; when it is off
    // the quiz keeps its stored order and nothing is reordered.
    if (quiz.shuffle_questions === false) return;

    // No saved progress — generate new shuffle
    const indices = Array.from({ length: quiz.questions.length }, (_, i) => i);
    for (let i = indices.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [indices[i], indices[j]] = [indices[j], indices[i]];
    }
    setShuffledOrder(indices);
   
  }, [quiz]);

  // ─── Load saved answer when navigating between questions ───
  useEffect(() => {
    if (!quiz) return;
    const originalIdx = shuffledOrder.length > 0 ? shuffledOrder[currentIdx] : currentIdx;
    const savedAnswer = userAnswers.find(a => a.questionIndex === originalIdx);
    const q = quiz.questions?.[originalIdx];
    if (!q) return;

    if (savedAnswer) {
      setAnswered(true);
      setIsCorrect(savedAnswer.isCorrect);
      if (q.type === 'mcq' || q.type === 'boolean') {
        setSelectedOption(savedAnswer.answer as string);
        setCompletionInput('');
        setMatchedPairs({});
      } else if (q.type === 'completion') {
        setCompletionInput(savedAnswer.answer as string);
        setSelectedOption(null);
        setMatchedPairs({});
      } else if (q.type === 'matching') {
        setMatchedPairs(savedAnswer.answer as Record<string, string>);
        setMatchingFeedback(savedAnswer.isCorrect ? 'correct' : 'incorrect');
        setSelectedOption(null);
        setCompletionInput('');
      }
      setEvaluatingCompletion(false);
      setSelectedKey(null);
      setSelectedValue(null);
    } else {
      resetQuestionState();
    }
  // Only trigger on currentIdx change, not userAnswers changes
   
  }, [currentIdx]);

  // ─── Timer countdown ───
  // For scheduled quizzes: counts down from the scheduled start time + duration,
  // so a late student gets less time (end time is fixed).
  // For unscheduled quizzes: timer starts from when the student opens the quiz.
  // Persists start time in sessionStorage (unscheduled only) so refresh doesn't reset the timer.
  useEffect(() => {
    if (!quiz?.duration || showResults || alreadyTaken) return;

    const durationSec = quiz.duration * 60; // convert minutes to seconds
    let remaining: number;

    if (quiz.scheduled_date && quiz.scheduled_time) {
      // ── Scheduled quiz: calculate from fixed end time ──
      // End time = scheduled_date + scheduled_time + duration
      const [y, m, d] = quiz.scheduled_date.split('-').map(Number);
      const [h, min] = quiz.scheduled_time.split(':').map(Number);
      const startDateTime = new Date(y, m - 1, d, h, min, 0, 0);
      const endMs = startDateTime.getTime() + quiz.duration * 60_000;
      const nowMs = Date.now();

      // Remaining = how much time left until end (capped at full duration)
      remaining = Math.max(0, Math.min(durationSec, Math.floor((endMs - nowMs) / 1000)));
    } else {
      // ── Unscheduled quiz: timer starts from when student opens it ──
      const storageKey = `quiz-start-${quizId}`;
      let startTime: number;
      const stored = sessionStorage.getItem(storageKey);
      if (stored) {
        startTime = parseInt(stored, 10);
      } else {
        startTime = Date.now();
        sessionStorage.setItem(storageKey, startTime.toString());
      }
      const elapsed = Math.floor((Date.now() - startTime) / 1000);
      remaining = Math.max(0, durationSec - elapsed);
    }

    setTimeLeft(remaining);

    if (remaining <= 0) {
      // Time already expired
      return;
    }

    const interval = setInterval(() => {
      setTimeLeft((prev) => {
        if (prev === null) return null;
        if (prev <= 1) {
          clearInterval(interval);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);

    return () => clearInterval(interval);
  }, [quiz?.duration, quiz?.scheduled_date, quiz?.scheduled_time, quizId, showResults, alreadyTaken]);

  // ─── Auto-submit when time runs out ───
  useEffect(() => {
    if (timeLeft === 0 && !showResults && !alreadyTaken) {
      toast.error(t('quiz.timeUp'));
      // Use a direct approach instead of handleFinishQuiz to avoid stale closure
      if (!quiz) return;
      if (pagedPerPage > 0) { submitPaged(); return; }

      const allAnswers = [...userAnswers];
      const autoOriginalIdx = shuffledOrder.length > 0 ? shuffledOrder[currentIdx] : currentIdx;
      if (currentQuestion && !allAnswers.find(a => a.questionIndex === autoOriginalIdx)) {
        let answerValue: string | Record<string, string> = '';
        if (currentQuestion.type === 'matching') {
          answerValue = matchedPairs;
        } else if (currentQuestion.type === 'completion') {
          answerValue = completionInput.trim();
        } else {
          answerValue = selectedOption || '';
        }
        // For completion questions not yet evaluated by AI, apply benefit-of-doubt
        // instead of marking wrong when the timer runs out mid-evaluation
        let autoIsCorrect = isCorrect;
        if (currentQuestion.type === 'completion' && !answered && answerValue) {
          const correctAns = currentQuestion.correctAnswer?.trim() || '';
          const sLen = String(answerValue).replace(/\s/g, '').length;
          const cLen = correctAns.replace(/\s/g, '').length;
          const ratio = cLen > 0 ? Math.min(sLen, cLen) / Math.max(sLen, cLen) : 0;
          autoIsCorrect = sLen >= 2 && ratio >= 0.5;
        }
        allAnswers.push({
          questionIndex: autoOriginalIdx,
          type: currentQuestion.type,
          answer: answerValue,
          isCorrect: autoIsCorrect,
        });
      }
      for (let i = 0; i < (quiz.questions?.length || 0); i++) {
        if (!allAnswers.find(a => a.questionIndex === i)) {
          const q = quiz.questions[i];
          allAnswers.push({ questionIndex: i, type: q.type, answer: '', isCorrect: false });
        }
      }
      allAnswers.sort((a, b) => a.questionIndex - b.questionIndex);
      const finalScore = allAnswers.filter(a => a.isCorrect).length;
      setUserAnswers(allAnswers);
      saveScore(finalScore, allAnswers);
      setShowResults(true);
    }
   
  }, [timeLeft]);

  // ─── Time-remaining toasts: from 15 minutes before the end, every 5 minutes ───
  useEffect(() => {
    if (timeLeft === null || showResults || alreadyTaken) return;
    if (timeLeft > 0 && timeLeft <= 900 && timeLeft % 300 === 0) {
      const mins = timeLeft / 60;
      toast.warning(locale === 'en' ? `${mins} minutes left in the exam` : `متبقي ${mins} دقيقة على انتهاء الاختبار`, { duration: 6000 });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timeLeft]);

  // ─── Timer warning ───
  useEffect(() => {
    if (timeLeft !== null && timeLeft <= 60 && timeLeft > 0) {
      setTimerWarning(true);
    } else {
      setTimerWarning(false);
    }
  }, [timeLeft]);

  // ─── Clear timer storage on finish ───
  useEffect(() => {
    if (showResults) {
      sessionStorage.removeItem(`quiz-start-${quizId}`);
      // Clear saved progress when quiz is completed
      clearProgress(quizId);
    }
  }, [showResults, quizId]);

  // ─── Auto-save quiz progress to localStorage ───
  // Saves on every answer change and question navigation so progress
  // is never lost even if the browser crashes or the user navigates away.
  useEffect(() => {
    if (!quiz || showResults || alreadyTaken || shuffledOrder.length === 0) return;

    const existingProgress = loadProgress(quizId);
    const startedAt = existingProgress?.startedAt || Date.now();

    saveProgress(quizId, {
      userAnswers,
      currentIdx,
      shuffledOrder,
      startedAt,
      pagedAnswers,
      pagedPage,
      updatedAt: Date.now(),
    });
   
  }, [userAnswers, currentIdx, shuffledOrder, pagedAnswers, pagedPage]);

  // -------------------------------------------------------
  // Current question
  // -------------------------------------------------------
  const currentQuestion: QuizQuestion | null = quiz?.questions?.[shuffledOrder.length > 0 ? shuffledOrder[currentIdx] : currentIdx] ?? null;
  const totalQuestions = quiz?.questions?.length ?? 0;
  const pagedPerPage = quiz && !reviewMode && (quiz.questions_per_page ?? 0) > 1 && totalQuestions > 5 ? Math.floor(quiz.questions_per_page as number) : 0;
  const pagedOrder = shuffledOrder.length > 0 ? shuffledOrder : Array.from({ length: totalQuestions }, (_, i) => i);
  const [gradingPaged, setGradingPaged] = useState(false);
  // Completion answers: normalized exact match first, then the same AI evaluation the normal flow uses
  // (3 attempts with backoff). If the AI is unreachable, same benefit-of-doubt rule as the normal flow.
  const evaluateCompletionAI = async (question: string, correctAnswer: string, studentAnswer: string): Promise<boolean | null> => {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const headers = await getCachedAuthHeaders();
        const res = await fetch('/api/gemini/evaluate', { method: 'POST', headers, body: JSON.stringify({ question, correctAnswer, studentAnswer }) });
        if (res.ok) {
          const data = await res.json();
          if (data.success && data.data && !data.data.fallback) return !!data.data.isCorrect;
        } else if (res.status !== 429 && res.status < 500) {
          return null;
        }
        if (attempt < 2) await new Promise(r => setTimeout(r, (res.status === 429 ? 3000 : 2000) * (attempt + 1)));
      } catch {
        if (attempt < 2) await new Promise(r => setTimeout(r, 2000 * (attempt + 1)));
      }
    }
    return null;
  };
  const submitPaged = async () => {
    if (!quiz || gradingPaged) return;
    setGradingPaged(true);
    try {
      const graded = gradePagedAnswers(quiz.questions, pagedAnswers);
      // The server grades everything (including completion answers) when the score is saved.
      setUserAnswers(graded);
      saveScore(graded.filter((a) => a.isCorrect).length, graded);
      setShowResults(true);
    } finally {
      setGradingPaged(false);
    }
  };
  const progressPct = totalQuestions > 0 ? ((currentIdx + 1) / totalQuestions) * 100 : 0;

  // v135i: teacher's gate stays in effect; student can additionally hide correctness on their side
  const effectiveShowCorrectness = quiz?.show_results !== false && showCorrectnessDuringQuiz;

  // v135i: count of wrong answers for the review "wrong only" filter
  const wrongAnswerCount = useMemo(() => {
    if (!quiz?.questions) return 0;
    return quiz.questions
      .map((_, idx) => userAnswers.find(a => a.questionIndex === idx))
      .filter((ans): ans is UserAnswer => !!ans && !ans.isCorrect)
      .length;
  }, [quiz?.questions, userAnswers]);

  // -------------------------------------------------------
  // Load saved answer for a question (when navigating back)
  // -------------------------------------------------------
  const loadSavedAnswer = useCallback((idx: number) => {
    const originalIdx = shuffledOrder.length > 0 ? shuffledOrder[idx] : idx;
    const savedAnswer = userAnswers.find(a => a.questionIndex === originalIdx);
    const q = quiz?.questions?.[originalIdx];
    if (!q) return;

    if (savedAnswer) {
      setAnswered(true);
      setIsCorrect(savedAnswer.isCorrect);
      if (q.type === 'mcq' || q.type === 'boolean') {
        setSelectedOption(savedAnswer.answer as string);
      } else if (q.type === 'completion') {
        setCompletionInput(savedAnswer.answer as string);
      } else if (q.type === 'matching') {
        setMatchedPairs(savedAnswer.answer as Record<string, string>);
        setMatchingFeedback(savedAnswer.isCorrect ? 'correct' : 'incorrect');
      }
    } else {
      // No saved answer — reset state
      setAnswered(false);
      setIsCorrect(false);
      setSelectedOption(null);
      setCompletionInput('');
      setEvaluatingCompletion(false);
      setSelectedKey(null);
      setSelectedValue(null);
      setMatchedPairs({});
      setMatchingFeedback(null);
    }
  }, [userAnswers, quiz, shuffledOrder]);

  // -------------------------------------------------------
  // Reset question state
  // -------------------------------------------------------
  const resetQuestionState = useCallback(() => {
    setAnswered(false);
    setIsCorrect(false);
    setSelectedOption(null);
    setCompletionInput('');
    setEvaluatingCompletion(false);
    setSelectedKey(null);
    setSelectedValue(null);
    setMatchedPairs({});
    setMatchingFeedback(null);
  }, []);

  // -------------------------------------------------------
  // Handle MCQ answer
  // -------------------------------------------------------
  // Asks the server whether the answer is right; the server returns the key for this one question only.
  const checkingRef = useRef(false);
  const checkOnServer = async (answer: string | Record<string, string>): Promise<{ isCorrect: boolean } | null> => {
    const origIdx = shuffledOrder.length > 0 ? shuffledOrder[currentIdx] : currentIdx;
    try {
      const res = await fetch('/api/quizzes/check', {
        method: 'POST',
        headers: await getCachedAuthHeaders(),
        body: JSON.stringify({ quizId, questionIndex: origIdx, answer }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        if (res.status === 429) toast.error(t('quiz.tooManyRequests'));
        return null;
      }
      if (json.hidden) return { isCorrect: false };
      setQuiz((prev) => prev ? {
        ...prev,
        questions: prev.questions.map((qq, i) => i === origIdx
          ? { ...qq, correctAnswer: json.correctAnswer ?? qq.correctAnswer, pairs: json.pairs ?? qq.pairs }
          : qq),
      } : prev);
      return { isCorrect: !!json.isCorrect };
    } catch {
      return null;
    }
  };

  const handleMCQAnswer = async (option: string) => {
    if (answered || checkingRef.current) return;
    checkingRef.current = true;
    setSelectedOption(option);
    const r = await checkOnServer(option);
    checkingRef.current = false;
    if (!r) {
      setSelectedOption(null);
      toast.error(t('quiz.connectionError'));
      return;
    }
    setIsCorrect(r.isCorrect);
    setAnswered(true);
  };

  // -------------------------------------------------------
  // Handle Boolean answer
  // -------------------------------------------------------
  const handleBooleanAnswer = async (answer: string) => {
    if (answered || checkingRef.current) return;
    checkingRef.current = true;
    setSelectedOption(answer);
    const r = await checkOnServer(answer);
    checkingRef.current = false;
    if (!r) {
      setSelectedOption(null);
      toast.error(t('quiz.connectionError'));
      return;
    }
    setIsCorrect(r.isCorrect);
    setAnswered(true);
  };

  // -------------------------------------------------------
  // Handle Completion answer
  // -------------------------------------------------------
  const handleCompletionCheck = async () => {
    if (answered || !completionInput.trim()) {
      if (!completionInput.trim()) {
        toast.error(t('quiz.typeAnswer'));
      }
      return;
    }
    if (checkingRef.current) return;

    // Track which question is being evaluated to prevent race condition
    const evaluatingIdx = shuffledOrder.length > 0 ? shuffledOrder[currentIdx] : currentIdx;
    evaluatingQuestionIdxRef.current = evaluatingIdx;
    checkingRef.current = true;
    setEvaluatingCompletion(true);

    try {
      // The server applies the same matching rules and the AI check, and returns the result.
      const r = await checkOnServer(completionInput.trim());
      // Guard: if user navigated away during evaluation, don't apply result to wrong question
      if (evaluatingQuestionIdxRef.current !== evaluatingIdx) return;
      if (!r) {
        toast.error(t('quiz.connectionError'));
        return;
      }
      setIsCorrect(r.isCorrect);
      setAnswered(true);
    } catch {
      toast.error(t('quiz.unexpectedError'));
    } finally {
      checkingRef.current = false;
      setEvaluatingCompletion(false);
      evaluatingQuestionIdxRef.current = null;
    }
  };

  // -------------------------------------------------------
  // Handle Matching
  // -------------------------------------------------------
  const handleMatchingSelect = (side: 'key' | 'value', item: string) => {
    if (answered) return;

    if (side === 'key') {
      // If already matched, remove
      if (matchedPairs[item]) {
        const newPairs = { ...matchedPairs };
        delete newPairs[item];
        setMatchedPairs(newPairs);
        return;
      }
      setSelectedKey(item);
    } else {
      setSelectedValue(item);
    }
  };

  // When both key and value selected, create pair
  useEffect(() => {
    if (selectedKey && selectedValue) {
      setMatchedPairs((prev) => ({ ...prev, [selectedKey]: selectedValue }));
      setSelectedKey(null);
      setSelectedValue(null);
    }
  }, [selectedKey, selectedValue]);

  const handleMatchingCheck = async () => {
    if (answered || checkingRef.current) return;

    if (!currentQuestion?.pairs) return;

    // Check if all pairs are matched
    const totalPairs = currentQuestion.pairs.length;
    if (Object.keys(matchedPairs).length < totalPairs) {
      toast.error(t('quiz.addOption'));
      return;
    }

    checkingRef.current = true;
    const r = await checkOnServer(matchedPairs);
    checkingRef.current = false;
    if (!r) {
      toast.error(t('quiz.connectionError'));
      return;
    }
    setIsCorrect(r.isCorrect);
    setMatchingFeedback(r.isCorrect ? 'correct' : 'incorrect');
    setAnswered(true);
  };

  const removeMatchedPair = (key: string) => {
    if (answered) return;
    const newPairs = { ...matchedPairs };
    delete newPairs[key];
    setMatchedPairs(newPairs);
  };

  // -------------------------------------------------------
  // Next question / Finish
  // -------------------------------------------------------
  const handleNext = () => {
    if (!currentQuestion) return;

    // Save answer
    let answerValue: string | Record<string, string> = '';
    if (currentQuestion.type === 'matching') {
      answerValue = matchedPairs;
    } else if (currentQuestion.type === 'completion') {
      answerValue = completionInput.trim();
    } else {
      answerValue = selectedOption || '';
    }

    const newAnswer: UserAnswer = {
      questionIndex: shuffledOrder.length > 0 ? shuffledOrder[currentIdx] : currentIdx,
      type: currentQuestion.type,
      answer: answerValue,
      isCorrect,
    };

    setUserAnswers((prev) => {
      const filtered = prev.filter(a => a.questionIndex !== newAnswer.questionIndex);
      return [...filtered, newAnswer];
    });

    // Next question or finish
    if (currentIdx < totalQuestions - 1) {
      setCurrentIdx((prev) => prev + 1);
      // Load the next question's saved state or reset
      const nextOriginalIdx = shuffledOrder.length > 0 ? shuffledOrder[currentIdx + 1] : currentIdx + 1;
      const nextSaved = userAnswers.find(a => a.questionIndex === nextOriginalIdx);
      if (!nextSaved) {
        resetQuestionState();
      }
      // Will be handled by useEffect on currentIdx change
    } else {
      // Calculate final score and show results
      const finalAnswers = [...userAnswers.filter(a => a.questionIndex !== newAnswer.questionIndex), newAnswer];
      const finalScore = finalAnswers.filter((a) => a.isCorrect).length;
      saveScore(finalScore, finalAnswers);
      setShowResults(true);
    }
  };

  // -------------------------------------------------------
  // Save score to supabase
  // -------------------------------------------------------
  const saveScore = async (finalScore: number, finalAnswers: UserAnswer[]) => {
    if (!quiz) return;

    setSavingScore(true);
    try {
      // The server grades the raw answers and writes the score. The browser never sends a score.
      let scoreError: { message?: string; status?: number } | null = null;
      try {
        // Official exam: fingerprint again at submit (flag only).
        const bioSecret = quiz.require_bio ? await bioProof() : null;
        const res = await fetch('/api/quizzes/submit', {
          method: 'POST',
          headers: await getCachedAuthHeaders(),
          // Answers travel with the question's stable id: the order on screen is
          // per attempt, and grading must never depend on it.
          body: JSON.stringify({ quizId, answers: finalAnswers.map((a) => {
            const q = quiz?.questions?.[a.questionIndex] as (QuizQuestion & { id?: string }) | undefined;
            return q?.id ? { questionId: q.id, answer: a.answer } : { questionIndex: a.questionIndex, answer: a.answer };
          }), ...(bioSecret ? { bioSecret } : {}), ...(facePassRef.current ? { facePass: facePassRef.current } : {}), ...(bioStartSecretRef.current ? { bioStartSecret: bioStartSecretRef.current } : {}) }),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.success) {
          // Attempt is saved: drop the in-progress draft so a retake does not resume the old answers and timer.
          clearProgress(quizId);
          try { sessionStorage.removeItem(`quiz-start-${quizId}`); } catch { /* ignore */ }
          if (Array.isArray(data.userAnswers)) setUserAnswers(data.userAnswers as UserAnswer[]);
          // Now that the score is saved, fetch the full quiz for the review screen (the server decides if it is allowed).
          try {
            const rv = await fetch('/api/quizzes/take', { method: 'POST', headers: await getCachedAuthHeaders(), body: JSON.stringify({ quizId, review: true }) });
            const rj = await rv.json().catch(() => ({}));
            if (rv.ok && rj.success && rj.quiz && Array.isArray(rj.quiz.questions)) {
              setQuiz((prev) => prev && prev.questions.length === rj.quiz.questions.length ? { ...prev, questions: rj.quiz.questions } : prev);
            }
          } catch { /* the review just stays without the key */ }
        } else {
          scoreError = { message: data.error, status: res.status };
        }
      } catch {
        scoreError = { message: 'network' };
      }

      if (scoreError) {
        console.error('Error saving score:', scoreError);
        const retryable = !scoreError.status || scoreError.status >= 500 || scoreError.status === 429;
        toast.error(retryable ? t('common.error') : (scoreError.message || t('common.error')), {
          description: retryable ? t('common.unexpectedErrorDesc') : undefined,
          duration: 8000,
          ...(retryable ? { action: { label: t('common.retry'), onClick: () => saveScore(finalScore, finalAnswers) } } : {}),
        });
      }

      // Handle teacher linking if student is not linked to the quiz creator
      if (quiz.user_id !== profile.id) {
        const { data: existingLink } = await supabase
          .from('teacher_student_links')
          .select('id, status')
          .eq('teacher_id', quiz.user_id)
          .eq('student_id', profile.id)
          .maybeSingle();

        if (!existingLink) {
          // Auto-link with approved status since student completed teacher's quiz
          await supabase.from('teacher_student_links').insert({
            teacher_id: quiz.user_id,
            student_id: profile.id,
            status: 'approved',
          });
        } else if (existingLink.status === 'pending') {
          // Auto-approve if they have a pending request (they just completed the quiz)
          await supabase
            .from('teacher_student_links')
            .update({ status: 'approved' })
            .eq('teacher_id', quiz.user_id)
            .eq('student_id', profile.id);
        }
      }

      // v63: If this quiz is linked to a lesson (lesson_id) or unit (unit_id),
      // upsert lesson_progress so teacher analytics reflect pass/fail status.
      if (quiz.lesson_id || quiz.unit_id) {
        const percentage = totalQuestions > 0 ? Math.round((finalScore / totalQuestions) * 100) : 0;
        const passThreshold = quiz.pass_threshold;
        const hasThreshold = passThreshold != null && passThreshold > 0;
        const lessonStatus: 'completed' | 'failed' =
          hasThreshold ? (percentage >= (passThreshold as number) ? 'completed' : 'failed') : 'completed';

        try {
          const progressHeaders = await getCachedAuthHeaders();
          await fetch('/api/lessons/progress', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...progressHeaders },
            body: JSON.stringify({
              lesson_id: quiz.lesson_id,
              subject_id: quiz.subject_id,
              unit_id: quiz.unit_id || null,
              status: lessonStatus,
              score: finalScore,
              max_score: totalQuestions,
              score_percentage: percentage,
              attempts: 1,
              failed_attempts: lessonStatus === 'failed' ? 1 : 0,
              completed_at: new Date().toISOString(),
            }),
          });
        } catch (progressErr) {
          console.error('[Quiz View] Failed to update lesson progress:', progressErr);
          // Non-critical — quiz score itself was already saved
        }
      }
    } catch (err) {
      console.error('Error saving score:', err);
    } finally {
      setSavingScore(false);
    }
  };

  // -------------------------------------------------------
  // Finish quiz (auto-submit when time runs out)
  // -------------------------------------------------------
  const handleFinishQuiz = useCallback(() => {
    if (!quiz || showResults) return;

    // Build answers for all questions including the current one
    const allAnswers = [...userAnswers];

    // Add current question answer if not already saved
    const finishOriginalIdx = shuffledOrder.length > 0 ? shuffledOrder[currentIdx] : currentIdx;
    if (currentQuestion && !allAnswers.find(a => a.questionIndex === finishOriginalIdx)) {
      let answerValue: string | Record<string, string> = '';
      if (currentQuestion.type === 'matching') {
        answerValue = matchedPairs;
      } else if (currentQuestion.type === 'completion') {
        answerValue = completionInput.trim();
      } else {
        answerValue = selectedOption || '';
      }

      allAnswers.push({
        questionIndex: finishOriginalIdx,
        type: currentQuestion.type,
        answer: answerValue,
        isCorrect,
      });
    }

    // Fill in empty answers for any unanswered questions
    for (let i = 0; i < totalQuestions; i++) {
      if (!allAnswers.find(a => a.questionIndex === i)) {
        const q = quiz.questions[i];
        allAnswers.push({
          questionIndex: i,
          type: q.type,
          answer: '',
          isCorrect: false,
        });
      }
    }

    // Sort by question index
    allAnswers.sort((a, b) => a.questionIndex - b.questionIndex);

    const finalScore = allAnswers.filter(a => a.isCorrect).length;
    setUserAnswers(allAnswers);
    saveScore(finalScore, allAnswers);
    setShowResults(true);
   
  }, [quiz, userAnswers, currentIdx, currentQuestion, isCorrect, matchedPairs, completionInput, selectedOption, totalQuestions, showResults, shuffledOrder]);

  // -------------------------------------------------------
  // Retry quiz
  // -------------------------------------------------------
  const handleRetry = () => {
    resetQuestionState();
    setCurrentIdx(0);
    setPagedAnswers({});
    setPagedPage(0);
    setUserAnswers([]);
    setShowResults(false);
    setShowReview(false);
    // Clear timer and saved progress so it restarts on retry
    sessionStorage.removeItem(`quiz-start-${quizId}`);
    clearProgress(quizId);
    setTimeLeft(null);
    // Re-shuffle questions on retry (Feature 8)
    if (quiz?.questions?.length) {
      const indices = Array.from({ length: quiz.questions.length }, (_, i) => i);
      for (let i = indices.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [indices[i], indices[j]] = [indices[j], indices[i]];
      }
      setShuffledOrder(indices);
    }
  };

  // -------------------------------------------------------
  // Change answer (Feature 7)
  // -------------------------------------------------------
  const handleChangeAnswer = () => {
    const originalIdx = shuffledOrder.length > 0 ? shuffledOrder[currentIdx] : currentIdx;
    // Remove old answer from userAnswers
    setUserAnswers((prev) => prev.filter(a => a.questionIndex !== originalIdx));
    // Reset question state to allow re-answering
    resetQuestionState();
  };

  // -------------------------------------------------------
  // Error state — only show when loading is done AND there's an error
  // -------------------------------------------------------
  if (!loading && (error || !quiz)) {
    return (
      <div className="flex min-h-[60vh] flex-col items-center justify-center gap-4 px-4" dir={direction}>
        <div className="flex h-16 w-16 items-center justify-center rounded-full bg-rose-100 dark:bg-white/15 dark:border dark:border-border">
          <XCircle className="h-8 w-8 text-rose-600 dark:text-rose-300" />
        </div>
        <p className="text-lg font-semibold text-foreground">{error || t('quiz.unexpectedError')}</p>
        <div className="flex gap-2">
          <Button
            onClick={() => { setError(null); hasValidDataRef.current = false; fetchQuiz(); }}
            variant="outline"
            className="gap-2 border-sky-300 dark:border-border text-sky-800 dark:text-foreground hover:bg-sky-50 dark:hover:bg-sky-900/20"
          >
            <RotateCcw className="h-4 w-4" />
            {t('common.retry')}
          </Button>
          <Button
            onClick={onBack}
            variant="outline"
            className="gap-2 border-sky-300 dark:border-border text-sky-800 dark:text-foreground hover:bg-sky-50 dark:hover:bg-sky-900/20"
          >
            <ChevronRight className="h-4 w-4" />
            {t('common.back')}
          </Button>
        </div>
      </div>
    );
  }

  // -------------------------------------------------------
  // Already taken state — but review mode takes priority
  // If reviewMode is true and show_review is false, show "review not available"
  // -------------------------------------------------------
  if (alreadyTaken && reviewMode && quiz?.show_review === false) {
    return (
      <div className="flex min-h-[60vh] flex-col items-center justify-center gap-4 px-4" dir={direction}>
        <div className="flex h-16 w-16 items-center justify-center rounded-full bg-amber-100 dark:bg-white/15 dark:border dark:border-border">
          <Eye className="h-8 w-8 text-amber-600 dark:text-foreground" />
        </div>
        <p className="text-lg font-semibold text-foreground">{t('quiz.reviewNotAvailable')}</p>
        <p className="text-sm text-muted-foreground text-center max-w-sm">{t('quiz.reviewNotAvailableDesc')}</p>
        <Button
          onClick={onBack}
          variant="outline"
          className="gap-2 border-sky-300 dark:border-border text-sky-800 dark:text-foreground hover:bg-sky-50 dark:hover:bg-sky-900/20"
        >
          <ChevronRight className="h-4 w-4" />
          {t('common.back')}
        </Button>
      </div>
    );
  }

  if (alreadyTaken && !reviewMode) {
    return (
      <div className="flex min-h-[60vh] flex-col items-center justify-center gap-4 px-4" dir={direction}>
        <div className="flex h-16 w-16 items-center justify-center rounded-full bg-amber-100 dark:bg-white/15 dark:border dark:border-border">
          <CheckCircle2 className="h-8 w-8 text-amber-600 dark:text-foreground" />
        </div>
        <p className="text-lg font-semibold text-foreground">{t('quiz.quizCompleted')}</p>
        <p className="text-sm text-muted-foreground">{t('quiz.quizCompleted')}</p>
        <Button
          onClick={onBack}
          variant="outline"
          className="gap-2 border-sky-300 dark:border-border text-sky-800 dark:text-foreground hover:bg-sky-50 dark:hover:bg-sky-900/20"
        >
          <ChevronRight className="h-4 w-4" />
          {t('common.returnToApp')}
        </Button>
      </div>
    );
  }

  // -------------------------------------------------------
  // Quiz not started yet (scheduled in the future)
  // Show countdown + info instead of allowing quiz-taking
  // -------------------------------------------------------
  if (quiz && quiz.scheduled_date && quiz.scheduled_time && !reviewMode) {
    try {
      const [y, m, d] = quiz.scheduled_date.split('-').map(Number);
      const [h, min] = quiz.scheduled_time.split(':').map(Number);
      const startDateTime = new Date(y, m - 1, d, h, min, 0, 0);
      if (!isNaN(startDateTime.getTime()) && startDateTime.getTime() > Date.now()) {
        return <QuizNotStartedScreen quiz={quiz} startTime={startDateTime} onBack={onBack} direction={direction} />;
      }
    } catch {
      // If parsing fails, allow normal flow
    }
  }

  // -------------------------------------------------------
  // Results screen
  // show_results: controls whether score is shown after quiz
  // show_review: controls whether questions+answers review is shown
  // -------------------------------------------------------
  if (showResults) {
    const finalScore = userAnswers.filter((a) => a.isCorrect).length;
    const percentage = totalQuestions > 0 ? Math.round((finalScore / totalQuestions) * 100) : 0;
    // v63: pass_threshold — if set, compute pass/fail status
    const passThreshold = quiz?.pass_threshold;
    const hasPassThreshold = passThreshold != null && passThreshold > 0;
    const hasPassed = hasPassThreshold ? percentage >= (passThreshold as number) : null;
    const scoreColor =
      hasPassed === false
        ? 'text-rose-600 dark:text-rose-300'
        : percentage >= 80
        ? 'text-sky-800 dark:text-foreground'
        : percentage >= 60
          ? 'text-amber-600 dark:text-foreground'
          : 'text-rose-600 dark:text-rose-300';
    const scoreBg =
      hasPassed === false
        ? 'bg-rose-100 dark:bg-rose-500/15'
        : percentage >= 80
        ? 'bg-sky-100 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm'
        : percentage >= 60
          ? 'bg-amber-100 dark:bg-amber-500/15'
          : 'bg-rose-100 dark:bg-rose-500/15';
    const scoreRing =
      hasPassed === false
        ? 'ring-rose-200 dark:ring-rose-800'
        : percentage >= 80
        ? 'ring-sky-200 dark:ring-sky-800'
        : percentage >= 60
          ? 'ring-amber-200 dark:ring-amber-800'
          : 'ring-rose-200 dark:ring-rose-800';

    // ─── show_results === false: no score shown, just completion message ───
    if (quiz?.show_results === false) {
      return (
        <motion.div
          initial="hidden"
          animate="visible"
          variants={staggerContainer}
          className="mx-auto max-w-2xl space-y-4 sm:space-y-6 p-3 sm:p-8"
          dir={direction}
        >
          <motion.div variants={fadeInUp} className="flex flex-col items-center gap-4">
            <motion.div
              initial={{ scale: 0 }}
              animate={{ scale: 1 }}
              transition={{ type: 'spring', stiffness: 300, damping: 20, delay: 0.2 }}
              className="flex h-24 w-24 sm:h-32 sm:w-32 items-center justify-center rounded-full bg-sky-100 dark:bg-white/15 dark:border dark:border-border ring-8 ring-sky-200 dark:ring-sky-800 shadow-lg dark:ring-white/10"
            >
              <CheckCircle2 className="h-12 w-12 text-sky-700 dark:text-foreground" />
            </motion.div>

            <motion.div variants={fadeInUp} className="text-center">
              <h2 className="text-2xl font-bold text-foreground">{t('quiz.quizCompleted')}</h2>
              <p className="text-muted-foreground mt-1">{quiz?.title}</p>
            </motion.div>

            <motion.div variants={fadeInUp} className="text-center mt-2">
              <p className="text-sm text-muted-foreground max-w-sm">{t('quiz.noResultsDesc')}</p>
            </motion.div>
          </motion.div>

          <motion.div variants={fadeInUp} className="flex flex-col gap-3 sm:flex-row sm:justify-center">
            {!reviewMode && (
              <Button
                onClick={handleRetry}
                variant="outline"
                className="gap-2 border-teal-300 dark:border-border text-teal-700 dark:text-foreground hover:bg-teal-50 dark:hover:bg-teal-900/20"
                style={{ display: quiz?.allow_retake ? undefined : 'none' }}
              >
                <RotateCcw className="h-4 w-4" />
                {t('quiz.retake')}
              </Button>
            )}
            <Button
              onClick={onBack}
              className="gap-2 bg-sky-700 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-white hover:bg-sky-800 dark:hover:bg-sky-500 dark:bg-sky-700 dark:text-white"
            >
              <ChevronRight className="h-4 w-4" />
              {reviewMode ? t('common.back') : t('common.returnToApp')}
            </Button>
          </motion.div>
        </motion.div>
      );
    }

    // ─── show_review === false: show only score, no review ───
    if (quiz?.show_review === false) {
      return (
        <motion.div
          initial="hidden"
          animate="visible"
          variants={staggerContainer}
          className="mx-auto max-w-2xl space-y-4 sm:space-y-6 p-3 sm:p-8"
          dir={direction}
        >
          {/* Score display */}
          <motion.div variants={fadeInUp} className="flex flex-col items-center gap-4">
            <motion.div
              initial={{ scale: 0 }}
              animate={{ scale: 1 }}
              transition={{ type: 'spring', stiffness: 300, damping: 20, delay: 0.2 }}
              className={`flex h-24 w-24 sm:h-32 sm:w-32 items-center justify-center rounded-full ${scoreBg} ring-8 ${scoreRing} shadow-lg`}
            >
              <div className="text-center">
                <Trophy className={`mx-auto h-8 w-8 ${scoreColor} mb-1`} />
                <span className={`text-2xl sm:text-3xl font-bold ${scoreColor}`}>{percentage}%</span>
              </div>
            </motion.div>

            <motion.div variants={fadeInUp} className="text-center">
              <h2 className="text-2xl font-bold text-foreground">{t('quiz.scoreOnly')}</h2>
              <p className="text-muted-foreground mt-1">{quiz?.title}</p>
            </motion.div>

            <motion.div
              variants={fadeInUp}
              className={`rounded-2xl border-2 px-8 py-4 ${scoreBg} ${scoreRing.replace('ring', 'border')}`}
            >
              <span className={`text-4xl font-bold ${scoreColor}`}>
                {finalScore}
              </span>
              <span className="text-xl text-muted-foreground"> / {totalQuestions}</span>
            </motion.div>

            <motion.div variants={fadeInUp} className="text-center mt-2">
              <p className="text-sm text-muted-foreground max-w-sm">{t('quiz.scoreOnlyDesc')}</p>
            </motion.div>
          </motion.div>

          {/* Action buttons — no review button when show_review is false */}
          <motion.div variants={fadeInUp} className="flex flex-col gap-3 sm:flex-row sm:justify-center">
            {!reviewMode && (
              <Button
                onClick={handleRetry}
                variant="outline"
                className="gap-2 border-teal-300 dark:border-border text-teal-700 dark:text-foreground hover:bg-teal-50 dark:hover:bg-teal-900/20"
                style={{ display: quiz?.allow_retake ? undefined : 'none' }}
              >
                <RotateCcw className="h-4 w-4" />
                {t('quiz.retake')}
              </Button>
            )}
            <Button
              onClick={onBack}
              className="gap-2 bg-sky-700 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-white hover:bg-sky-800 dark:hover:bg-sky-500 dark:bg-sky-700 dark:text-white"
            >
              <ChevronRight className="h-4 w-4" />
              {reviewMode ? t('common.back') : t('common.returnToApp')}
            </Button>
          </motion.div>
        </motion.div>
      );
    }

    // ─── show_results !== false && show_review !== false: full results with review ───
    return (
      <motion.div
        initial="hidden"
        animate="visible"
        variants={staggerContainer}
        className="mx-auto max-w-2xl space-y-4 sm:space-y-6 p-3 sm:p-8"
        dir={direction}
      >
        {/* Score display */}
        <motion.div variants={fadeInUp} className="flex flex-col items-center gap-4">
          <motion.div
            initial={{ scale: 0 }}
            animate={{ scale: 1 }}
            transition={{ type: 'spring', stiffness: 300, damping: 20, delay: 0.2 }}
            className={`flex h-24 w-24 sm:h-32 sm:w-32 items-center justify-center rounded-full ${scoreBg} ring-8 ${scoreRing} shadow-lg`}
          >
            <div className="text-center">
              <Trophy className={`mx-auto h-8 w-8 ${scoreColor} mb-1`} />
              <span className={`text-2xl sm:text-3xl font-bold ${scoreColor}`}>{percentage}%</span>
            </div>
          </motion.div>

          <motion.div variants={fadeInUp} className="text-center">
            <h2 className="text-2xl font-bold text-foreground">{t('quiz.quizResults')}</h2>
            <p className="text-muted-foreground mt-1">{quiz?.title}</p>
          </motion.div>

          <motion.div
            variants={fadeInUp}
            className={`rounded-2xl border-2 px-8 py-4 ${scoreBg} ${scoreRing.replace('ring', 'border')}`}
          >
            <span className={`text-4xl font-bold ${scoreColor}`}>
              {finalScore}
            </span>
            <span className="text-xl text-muted-foreground"> / {totalQuestions}</span>
          </motion.div>
        </motion.div>

        {/* Action buttons */}
        <motion.div variants={fadeInUp} className="flex flex-col gap-3 sm:flex-row sm:justify-center">
          {!showReview && (
          <Button
            onClick={() => setShowReview(true)}
            variant="outline"
            className="gap-2 border-sky-300 dark:border-border text-sky-800 dark:text-foreground hover:bg-sky-50 dark:hover:bg-sky-900/20"
          >
            <Eye className="h-4 w-4" />
            {t('quiz.reviewMode')}
          </Button>
          )}
          {!reviewMode && (
          <Button
            onClick={handleRetry}
            variant="outline"
            className="gap-2 border-teal-300 dark:border-border text-teal-700 dark:text-foreground hover:bg-teal-50 dark:hover:bg-teal-900/20"
            style={{ display: quiz?.allow_retake ? undefined : 'none' }}
          >
            <RotateCcw className="h-4 w-4" />
            {t('quiz.retake')}
          </Button>
          )}
          <Button
            onClick={onBack}
            className="gap-2 bg-sky-700 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-white hover:bg-sky-800 dark:hover:bg-sky-500 dark:bg-sky-700 dark:text-white"
          >
            <ChevronRight className="h-4 w-4" />
            {reviewMode ? t('common.back') : t('common.returnToApp')}
          </Button>
        </motion.div>

        {/* Review section */}
        <AnimatePresence>
          {showReview && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              transition={{ duration: 0.3 }}
              className="space-y-4 overflow-hidden"
            >
              <div className="border-t pt-4">
                {/* v135i: review header with optional "wrong answers only" filter */}
                <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-lg font-semibold text-foreground flex items-center gap-2">
                    <Eye className="h-5 w-5 text-sky-700 dark:text-foreground" />
                    {t('quiz.reviewMode')}
                  </h3>
                  {wrongAnswerCount > 0 && (
                    <Button
                      onClick={() => setShowWrongOnly(v => !v)}
                      variant="outline"
                      size="sm"
                      aria-pressed={showWrongOnly}
                      className={`gap-1.5 h-8 text-xs ${
                        showWrongOnly
                          ? 'border-rose-300 dark:border-rose-500/30 text-rose-700 dark:text-rose-300 bg-rose-50 dark:bg-rose-500/15 hover:bg-rose-100 dark:hover:bg-rose-900/25'
                          : 'border-border text-muted-foreground hover:bg-muted/40'
                      }`}
                    >
                      <ListFilter className="h-3.5 w-3.5" />
                      {showWrongOnly ? t('quiz.allQuestions') : t('quiz.wrongOnly')}
                      <span className="ms-0.5 rounded-full bg-rose-100 dark:bg-rose-500/15 text-rose-700 dark:text-rose-300 px-1.5 text-[10px] font-bold tabular-nums">
                        {wrongAnswerCount}
                      </span>
                    </Button>
                  )}
                </div>
                {quiz?.questions?.map((q, idx) => {
                  const ans = userAnswers.find((a) => a.questionIndex === idx);
                  // v135i: when showWrongOnly is on, hide correctly-answered & unanswered questions
                  if (showWrongOnly && !(ans && !ans.isCorrect)) return null;
                  return (
                    <ReviewQuestionCard
                      key={idx}
                      question={q}
                      index={idx}
                      userAnswer={ans || null}
                    />
                  );
                })}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </motion.div>
    );
  }

  // -------------------------------------------------------
  // Review-only mode (no saved score)
  // When reviewMode is true but there's no saved score (e.g., AI-generated
  // quiz from a summary that hasn't been attempted yet), show the questions
  // with their correct answers instead of starting a new quiz attempt.
  // This is the fix for the "review button opens a new quiz" bug.
  // -------------------------------------------------------
  if (reviewMode && !showResults && quiz) {
    return (
      <motion.div
        initial="hidden"
        animate="visible"
        variants={staggerContainer}
        className="mx-auto max-w-2xl space-y-4 sm:space-y-6 p-3 sm:p-8"
        dir={direction}
      >
        {/* Header */}
        <motion.div variants={fadeInUp} className="flex flex-col items-center gap-4">
          <motion.div
            initial={{ scale: 0 }}
            animate={{ scale: 1 }}
            transition={{ type: 'spring', stiffness: 300, damping: 20, delay: 0.2 }}
            className="flex h-24 w-24 sm:h-32 sm:w-32 items-center justify-center rounded-full bg-sky-100 dark:bg-white/15 dark:border dark:border-border ring-8 ring-sky-200 dark:ring-sky-800 shadow-lg dark:ring-white/10"
          >
            <Eye className="h-12 w-12 text-sky-700 dark:text-foreground" />
          </motion.div>

          <motion.div variants={fadeInUp} className="text-center">
            <h2 className="text-2xl font-bold text-foreground">{t('quiz.reviewMode')}</h2>
            <p className="text-muted-foreground mt-1">{quiz.title}</p>
          </motion.div>

          <motion.div variants={fadeInUp} className="text-center mt-2">
            <p className="text-sm text-muted-foreground max-w-sm">
              {totalQuestions} {t('quiz.question')}
            </p>
          </motion.div>
        </motion.div>

        {/* Questions with correct answers */}
        <div className="border-t pt-4">
          <h3 className="text-lg font-semibold text-foreground mb-4 flex items-center gap-2">
            <Eye className="h-5 w-5 text-sky-700 dark:text-foreground" />
            {t('quiz.reviewMode')}
          </h3>
          {quiz.questions?.map((q, idx) => (
            <ReviewQuestionCard
              key={idx}
              question={q}
              index={idx}
              userAnswer={null}
            />
          ))}
        </div>

        {/* Back button */}
        <motion.div variants={fadeInUp} className="flex justify-center">
          <Button
            onClick={onBack}
            className="gap-2 bg-sky-700 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-white hover:bg-sky-800 dark:hover:bg-sky-500 dark:bg-sky-700 dark:text-white"
          >
            <ChevronRight className="h-4 w-4" />
            {t('common.back')}
          </Button>
        </motion.div>
      </motion.div>
    );
  }

  // -------------------------------------------------------
  // Quiz taking screen
  // -------------------------------------------------------
  return (
    <motion.div
      initial="hidden"
      animate="visible"
      variants={staggerContainer}
      className="mx-auto max-w-2xl space-y-4 sm:space-y-6 p-3 sm:p-6"
      dir={direction}
    >
      {/* Header */}
      <motion.div variants={fadeInUp} className="space-y-3">
        <div className="flex items-center gap-3">
          <button
            onClick={onBack}
            className="flex h-9 w-9 items-center justify-center rounded-lg border border-sky-200 dark:border-border text-sky-800 dark:text-foreground hover:bg-sky-50 dark:hover:bg-sky-900/20 transition-colors"
          >
            <ChevronRight className="h-5 w-5" />
          </button>
          <div className="min-w-0 flex-1">
            {loading ? (
              <>
                <div className="h-5 w-32 animate-pulse rounded bg-sky-100 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm" />
                <div className="mt-1.5 h-3 w-20 animate-pulse rounded bg-sky-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm" />
              </>
            ) : (
              <>
                <h2 className="text-lg font-bold text-foreground truncate">{quiz?.title}</h2>
                <p className="text-xs text-muted-foreground">
                  {pagedPerPage > 0 ? t('quiz.pagedHeader', { page: pagedPage + 1, pages: Math.ceil(totalQuestions / pagedPerPage), total: totalQuestions }) : t('quiz.questionOf', { current: currentIdx + 1, total: totalQuestions })}
                </p>
              </>
            )}
          </div>
          {/* Timer display */}
          {timeLeft !== null && !showResults && (
            <div className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-bold tabular-nums transition-all ${
              timerWarning
                ? 'bg-rose-100 dark:bg-rose-500/15 text-rose-700 dark:text-rose-300 animate-pulse'
                : timeLeft <= 300
                  ? 'bg-amber-100 dark:bg-amber-500/15 text-amber-700 dark:text-foreground'
                  : 'bg-sky-100 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-sky-800 dark:text-foreground'
            }`}>
              <Clock className="h-4 w-4" />
              {Math.floor(timeLeft / 60).toString().padStart(2, '0')}:{(timeLeft % 60).toString().padStart(2, '0')}
            </div>
          )}
        </div>

        {/* Progress bar */}
        <div className="space-y-1.5">
          <Progress value={pagedPerPage > 0 ? ((pagedPage + 1) / Math.ceil(totalQuestions / pagedPerPage)) * 100 : progressPct} className="h-2.5 bg-sky-100 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm [&>div]:bg-sky-700 dark:[&>div]:bg-sky-500" />
          <div className="flex justify-between text-xs text-muted-foreground">
            {pagedPerPage > 0 ? (
              <>
                <span>{t('quiz.pagedPage', { page: pagedPage + 1, pages: Math.ceil(totalQuestions / pagedPerPage) })}</span>
                <span>{t('quiz.navigatorCounts', { answered: Object.values(pagedAnswers).filter((a) => !(a === '' || (typeof a === 'object' && Object.keys(a).length === 0))).length, total: totalQuestions })}</span>
              </>
            ) : (
              <>
                <span>{currentIdx + 1}</span>
                <span>{totalQuestions}</span>
              </>
            )}
          </div>
        </div>

        {/* v135i: student-side toggle to hide/show correctness feedback during the quiz.
            Only meaningful when the teacher has enabled show_results. */}
        {quiz?.show_results !== false && (
          <div className="flex justify-end">
            <Button
              onClick={() => setShowCorrectnessDuringQuiz(v => !v)}
              variant="outline"
              size="sm"
              aria-pressed={showCorrectnessDuringQuiz}
              className={`gap-1.5 h-8 text-xs ${
                showCorrectnessDuringQuiz
                  ? 'border-sky-300 dark:border-border text-sky-800 dark:text-foreground bg-sky-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm hover:bg-sky-100 dark:hover:bg-sky-900/25'
                  : 'border-border text-muted-foreground hover:bg-muted/40'
              }`}
            >
              {showCorrectnessDuringQuiz
                ? <Eye className="h-3.5 w-3.5" />
                : <EyeOff className="h-3.5 w-3.5" />}
              {showCorrectnessDuringQuiz
                ? t('quiz.hideCorrectness')
                : t('quiz.showCorrectness')}
            </Button>
          </div>
        )}

        {/* Progress restored indicator + answered count */}
        <AnimatePresence>
          {progressRestored && (
            <motion.div
              initial={{ opacity: 0, y: -8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              className="flex items-center gap-2 rounded-lg bg-emerald-50 dark:bg-emerald-500/15 border border-emerald-200 dark:border-emerald-500/30 dark:border-emerald-500/30 px-3 py-2 text-xs text-emerald-700 dark:text-foreground"
            >
              <Save className="h-3.5 w-3.5" />
              <span>{t('quiz.progressSaved')} — {userAnswers.length}/{totalQuestions}</span>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Auto-save indicator */}
        {userAnswers.length > 0 && !progressRestored && (
          <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
            <Save className="h-3 w-3" />
            <span>{t('quiz.autoSaved')} {userAnswers.length}/{totalQuestions}</span>
          </div>
        )}
      </motion.div>

      {/* Question card */}
      <AnimatePresence mode="wait">
        <motion.div
          key={loading ? 'loading' : currentIdx}
          variants={pageVariants}
          initial="hidden"
          animate="visible"
          exit="exit"
        >
          {loading ? (
            <Card className="border-sky-200 dark:border-border bg-white dark:bg-none dark:bg-card shadow-sm">
              <CardContent className="p-4 sm:p-6 space-y-4 sm:space-y-5">
                <MascotLoader kind="book" size={96} label={`${t('common.loading')}...`} />
                <div className="space-y-3">
                  <div className="h-5 w-28 animate-pulse rounded bg-sky-100 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm" />
                  <div className="h-4 w-full animate-pulse rounded bg-sky-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm" />
                  <div className="h-4 w-3/4 animate-pulse rounded bg-sky-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm" />
                </div>
                <div className="space-y-3 pt-2">
                  <div className="h-12 w-full animate-pulse rounded-xl bg-sky-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm" />
                  <div className="h-12 w-full animate-pulse rounded-xl bg-sky-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm" />
                  <div className="h-12 w-full animate-pulse rounded-xl bg-sky-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm" />
                </div>
              </CardContent>
            </Card>
          ) : pagedPerPage > 0 ? (
            <QuizPagedBody
              quiz={quiz!}
              order={pagedOrder}
              perPage={pagedPerPage}
              page={pagedPage}
              setPage={setPagedPage}
              answers={pagedAnswers}
              setAnswers={setPagedAnswers}
              onSubmit={submitPaged}
              submitting={gradingPaged}
            />
          ) : currentQuestion ? (
            <Card className="border-sky-200 dark:border-border bg-white dark:bg-none dark:bg-card shadow-sm">
              <CardContent className="p-4 sm:p-6 space-y-4 sm:space-y-5">
                {/* Type badge + question */}
                <div className="space-y-3">
                  <Badge
                    variant="outline"
                    className="gap-1.5 border-sky-300 dark:border-border bg-sky-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-sky-800 dark:text-foreground text-xs"
                  >
                    {typeIcons[currentQuestion.type]}
                    {typeLabels[currentQuestion.type]}
                  </Badge>
                  <h3 className="text-base font-semibold text-foreground leading-relaxed" dir={questionDir(currentQuestion)}>
                    {currentQuestion.question}
                  </h3>
                </div>

                {/* Question type content */}
                {currentQuestion.type === 'mcq' && (
                  <MCQQuestion
                    question={currentQuestion}
                    answered={answered}
                    isCorrect={isCorrect}
                    selectedOption={selectedOption}
                    onAnswer={handleMCQAnswer}
                    showCorrectness={effectiveShowCorrectness}
                  />
                )}

                {currentQuestion.type === 'boolean' && (
                  <BooleanQuestion
                    question={currentQuestion}
                    answered={answered}
                    isCorrect={isCorrect}
                    selectedOption={selectedOption}
                    onAnswer={handleBooleanAnswer}
                    showCorrectness={effectiveShowCorrectness}
                  />
                )}

                {currentQuestion.type === 'completion' && (
                  <CompletionQuestion
                    question={currentQuestion}
                    answered={answered}
                    isCorrect={isCorrect}
                    inputValue={completionInput}
                    onInputChange={setCompletionInput}
                    onCheck={handleCompletionCheck}
                    evaluating={evaluatingCompletion}
                  />
                )}

                {currentQuestion.type === 'matching' && (
                  <MatchingQuestion
                    question={currentQuestion}
                    answered={answered}
                    isCorrect={isCorrect}
                    matchedPairs={matchedPairs}
                    selectedKey={selectedKey}
                    selectedValue={selectedValue}
                    onSelect={handleMatchingSelect}
                    onRemovePair={removeMatchedPair}
                    onCheck={handleMatchingCheck}
                    feedback={matchingFeedback}
                  />
                )}

                {/* Feedback indicator — only show during quiz if effective correctness display is on (v135i) */}
                {answered && effectiveShowCorrectness && (
                  <>
                    <motion.div
                      initial={{ opacity: 0, y: 8 }}
                      animate={{ opacity: 1, y: 0 }}
                      className={`flex items-center gap-2 rounded-lg p-3 ${
                        isCorrect
                          ? 'bg-sky-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-sky-800 dark:text-foreground'
                          : 'bg-rose-50 dark:bg-rose-500/15 text-rose-700 dark:text-rose-300'
                      }`}
                    >
                      {isCorrect ? (
                        <>
                          <CheckCircle2 className="h-5 w-5 shrink-0" />
                          <span className="text-sm font-medium">{t('quiz.correct')}!</span>
                        </>
                      ) : (
                        <>
                          <XCircle className="h-5 w-5 shrink-0" />
                          <span className="text-sm font-medium">{t('quiz.incorrect')}</span>
                          {currentQuestion.type === 'matching' && currentQuestion.pairs ? (
                            <span className="block text-sm text-rose-600 mt-1 dark:text-rose-300" dir={questionDir(currentQuestion)}>
                              {t('quiz.correctAnswer')}: {currentQuestion.pairs.map(p => `${p.key} ↔ ${p.value}`).join(' , ')}
                            </span>
                          ) : currentQuestion.correctAnswer ? (
                            <span className="block text-sm text-rose-600 mt-1 dark:text-rose-300" dir={questionDir(currentQuestion)}>
                              {t('quiz.correctAnswer')}: {currentQuestion.correctAnswer}
                            </span>
                          ) : null}
                        </>
                      )}
                    </motion.div>
                  </>
                )}

                {/* Navigation buttons */}
                <div className="flex flex-wrap items-center gap-2">
                  {/* Previous button — RTL: ChevronRight points to the start */}
                  {currentIdx > 0 && (
                    <Button
                      onClick={() => {
                        // Save current answer before navigating back
                        if (answered && currentQuestion) {
                          const prevOriginalIdx = shuffledOrder.length > 0 ? shuffledOrder[currentIdx] : currentIdx;
                          const alreadySaved = userAnswers.find(a => a.questionIndex === prevOriginalIdx);
                          if (!alreadySaved) {
                            let answerValue: string | Record<string, string> = '';
                            if (currentQuestion.type === 'matching') answerValue = matchedPairs;
                            else if (currentQuestion.type === 'completion') answerValue = completionInput.trim();
                            else answerValue = selectedOption || '';
                            setUserAnswers(prev => [...prev.filter(a => a.questionIndex !== prevOriginalIdx), {
                              questionIndex: prevOriginalIdx,
                              type: currentQuestion.type,
                              answer: answerValue,
                              isCorrect,
                            }]);
                          }
                        }
                        setCurrentIdx(prev => prev - 1);
                      }}
                      variant="outline"
                      className="gap-1.5 border-sky-300 dark:border-border text-sky-800 dark:text-foreground hover:bg-sky-50 dark:hover:bg-sky-900/20 text-xs sm:text-sm"
                    >
                      <ChevronRight className="h-4 w-4" />
                      <span className="hidden sm:inline">{t('quiz.previousQuestion')}</span>
                      <span className="sm:hidden">{t('common.previous')}</span>
                    </Button>
                  )}

                  {/* Change answer button (Feature 7) */}
                  {answered && (
                    <Button
                      onClick={handleChangeAnswer}
                      variant="outline"
                      className="gap-1.5 border-amber-300 dark:border-amber-500/30 text-amber-700 dark:text-foreground hover:bg-amber-50 dark:hover:bg-amber-900/20 text-xs sm:text-sm"
                    >
                      <PenLine className="h-4 w-4" />
                      <span className="hidden sm:inline">{t('quiz.chooseAnswer')}</span>
                      <span className="sm:hidden">{t('common.edit')}</span>
                    </Button>
                  )}

                  {/* Next / Finish button */}
                  {answered && (
                    <motion.div
                      initial={{ opacity: 0, y: 8 }}
                      animate={{ opacity: 1, y: 0 }}
                      className="me-auto"
                    >
                      <Button
                        onClick={handleNext}
                        className="gap-1.5 bg-sky-700 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-white hover:bg-sky-800 dark:hover:bg-sky-500 text-xs sm:text-sm dark:bg-sky-700 dark:text-white"
                      >
                        {currentIdx < totalQuestions - 1 ? (
                          <>
                            <span className="hidden sm:inline">{t('quiz.nextQuestion')}</span>
                            <span className="sm:hidden">{t('common.next')}</span>
                            <ArrowRight className="h-4 w-4" />
                          </>
                        ) : (
                          <>
                            {t('quiz.submitQuiz')}
                            <Trophy className="h-4 w-4" />
                          </>
                        )}
                      </Button>
                    </motion.div>
                  )}
                </div>
              </CardContent>
            </Card>
          ) : null}
        </motion.div>
      </AnimatePresence>
    </motion.div>
  );
}

// =====================================================
// Sub-components for question types
// =====================================================

// -------------------------------------------------------
// MCQ Question
// -------------------------------------------------------
interface MCQQuestionProps {
  question: QuizQuestion;
  answered: boolean;
  isCorrect: boolean;
  selectedOption: string | null;
  onAnswer: (option: string) => void;
  showCorrectness: boolean;
}

function MCQQuestion({ question, answered, isCorrect, selectedOption, onAnswer, showCorrectness }: MCQQuestionProps) {
  const { t, locale } = useTranslations();
  if (!question.options) return null;

  // v135g: directionality follows the question's own language, not the app locale.
  const qDir = questionDir(question);

  // Arabic alphabetical letters: أ, ب, ج, د, هـ, و, ز, ح, ط, ي, ك, ل, م, ن, س, ع, ف, ص, ق, ر, ش, ت, ث, خ, ذ, ض, ظ, غ
  const arabicLetters = ['أ','ب','ج','د','هـ','و','ز','ح','ط','ي','ك','ل','م','ن','س','ع','ف','ص','ق','ر','ش','ت','ث','خ','ذ','ض','ظ','غ'];
  const getOptionLabel = (idx: number) => {
    if (locale === 'ar') return arabicLetters[idx] || String(idx + 1);
    return String.fromCharCode(65 + idx); // A, B, C, D...
  };

  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
      {question.options.map((option, idx) => {
        const isSelected = selectedOption === option;
        const isCorrectOption = option === question.correctAnswer;

        let btnClass =
          'rounded-xl border-2 p-3 sm:p-4 text-sm font-medium transition-all text-end flex items-center gap-3';

        if (answered) {
          if (showCorrectness) {
            // Show correct/incorrect colors
            if (isCorrectOption) {
              btnClass += ' border-sky-600 bg-sky-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-sky-800 dark:text-foreground';
            } else if (isSelected && !isCorrect) {
              btnClass += ' border-rose-500 bg-rose-50 dark:bg-rose-500/15 text-rose-700 dark:text-rose-300';
            } else {
              btnClass += ' border-border bg-muted/30 text-muted-foreground';
            }
          } else {
            // Hide correctness — just show selected state
            if (isSelected) {
              btnClass += ' border-teal-500 bg-teal-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-teal-700 dark:text-foreground';
            } else {
              btnClass += ' border-border bg-muted/30 text-muted-foreground';
            }
          }
        } else {
          btnClass +=
            ' border-sky-200 dark:border-border bg-white dark:bg-none dark:bg-card text-foreground hover:border-sky-400 dark:hover:border-sky-600 hover:bg-sky-50/50 dark:hover:bg-sky-900/20 cursor-pointer';
        }

        return (
          <motion.button
            key={idx}
            whileHover={!answered ? { scale: 1.02 } : undefined}
            whileTap={!answered ? { scale: 0.98 } : undefined}
            onClick={() => onAnswer(option)}
            disabled={answered}
            className={btnClass}
          >
            {/* Option letter */}
            <span
              className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
                showCorrectness && answered && isCorrectOption
                  ? 'bg-sky-700 text-white dark:bg-sky-700 dark:text-white'
                  : showCorrectness && answered && isSelected && !isCorrect
                    ? 'bg-rose-600 text-white dark:bg-rose-500/20 dark:backdrop-blur-md dark:border dark:border-rose-500/30 dark:text-rose-300'
                    : answered && isSelected
                      ? 'bg-teal-600 text-white dark:bg-sky-700 dark:text-white'
                      : 'bg-sky-100 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-sky-800 dark:text-white'
              }`}
            >
              {getOptionLabel(idx)}
            </span>

            <span className="flex-1" dir={qDir}>{option}</span>

            {/* Feedback icon — only when showing correctness */}
            {showCorrectness && answered && isCorrectOption && (
              <CheckCircle2 className="h-5 w-5 shrink-0 text-sky-700 dark:text-foreground" />
            )}
            {showCorrectness && answered && isSelected && !isCorrect && (
              <XCircle className="h-5 w-5 shrink-0 text-rose-600 dark:text-rose-300" />
            )}
          </motion.button>
        );
      })}
    </div>
  );
}

// -------------------------------------------------------
// Boolean Question
// -------------------------------------------------------
interface BooleanQuestionProps {
  question: QuizQuestion;
  answered: boolean;
  isCorrect: boolean;
  selectedOption: string | null;
  onAnswer: (answer: string) => void;
  showCorrectness: boolean;
}

function BooleanQuestion({
  question,
  answered,
  isCorrect,
  selectedOption,
  onAnswer,
  showCorrectness,
}: BooleanQuestionProps) {
  const { t } = useTranslations();
  // v135g: directionality follows the question's own language, not the app locale.
  const qDir = questionDir(question);
  // v135e: use the question's own options (language-aware — English quizzes get
  // True/False, Arabic quizzes get صح/خطأ) instead of hardcoded Arabic values.
  const TRUE_VALUES = ['صح', 'true', 't', 'yes', 'نعم', '1'];
  const isTrueVal = (v: string) => TRUE_VALUES.includes(String(v).trim().toLowerCase());

  let options: Array<{ label: string; value: string; icon: ReactElement }>;
  if (question.options && question.options.length === 2) {
    const [a, b] = question.options.map(String);
    const aIsTrue = isTrueVal(a);
    options = [
      { label: a, value: a, icon: aIsTrue ? <CheckCircle2 className="h-5 w-5" /> : <XCircle className="h-5 w-5" /> },
      { label: b, value: b, icon: aIsTrue ? <XCircle className="h-5 w-5" /> : <CheckCircle2 className="h-5 w-5" /> },
    ];
  } else {
    options = [
      { label: t('quiz.trueValue'), value: 'صح', icon: <CheckCircle2 className="h-5 w-5" /> },
      { label: t('quiz.falseValue'), value: 'خطأ', icon: <XCircle className="h-5 w-5" /> },
    ];
  }

  return (
    <div className="grid grid-cols-2 gap-4">
      {options.map((opt) => {
        const isSelected = selectedOption === opt.value;
        // v135e: case-insensitive match so "True"/"true" both work
        const isCorrectOption =
          opt.value === question.correctAnswer ||
          String(opt.value).trim().toLowerCase() === String(question.correctAnswer || '').trim().toLowerCase();

        let btnClass =
          'flex flex-col items-center gap-2 rounded-xl border-2 p-4 sm:p-6 text-sm sm:text-base font-bold transition-all';

        if (answered) {
          if (showCorrectness) {
            if (isCorrectOption) {
              btnClass += ' border-sky-600 bg-sky-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-sky-800 dark:text-foreground';
            } else if (isSelected && !isCorrect) {
              btnClass += ' border-rose-500 bg-rose-50 dark:bg-rose-500/15 text-rose-700 dark:text-rose-300';
            } else {
              btnClass += ' border-border bg-muted/30 text-muted-foreground';
            }
          } else {
            if (isSelected) {
              btnClass += ' border-teal-500 bg-teal-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-teal-700 dark:text-foreground';
            } else {
              btnClass += ' border-border bg-muted/30 text-muted-foreground';
            }
          }
        } else {
          btnClass +=
            ' border-sky-200 dark:border-border bg-white dark:bg-none dark:bg-card text-foreground hover:border-sky-400 dark:hover:border-sky-600 hover:bg-sky-50/50 dark:hover:bg-sky-900/20 cursor-pointer';
        }

        return (
          <motion.button
            key={opt.value}
            whileHover={!answered ? { scale: 1.03 } : undefined}
            whileTap={!answered ? { scale: 0.97 } : undefined}
            onClick={() => onAnswer(opt.value)}
            disabled={answered}
            className={btnClass}
            dir={qDir}
          >
            {opt.icon}
            {opt.label}
            {showCorrectness && answered && isCorrectOption && (
              <CheckCircle2 className="h-4 w-4 text-sky-700 dark:text-foreground" />
            )}
            {showCorrectness && answered && isSelected && !isCorrect && (
              <XCircle className="h-4 w-4 text-rose-600 dark:text-rose-300" />
            )}
          </motion.button>
        );
      })}
    </div>
  );
}

// -------------------------------------------------------
// Completion Question
// -------------------------------------------------------
interface CompletionQuestionProps {
  question: QuizQuestion;
  answered: boolean;
  isCorrect: boolean;
  inputValue: string;
  onInputChange: (value: string) => void;
  onCheck: () => void;
  evaluating: boolean;
}

function CompletionQuestion({
  question,
  answered,
  isCorrect,
  inputValue,
  onInputChange,
  onCheck,
  evaluating,
}: CompletionQuestionProps) {
  const { t } = useTranslations();
  // v135g: the answer input follows the question's language (English quiz → LTR input),
  // not the app locale — so an Arabic-locale user typing an English term gets correct alignment.
  const qDir = questionDir(question);
  return (
    <div className="space-y-3">
      <div className="relative">
        <Input
          value={inputValue}
          onChange={(e) => onInputChange(e.target.value)}
          placeholder={t('quiz.typeAnswer')}
          disabled={answered || evaluating}
          className="h-12 text-base border-sky-200 dark:border-border focus:border-sky-600 dark:focus:border-sky-500 focus:ring-sky-600/20"
          dir={qDir}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !answered && !evaluating) {
              onCheck();
            }
          }}
        />
      </div>
      {!answered && (
        <Button
          onClick={onCheck}
          disabled={evaluating || !inputValue.trim()}
          className="gap-2 bg-sky-700 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-white hover:bg-sky-800 dark:hover:bg-sky-500 dark:bg-sky-700 dark:text-white"
        >
          {evaluating ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" />
              {t('common.loading')}...
            </>
          ) : (
            <>
              <CheckCircle2 className="h-4 w-4" />
              {t('quiz.submitQuiz')}
            </>
          )}
        </Button>
      )}
    </div>
  );
}

// -------------------------------------------------------
// Matching Question
// -------------------------------------------------------
interface MatchingQuestionProps {
  question: QuizQuestion;
  answered: boolean;
  isCorrect: boolean;
  matchedPairs: Record<string, string>;
  selectedKey: string | null;
  selectedValue: string | null;
  onSelect: (side: 'key' | 'value', item: string) => void;
  onRemovePair: (key: string) => void;
  onCheck: () => void;
  feedback: 'correct' | 'incorrect' | null;
}

// Pair colors for visual connection
const PAIR_COLORS = [
  { bg: 'bg-sky-100 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm', border: 'border-sky-400 dark:border-border', text: 'text-sky-800 dark:text-foreground', badge: 'bg-sky-600 dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border', ring: 'ring-sky-300 dark:ring-sky-700' },
  { bg: 'bg-teal-100 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm', border: 'border-teal-400 dark:border-border', text: 'text-teal-700 dark:text-foreground', badge: 'bg-teal-500 dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border', ring: 'ring-teal-300 dark:ring-teal-700' },
  { bg: 'bg-amber-100 dark:bg-amber-500/15', border: 'border-amber-400 dark:border-amber-500/30', text: 'text-amber-700 dark:text-foreground', badge: 'bg-amber-500 dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border', ring: 'ring-amber-300 dark:ring-amber-700' },
  { bg: 'bg-rose-100 dark:bg-rose-500/15', border: 'border-rose-400 dark:border-rose-500/30', text: 'text-rose-700 dark:text-rose-300', badge: 'bg-rose-500 dark:bg-rose-500/20 dark:backdrop-blur-md dark:border dark:border-rose-500/30', ring: 'ring-rose-300 dark:ring-rose-700' },
  { bg: 'bg-sky-100 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm', border: 'border-sky-400 dark:border-border', text: 'text-sky-800 dark:text-foreground', badge: 'bg-sky-600 dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border', ring: 'ring-sky-300 dark:ring-sky-700' },
  { bg: 'bg-cyan-100 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm', border: 'border-cyan-400 dark:border-border', text: 'text-cyan-700 dark:text-foreground', badge: 'bg-cyan-500 dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border', ring: 'ring-cyan-300 dark:ring-cyan-700' },
];

function MatchingQuestion({
  question,
  answered,
  isCorrect,
  matchedPairs,
  selectedKey,
  selectedValue,
  onSelect,
  onRemovePair,
  onCheck,
  feedback,
}: MatchingQuestionProps) {
  const { t } = useTranslations();
  // v135g: directionality follows the question's own language, not the app locale.
  const qDir = questionDir(question);
  // Shuffle values so they don't appear in the same order as keys
  // Uses Fisher-Yates shuffle — ensures the order is DIFFERENT from the original
  // Stable while the key is revealed after checking (same values, different pairing).
  const valuesKey = (question.pairs || []).map((p) => p.value).slice().sort().join('\u0001');
  const values = useMemo(() => {
    if (!question.pairs) return [];
    const original = question.pairs.map((p) => p.value);
    if (original.length <= 1) return original;

    // Shuffle until the order is different from the original
    let shuffled: string[];
    let attempts = 0;
    do {
      shuffled = [...original];
      for (let i = shuffled.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
      }
      attempts++;
    } while (
      shuffled.every((v, i) => v === original[i]) && attempts < 10
    );

    return shuffled;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [valuesKey, question.question]);

  if (!question.pairs) return null;

  const keys = question.pairs.map((p) => p.key);

  // Track which values/keys are already matched
  const matchedValuesSet = new Set(Object.values(matchedPairs));
  const matchedKeysSet = new Set(Object.keys(matchedPairs));

  // Get pair number for a key (for numbered badges)
  const getPairNumber = (key: string): number => {
    const keyIndex = keys.indexOf(key);
    return keyIndex + 1;
  };

  // Get color for a matched pair
  const getPairColor = (key: string) => {
    const pairKeys = Object.keys(matchedPairs);
    const idx = pairKeys.indexOf(key);
    return PAIR_COLORS[idx % PAIR_COLORS.length];
  };

  // Get pair number for a value (find which key it's matched to)
  const getValuePairNumber = (value: string): number | null => {
    const entry = Object.entries(matchedPairs).find(([, v]) => v === value);
    if (!entry) return null;
    return getPairNumber(entry[0]);
  };

  const allPairsMatched = Object.keys(matchedPairs).length >= (question.pairs?.length || 0);

  return (
    <div className="space-y-5">
      {/* Instructions */}
      {!answered && (
        <div className="flex items-center gap-2 text-xs text-muted-foreground bg-muted/40 rounded-lg px-3 py-2">
          <ArrowLeftRight className="h-3.5 w-3.5 shrink-0" />
          <span>{t('quiz.matchingLeft')} / {t('quiz.matchingRight')}</span>
        </div>
      )}

      {/* Two columns layout */}
      <div className="grid grid-cols-2 gap-3 sm:gap-5">
        {/* Keys column (القائمة أ) */}
        <div className="space-y-2">
          <div className="flex items-center justify-center gap-1.5 mb-2">
            <div className="h-1.5 w-1.5 rounded-full bg-sky-600 dark:bg-white/10 dark:border dark:border-border" />
            <p className="text-xs font-bold text-sky-800 dark:text-foreground">{t('quiz.matchingLeft')}</p>
          </div>
          {keys.map((key) => {
            const isMatched = matchedKeysSet.has(key);
            const isSelected = selectedKey === key;
            const pairNum = getPairNumber(key);
            const color = isMatched ? getPairColor(key) : null;

            let btnClass =
              'w-full rounded-xl border-2 p-2.5 sm:p-3 text-sm font-medium transition-all text-center relative';

            if (answered) {
              const correctValue = question.pairs?.find((p) => p.key === key)?.value;
              const userValue = matchedPairs[key];
              const isPairCorrect = userValue === correctValue;
              if (isPairCorrect) {
                btnClass += ' border-sky-600 bg-sky-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-sky-800 dark:text-foreground';
              } else {
                btnClass += ' border-rose-500 bg-rose-50 dark:bg-rose-500/15 text-rose-700 dark:text-rose-300';
              }
            } else if (isMatched && color) {
              btnClass += ` ${color.border} ${color.bg} ${color.text}`;
            } else if (isSelected) {
              btnClass += ' border-sky-600 bg-sky-100 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-sky-800 dark:text-foreground ring-2 ring-sky-300 dark:ring-sky-700';
            } else {
              btnClass +=
                ' border-sky-200 dark:border-border bg-white dark:bg-none dark:bg-card text-foreground hover:border-sky-400 dark:hover:border-sky-600 hover:bg-sky-50/50 dark:hover:bg-sky-900/20 cursor-pointer';
            }

            return (
              <motion.button
                key={key}
                whileHover={!answered && !isMatched ? { scale: 1.02 } : undefined}
                whileTap={!answered && !isMatched ? { scale: 0.98 } : undefined}
                onClick={() => onSelect('key', key)}
                disabled={answered}
                className={btnClass}
              >
                {/* Numbered badge */}
                <span className={`absolute -top-1.5 -end-1.5 flex h-5 w-5 items-center justify-center rounded-full text-[10px] font-bold text-white shadow-sm ${
                  answered
                    ? matchedPairs[key] === question.pairs?.find((p) => p.key === key)?.value
                      ? 'bg-sky-600 dark:bg-sky-600'
                      : 'bg-rose-500 dark:bg-rose-500/20 dark:backdrop-blur-md dark:border dark:border-rose-500/30'
                    : isMatched && color
                      ? color.badge
                      : 'bg-sky-400 dark:bg-sky-600'
                }`}>
                  {pairNum}
                </span>
                <span className="block mt-1 leading-relaxed" dir={qDir}>{key}</span>
                {/* Connection indicator when matched */}
                {!answered && isMatched && color && (
                  <span className={`mt-1 inline-flex items-center gap-1 rounded-full ${color.bg} ${color.border} border px-2 py-0.5 text-[10px] ${color.text}`}>
                    <Link2 className="h-2.5 w-2.5" />
                    {matchedPairs[key]}
                    <button
                      onClick={(e) => { e.stopPropagation(); onRemovePair(key); }}
                      className="flex h-3.5 w-3.5 items-center justify-center rounded-full hover:bg-rose-200 dark:hover:bg-rose-900/50 hover:text-rose-600 dark:hover:text-rose-400 transition-colors"
                    >
                      <XCircle className="h-2.5 w-2.5" />
                    </button>
                  </span>
                )}
                {/* Answered: show connection status */}
                {answered && matchedPairs[key] && (
                  <span className={`mt-1 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] ${
                    matchedPairs[key] === question.pairs?.find((p) => p.key === key)?.value
                      ? 'bg-sky-200 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-sky-800 dark:text-foreground'
                      : 'bg-rose-200 dark:bg-rose-500/15 text-rose-700 dark:text-rose-300'
                  }`}>
                    {matchedPairs[key] === question.pairs?.find((p) => p.key === key)?.value
                      ? <CheckCircle2 className="h-2.5 w-2.5" />
                      : <XCircle className="h-2.5 w-2.5" />}
                    {matchedPairs[key]}
                  </span>
                )}
              </motion.button>
            );
          })}
        </div>

        {/* Values column (القائمة ب) */}
        <div className="space-y-2">
          <div className="flex items-center justify-center gap-1.5 mb-2">
            <div className="h-1.5 w-1.5 rounded-full bg-teal-500 dark:bg-white/10 dark:border dark:border-border" />
            <p className="text-xs font-bold text-teal-700 dark:text-foreground">{t('quiz.matchingRight')}</p>
          </div>
          {values.map((value) => {
            const isMatched = matchedValuesSet.has(value);
            const isSelected = selectedValue === value;
            const pairNum = getValuePairNumber(value);
            const matchedKey = Object.entries(matchedPairs).find(([, v]) => v === value)?.[0];
            const color = matchedKey ? getPairColor(matchedKey) : null;

            let btnClass =
              'w-full rounded-xl border-2 p-2.5 sm:p-3 text-sm font-medium transition-all text-center relative';

            if (answered) {
              const correctKey = question.pairs?.find((p) => p.value === value)?.key;
              const userKey = Object.entries(matchedPairs).find(
                ([, v]) => v === value
              )?.[0];
              const isPairCorrect = userKey === correctKey;
              if (isPairCorrect) {
                btnClass += ' border-sky-600 bg-sky-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-sky-800 dark:text-foreground';
              } else {
                btnClass += ' border-rose-500 bg-rose-50 dark:bg-rose-500/15 text-rose-700 dark:text-rose-300';
              }
            } else if (isMatched && color) {
              btnClass += ` ${color.border} ${color.bg} ${color.text}`;
            } else if (isSelected) {
              btnClass += ' border-teal-500 bg-teal-100 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-teal-700 dark:text-foreground ring-2 ring-teal-300 dark:ring-teal-700';
            } else {
              btnClass +=
                ' border-teal-200 dark:border-border bg-white dark:bg-none dark:bg-card text-foreground hover:border-teal-400 dark:hover:border-teal-600 hover:bg-teal-50/50 dark:hover:bg-teal-900/20 cursor-pointer';
            }

            return (
              <motion.button
                key={value}
                whileHover={!answered && !isMatched ? { scale: 1.02 } : undefined}
                whileTap={!answered && !isMatched ? { scale: 0.98 } : undefined}
                onClick={() => onSelect('value', value)}
                disabled={answered}
                className={btnClass}
              >
                {/* Numbered badge showing which pair it's connected to */}
                {pairNum !== null && (
                  <span className={`absolute -top-1.5 -start-1.5 flex h-5 w-5 items-center justify-center rounded-full text-[10px] font-bold text-white shadow-sm ${
                    answered
                      ? (() => {
                          const correctKey = question.pairs?.find((p) => p.value === value)?.key;
                          const userKey = Object.entries(matchedPairs).find(([, v]) => v === value)?.[0];
                          return userKey === correctKey ? 'bg-sky-600 dark:bg-sky-600' : 'bg-rose-500 dark:bg-rose-500/20 dark:backdrop-blur-md dark:border dark:border-rose-500/30';
                        })() : color ? color.badge : 'bg-teal-400' } dark:bg-sky-600`}>
                    {pairNum}
                  </span>
                )}
                <span className="block leading-relaxed" dir={qDir}>{value}</span>
              </motion.button>
            );
          })}
        </div>
      </div>

      {/* Matched pairs summary display */}
      {Object.keys(matchedPairs).length > 0 && (
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <p className="text-xs font-semibold text-muted-foreground">{t('quiz.matchingLeft')} ({Object.keys(matchedPairs).length}/{question.pairs?.length || 0})</p>
            {!answered && allPairsMatched && (
              <span className="text-[10px] font-medium text-sky-700 bg-sky-50 px-2 py-0.5 rounded-full dark:text-foreground dark:bg-sky-500/15 dark:bg-white/10 dark:border dark:border-border">{t('quiz.matchingLeft')} ✓</span>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            {Object.entries(matchedPairs).map(([key, value], idx) => {
              const color = PAIR_COLORS[idx % PAIR_COLORS.length];
              const pairNum = keys.indexOf(key) + 1;
              const isPairCorrect = answered && question.pairs?.find((p) => p.key === key)?.value === value;
              const isPairWrong = answered && question.pairs?.find((p) => p.key === key)?.value !== value;

              return (
                <motion.div
                  key={key}
                  initial={{ opacity: 0, scale: 0.9 }}
                  animate={{ opacity: 1, scale: 1 }}
                  className={`flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium ${
                    isPairCorrect
                      ? 'bg-sky-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm border-sky-300 dark:border-border text-sky-800 dark:text-foreground'
                      : isPairWrong
                        ? 'bg-rose-50 dark:bg-rose-500/15 border-rose-300 dark:border-rose-500/30 text-rose-700 dark:text-rose-300'
                        : `${color.bg} ${color.border} ${color.text}`
                  }`}
                >
                  <span className={`flex h-4 w-4 items-center justify-center rounded-full text-[8px] font-bold text-white ${
                    isPairCorrect ? 'bg-sky-600 dark:bg-sky-600' : isPairWrong ? 'bg-rose-500 dark:bg-rose-500/20 dark:backdrop-blur-md dark:border dark:border-rose-500/30' : color.badge
                  }`}>
                    {pairNum}
                  </span>
                  <span className="truncate max-w-[80px]">{key}</span>
                  <Link2 className="h-3 w-3 shrink-0" />
                  <span className="truncate max-w-[80px]">{value}</span>
                  {!answered && (
                    <button
                      onClick={() => onRemovePair(key)}
                      className="flex h-4 w-4 items-center justify-center rounded-full hover:bg-rose-200 dark:hover:bg-rose-900/50 hover:text-rose-700 dark:hover:text-rose-300 dark:text-foreground transition-colors"
                    >
                      <XCircle className="h-3 w-3" />
                    </button>
                  )}
                  {answered && (isPairCorrect ? <CheckCircle2 className="h-3 w-3 text-sky-600 dark:text-foreground" /> : isPairWrong ? <XCircle className="h-3 w-3 text-rose-500" /> : null)}
                </motion.div>
              );
            })}
          </div>
        </div>
      )}

      {/* Check button - more prominent */}
      {!answered && (
        <Button
          onClick={onCheck}
          disabled={!allPairsMatched}
          className="gap-2 bg-sky-700 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-white hover:bg-sky-800 dark:hover:bg-sky-500 w-full sm:w-auto px-6 py-2.5 text-sm font-semibold dark:bg-sky-700 dark:text-white"
        >
          <ArrowLeftRight className="h-4 w-4" />
          {allPairsMatched ? t('common.confirm') : `${t('quiz.matchingLeft')} (${Object.keys(matchedPairs).length}/${question.pairs?.length || 0})`}
        </Button>
      )}

      {/* Show correct pairs on wrong answer - improved */}
      {answered && !isCorrect && question.pairs && (
        <motion.div
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          className="rounded-xl border border-sky-200 dark:border-border bg-sky-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm p-4"
        >
          <p className="text-xs font-bold text-sky-800 dark:text-foreground mb-3 flex items-center gap-1.5">
            <CheckCircle2 className="h-3.5 w-3.5" />
            {t('quiz.correctAnswer')}:
          </p>
          <div className="space-y-2">
            {question.pairs.map((pair, idx) => (
              <div
                key={pair.key}
                className="flex items-center gap-2 rounded-lg bg-white dark:bg-none dark:bg-card border border-sky-200 dark:border-border px-3 py-2"
              >
                <span className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10px] font-bold text-white ${PAIR_COLORS[idx % PAIR_COLORS.length].badge}`}>
                  {idx + 1}
                </span>
                <span className="text-xs font-medium text-foreground">{pair.key}</span>
                <Link2 className="h-3 w-3 text-sky-600 shrink-0 dark:text-foreground" />
                <span className="text-xs font-medium text-sky-800 dark:text-foreground">{pair.value}</span>
              </div>
            ))}
          </div>
        </motion.div>
      )}
    </div>
  );
}

// -------------------------------------------------------
// Review Question Card
// -------------------------------------------------------
interface ReviewQuestionCardProps {
  question: QuizQuestion;
  index: number;
  userAnswer: UserAnswer | null;
}

function ReviewQuestionCard({ question, index, userAnswer }: ReviewQuestionCardProps) {
  const { t } = useTranslations();
  // v135g: directionality follows the question's own language, not the app locale.
  const rd = questionDir(question);
  const typeLabels: Record<string, string> = {
    mcq: t('quiz.questionTypes.mcq'),
    boolean: t('quiz.questionTypes.trueFalse'),
    completion: t('quiz.questionTypes.completion'),
    matching: t('quiz.questionTypes.matching'),
    essay: t('quiz.questionTypes.essay'),
  };
  const [explaining, setExplaining] = useState(false);
  const [explanation, setExplanation] = useState<string | null>(null);

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: index * 0.05 }}
      className="rounded-xl border bg-card p-4 mb-3 shadow-sm"
    >
      <div className="flex items-start gap-3">
        <div
          className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
            userAnswer?.isCorrect
              ? 'bg-sky-100 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-sky-800 dark:text-foreground'
              : 'bg-rose-100 dark:bg-rose-500/15 text-rose-700 dark:text-rose-300'
          }`}
        >
          {userAnswer?.isCorrect ? (
            <CheckCircle2 className="h-4 w-4" />
          ) : (
            <XCircle className="h-4 w-4" />
          )}
        </div>
        <div className="min-w-0 flex-1 space-y-2">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-xs text-muted-foreground">{t('quiz.question')} {index + 1}</span>
            <Badge variant="outline" className="text-[10px] border-sky-300 bg-sky-50 text-sky-800 dark:border-border dark:bg-sky-500/15 dark:text-foreground dark:bg-white/10 dark:border dark:border-border">
              {typeLabels[question.type]}
            </Badge>
          </div>
          <p className="text-sm font-medium text-foreground" dir={rd}>{question.question}</p>

          {/* Show answer details based on type */}
          {question.type === 'matching' && question.pairs ? (
            <div className="space-y-3">
              {/* User's matching */}
              <div>
                <p className="text-xs font-medium text-muted-foreground mb-1.5">{t('quiz.yourAnswer')}:</p>
                <div className="space-y-1.5">
                  {Object.entries((userAnswer?.answer as Record<string, string>) || {}).map(
                    ([k, v], idx) => {
                      const isPairCorrect = question.pairs?.find(p => p.key === k)?.value === v;
                      return (
                        <div key={k} className={`flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs ${
                          isPairCorrect ? 'bg-sky-50 border border-sky-200' : 'bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-500/30'
                        }`}>
                          <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[8px] font-bold text-white ${
                            isPairCorrect ? 'bg-sky-600 dark:bg-sky-600' : 'bg-rose-500 dark:bg-rose-500/20 dark:backdrop-blur-md dark:border dark:border-rose-500/30'
                          }`}>
                            {idx + 1}
                          </span>
                          <span className="font-medium" dir={rd}>{k}</span>
                          <Link2 className="h-3 w-3 shrink-0" />
                          <span className={isPairCorrect ? 'text-sky-800 dark:text-foreground font-medium' : 'text-rose-700 dark:text-rose-300 font-medium'} dir={rd}>{v}</span>
                          {isPairCorrect ? <CheckCircle2 className="h-3 w-3 text-sky-600 ms-auto dark:text-foreground" /> : <XCircle className="h-3 w-3 text-rose-500 ms-auto" />}
                        </div>
                      );
                    }
                  )}
                </div>
              </div>
              {/* Correct matching */}
              {!userAnswer?.isCorrect && (
                <div>
                  <p className="text-xs font-medium text-sky-800 dark:text-foreground mb-1.5">{t('quiz.correctAnswer')}:</p>
                  <div className="space-y-1.5">
                    {question.pairs.map((p, idx) => (
                      <div key={p.key} className="flex items-center gap-2 rounded-lg bg-white dark:bg-none dark:bg-card border border-sky-200 dark:border-border px-2.5 py-1.5 text-xs">
                        <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[8px] font-bold text-white ${PAIR_COLORS[idx % PAIR_COLORS.length].badge}`}>
                          {idx + 1}
                        </span>
                        <span className="font-medium" dir={rd}>{p.key}</span>
                        <Link2 className="h-3 w-3 text-sky-600 shrink-0 dark:text-foreground" />
                        <span className="text-sky-800 dark:text-foreground font-medium" dir={rd}>{p.value}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-1">
              <p className="text-xs text-muted-foreground">
                {t('quiz.yourAnswer')}: <span className="font-medium" dir={rd}>{String(userAnswer?.answer || '—')}</span>
              </p>
              {question.correctAnswer && (
                <p className="text-xs text-sky-800 dark:text-foreground">
                  {t('quiz.correctAnswer')}: <span className="font-medium" dir={rd}>{question.correctAnswer}</span>
                </p>
              )}
            </div>
          )}

          {/* Explain wrong answer button */}
          {userAnswer && !userAnswer.isCorrect && (
            <>
              <button
                onClick={async () => {
                  if (explaining) return;
                  setExplaining(true);
                  try {
                    const answerStr = question.type === 'matching'
                      ? JSON.stringify(userAnswer.answer)
                      : String(userAnswer.answer || '');

                    // Build correctAnswer — for matching, derive from pairs
                    let correctAnswerStr = question.correctAnswer || '';
                    if (question.type === 'matching' && question.pairs && question.pairs.length > 0) {
                      correctAnswerStr = question.pairs
                        .map(p => `${p.key} → ${p.value}`)
                        .join(t('quiz.commaSeparator'));
                    }

                    // Use getCachedAuthHeaders for reliable mobile auth + retry with backoff
                    let res: Response | null = null;
                    let lastError: string | null = null;
                    for (let attempt = 0; attempt < 3; attempt++) {
                      try {
                        const headers = await getCachedAuthHeaders();
                        res = await fetch('/api/gemini/explain', {
                          method: 'POST',
                          headers,
                          body: JSON.stringify({
                            question: question.question,
                            correctAnswer: correctAnswerStr,
                            studentAnswer: answerStr,
                            questionType: question.type,
                          }),
                        });
                        if (res.ok || res.status === 400) break;
                        if (res.status === 429) {
                          const retryAfter = parseInt(res.headers.get('Retry-After') || '5', 10) * 1000;
                          lastError = t('quiz.tooManyRequests');
                          if (attempt < 2) await new Promise(r => setTimeout(r, Math.min(retryAfter, 5000 * (attempt + 1))));
                          continue;
                        }
                        break;
                      } catch (fetchErr) {
                        lastError = t('quiz.connectionError');
                        if (attempt < 2) await new Promise(r => setTimeout(r, 2000 * (attempt + 1)));
                        continue;
                      }
                    }

                    if (!res) {
                      toast.error(lastError || t('quiz.connectionError'));
                      return;
                    }

                    const data = await res.json();
                    if (data.success && data.data?.explanation) {
                      setExplanation(data.data.explanation);
                    } else if (res.status === 429) {
                      toast.error(t('quiz.tooManyRequests'));
                    } else {
                      toast.error(data.error || t('quiz.unexpectedError'));
                    }
                  } catch {
                    toast.error(t('quiz.unexpectedError'));
                  } finally {
                    setExplaining(false);
                  }
                }}
                className="flex items-center gap-1.5 text-xs text-rose-600 hover:text-rose-700 dark:hover:text-rose-300 dark:text-rose-300 hover:underline"
              >
                {explaining ? <Loader2 className="h-3 w-3 animate-spin" /> : <Lightbulb className="h-3 w-3" />}
                {t('quiz.incorrect')}
              </button>
              {explanation && (
                <div className="mt-2 rounded-lg bg-rose-50/50 dark:bg-rose-500/15 border border-rose-100 dark:border-rose-500/30 p-3 text-sm text-rose-800 dark:text-rose-300 leading-relaxed" dir={textDir(explanation)}>
                  {explanation}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </motion.div>
  );
}

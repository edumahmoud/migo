'use client';

import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { motion } from 'framer-motion';
import ReactMarkdown from 'react-markdown';
import {
  ChevronLeft,
  Printer,
  FileText,
  Loader2,
  XCircle,
  BookOpen,
  Sparkles,
  Trash2,
  RefreshCw,
  ClipboardList,
  Copy,
  CheckCircle2,
  AlertTriangle,
  Play,
  ListChecks,
  Type,
  Link2,
  Wand2,
  ArrowUp,
  Eye,
  Languages,
  History,
  ChevronDown,
  RotateCcw,
  GraduationCap,
} from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { notifyCoinsChanged } from '@/lib/coins/live-balance';
import { getCachedAuthHeaders, initAuthCacheListener } from '@/lib/client-auth';
import { readInsufficientCoins, type InsufficientCoinsInfo } from '@/lib/coins/insufficient';
import InsufficientCoinsDialog from '@/components/shared/insufficient-coins-dialog';
import { useGoToCoins } from '@/hooks/use-go-to-coins';
import { cleanMarkdownForDisplay, markdownToHtml } from '@/lib/markdown-utils';
import { textDir } from '@/lib/ai/language-utils';
import { DifficultySelector, DEFAULT_MIX_COUNTS, mixTotal, type DifficultyMode, type DifficultyMixCounts, type ContentScope } from '@/components/shared/difficulty-selector';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Card, CardContent } from '@/components/ui/card';
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogAction,
  AlertDialogCancel,
} from '@/components/ui/alert-dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
} from '@/components/ui/dropdown-menu';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import { toast } from 'sonner';
import { useTranslations } from '@/i18n/use-translations';
import { keepHighest, progressPercent } from '@/lib/ai/progress';
import MascotLoader, { type MascotKind } from '@/components/shared/mascot-loader';
import type { Summary, Quiz, Score, UserAnswer, QuizQuestion } from '@/lib/types';

// -------------------------------------------------------
// fetchWithRetry — resilient fetch with automatic retry on network errors
// Prevents premature loading-state exit when the connection drops temporarily.
// Only gives up after all retries are exhausted or the server returns a definitive error.
// -------------------------------------------------------
async function fetchWithRetry(
  url: string,
  options: RequestInit & { timeoutMs?: number } = {},
  // One retry at most: every attempt re-runs the model from scratch, so three
  // attempts meant minutes of waiting for a user who could have been told sooner.
  maxRetries: number = 1,
): Promise<Response> {
  const { timeoutMs = 300000, ...fetchOptions } = options; // 5-minute default
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  const mergedSignal = AbortSignal.any
    ? AbortSignal.any([controller.signal, fetchOptions.signal].filter(Boolean) as AbortSignal[])
    : fetchOptions.signal || controller.signal;

  let lastError: Error | null = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      if (attempt > 0) {
        const backoffMs = Math.min(2000 * Math.pow(2, attempt - 1), 10000);
        console.log(`[fetchWithRetry] Retry ${attempt}/${maxRetries} after ${backoffMs}ms — ${url}`);
        await new Promise(resolve => setTimeout(resolve, backoffMs));
      }
      const res = await fetch(url, { ...fetchOptions, signal: mergedSignal });
      clearTimeout(timeoutId);
      return res;
    } catch (err: unknown) {
      lastError = err instanceof Error ? err : new Error(String(err));
      const isAbort = lastError.name === 'AbortError';
      // Don't retry if explicitly aborted (user cancelled) or timeout reached
      if (isAbort && controller.signal.aborted) {
        clearTimeout(timeoutId);
        throw lastError;
      }
      console.warn(`[fetchWithRetry] Attempt ${attempt + 1} failed:`, lastError.message);
    }
  }
  clearTimeout(timeoutId);
  throw lastError || new Error('Connection error — please reload the page');
}

// -------------------------------------------------------
// recoverSummaryFromDB — after a failed AI operation, re-fetch
// the summary from the database because the server may have
// completed the operation and saved to DB even though the HTTP
// response was lost (Vercel 60s timeout, network drop, etc.)
// Returns the updated summary if content changed, null otherwise.
// -------------------------------------------------------
/**
 * A partial result is still useful, but the user has to be told: the server says
 * so with `partial: true` and an Arabic sentence. Silence here is how a cut-off
 * summary reads as a finished one.
 */
function announcePartial(payload: { partial?: boolean; warning?: string } | null | undefined) {
  if (payload && payload.partial && payload.warning) {
    toast.warning(payload.warning, { duration: 8000 });
  }
}

async function recoverSummaryFromDB(
  summaryId: string,
  previousContent: string,
  maxAttempts: number = 3,
): Promise<Summary | null> {
  console.log('[recoverSummaryFromDB] Starting recovery, previous content length:', previousContent.length);
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    // Wait with increasing delay (5s, 10s, 15s)
    const delayMs = (attempt + 1) * 5000;
    console.log(`[recoverSummaryFromDB] Attempt ${attempt + 1}/${maxAttempts}, waiting ${delayMs}ms...`);
    await new Promise(resolve => setTimeout(resolve, delayMs));

    try {
      const { waitForSession } = await import('@/lib/client-auth');
      const token = await waitForSession(5000);
      const res = await fetch(`/api/summaries?id=${encodeURIComponent(summaryId)}`, {
        headers: token ? { 'Authorization': `Bearer ${token}` } : {},
      });
      if (res.ok) {
        const { data } = await res.json();
        if (data && data.summary_content && data.summary_content.trim() !== previousContent.trim()) {
          console.log('[recoverSummaryFromDB] Content changed! Recovery successful, new length:', data.summary_content.length);
          return data as Summary;
        }
        console.log('[recoverSummaryFromDB] Content unchanged, still waiting...');
      }
    } catch (err) {
      console.warn('[recoverSummaryFromDB] Fetch error:', err instanceof Error ? err.message : err);
    }
  }
  console.log('[recoverSummaryFromDB] All recovery attempts exhausted, content not updated');
  return null;
}

// -------------------------------------------------------
// recoverQuizFromDB — after a failed quiz operation, re-fetch
// the quiz from the database because the server may have
// completed the operation even though the HTTP response was lost.
// Returns the updated quiz if found, null otherwise.
// -------------------------------------------------------
async function recoverQuizFromDB(
  summaryId: string,
  maxAttempts: number = 3,
): Promise<Quiz | null> {
  console.log('[recoverQuizFromDB] Starting recovery for summary:', summaryId);
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const delayMs = (attempt + 1) * 5000;
    console.log(`[recoverQuizFromDB] Attempt ${attempt + 1}/${maxAttempts}, waiting ${delayMs}ms...`);
    await new Promise(resolve => setTimeout(resolve, delayMs));

    try {
      const { waitForSession } = await import('@/lib/client-auth');
      const token = await waitForSession(5000);
      const res = await fetch(`/api/quizzes?summaryId=${encodeURIComponent(summaryId)}`, {
        headers: token ? { 'Authorization': `Bearer ${token}` } : {},
      });
      if (res.ok) {
        const { data } = await res.json();
        const quizzes = data as Quiz[];
        if (quizzes && quizzes.length > 0) {
          console.log('[recoverQuizFromDB] Found quiz! Recovery successful');
          return quizzes[0];
        }
      }
    } catch (err) {
      console.warn('[recoverQuizFromDB] Fetch error:', err instanceof Error ? err.message : err);
    }
  }
  console.log('[recoverQuizFromDB] All recovery attempts exhausted');
  return null;
}

// -------------------------------------------------------
// AI Operation Progress Tracker
// -------------------------------------------------------
interface AiProgressState {
  percent: number;
  phase: string;
}

const AI_PHASES_SUMMARY = [
  { threshold: 0,  label: 'summary.phases.reading' },
  { threshold: 25, label: 'summary.phases.analyzing' },
  { threshold: 50, label: 'summary.phases.generating' },
  { threshold: 75, label: 'summary.phases.formatting' },
  { threshold: 90, label: 'summary.phases.saving' },
];

// v135d: refine phases use distinct labels (no "توليد الملخص" — that was the bug)
const AI_PHASES_REFINE = [
  { threshold: 0,  label: 'summary.phasesRefine.reading' },
  { threshold: 20, label: 'summary.phasesRefine.analyzing' },
  { threshold: 45, label: 'summary.phasesRefine.generating' },
  { threshold: 70, label: 'summary.phasesRefine.formatting' },
  { threshold: 90, label: 'summary.phasesRefine.saving' },
];

// v135d: dedicated translation phases
const AI_PHASES_TRANSLATE = [
  { threshold: 0,  label: 'summary.phasesTranslate.reading' },
  { threshold: 20, label: 'summary.phasesTranslate.analyzing' },
  { threshold: 50, label: 'summary.phasesTranslate.generating' },
  { threshold: 75, label: 'summary.phasesTranslate.formatting' },
  { threshold: 90, label: 'summary.phasesTranslate.saving' },
];

const AI_PHASES_QUIZ = [
  { threshold: 0,  label: 'summary.phases.reading' },
  { threshold: 30, label: 'summary.phases.analyzing' },
  { threshold: 60, label: 'summary.phases.generating' },
  { threshold: 85, label: 'summary.phases.formatting' },
];

function useAiProgress(isActive: boolean, phases: { threshold: number; label: string }[], estimatedDurationMs: number = 60000) {
  const { t } = useTranslations();
  const [progress, setProgress] = useState<AiProgressState>({ percent: 0, phase: phases[0]?.label || '' });
  const startTimeRef = useRef<number>(0);
  const rafRef = useRef<number>(0);
  // The highest reading shown during this run: a re-render or a second request
  // must never pull the bar back down.
  const highWaterRef = useRef<number>(0);

  useEffect(() => {
    if (!isActive) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- resetting progress state when AI becomes inactive
      setProgress({ percent: 0, phase: t(phases[0]?.label || '') });
      return;
    }

    startTimeRef.current = Date.now();
    highWaterRef.current = 0;

    const tick = () => {
      const elapsed = Date.now() - startTimeRef.current;
      // A curve that only rises. The old one divided by an estimate that grew
      // with elapsed time, so it fell once the estimate was passed (95% at 60s,
      // 60% at 90s) — the bar walked backwards near the end.
      const percent = keepHighest(highWaterRef.current, progressPercent(elapsed, estimatedDurationMs));
      highWaterRef.current = percent;

      let currentPhase = phases[0]?.label || '';
      for (let i = phases.length - 1; i >= 0; i--) {
        if (percent >= phases[i].threshold) {
          currentPhase = t(phases[i].label);
          break;
        }
      }

      setProgress({ percent, phase: currentPhase });
      rafRef.current = requestAnimationFrame(tick);
    };

    rafRef.current = requestAnimationFrame(tick);

    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
  }, [isActive, phases, estimatedDurationMs]);

  const completeProgress = useCallback((completionLabel?: string) => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    setProgress({ percent: 100, phase: t('summary.phases.complete') });
  }, [t]);

  return { progress, completeProgress };
}

// -------------------------------------------------------
// Step Progress Indicator — Modern Horizontal Design
// Shows a gradient progress bar with step dots and phase labels
// -------------------------------------------------------
function StepProgress({
  percent,
  phase,
  steps,
  color='sky',
  pleaseWaitText,
  title,
  mascot = 'ai',
}: {
  percent: number;
  phase: string;
  steps: { threshold: number; label: string }[];
  color?: 'sky' | 'teal' | 'rose' | 'violet';
  pleaseWaitText?: string;
  title?: string;
  mascot?: MascotKind;
}) {
  const { t } = useTranslations();
  // Determine active step based on percent and thresholds
  let activeStepIdx = 0;
  for (let i = steps.length - 1; i >= 0; i--) {
    if (percent >= steps[i].threshold) {
      activeStepIdx = i;
      break;
    }
  }

  const colorSchemes = {
    sky: {
      text: '#0369a1',
      barGradient: 'linear-gradient(to left, #0369a1, #38bdf8)',
      barBg: '#e0f2fe',
      dotActive: '#0ea5e9',
      dotCompleted: '#38bdf8',
      dotUpcoming: '#bae6fd',
      glow: 'rgba(14,165,233,0.25)',
      labelActive: '#0369a1',
      labelUpcoming: '#93c5fd',
      checkColor: '#0369a1',
    },
    teal: {
      text: '#0f766e',
      barGradient: 'linear-gradient(to left, #0f766e, #5eead4)',
      barBg: '#ccfbf1',
      dotActive: '#14b8a6',
      dotCompleted: '#5eead4',
      dotUpcoming: '#99f6e4',
      glow: 'rgba(20,184,166,0.25)',
      labelActive: '#0f766e',
      labelUpcoming: '#5eead4',
      checkColor: '#0f766e',
    },
    rose: {
      text: '#be123c',
      barGradient: 'linear-gradient(to left, #be123c, #fb7185)',
      barBg: '#ffe4e6',
      dotActive: '#f43f5e',
      dotCompleted: '#fb7185',
      dotUpcoming: '#fda4af',
      glow: 'rgba(244,63,94,0.25)',
      labelActive: '#be123c',
      labelUpcoming: '#fb7185',
      checkColor: '#be123c',
    },
    violet: {
      text: '#7c3aed',
      barGradient: 'linear-gradient(to left, #7c3aed, #c4b5fd)',
      barBg: '#ede9fe',
      dotActive: '#8b5cf6',
      dotCompleted: '#c4b5fd',
      dotUpcoming: '#ddd6fe',
      glow: 'rgba(139,92,246,0.25)',
      labelActive: '#7c3aed',
      labelUpcoming: '#c4b5fd',
      checkColor: '#7c3aed',
    },
  };
  const c = colorSchemes[color];

  return (
    <div className="w-full max-w-xs mx-auto space-y-4 py-2">
      {percent < 100 && <MascotLoader kind={mascot} size={104} />}
      {/* Operation title — distinguishes refine vs summarize vs translate */}
      {title && percent < 100 && (
        <div className="text-center">
          <span
            className="inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-bold"
            style={{
              color: c.text,
              backgroundColor: c.barBg,
            }}
          >
            {title}
          </span>
        </div>
      )}
      {/* Large percentage display */}
      <div className="text-center">
        {percent === 100 ? (
          <motion.div
            initial={{ scale: 0, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            transition={{ type: 'spring', stiffness: 300, damping: 20 }}
          >
            <CheckCircle2 className="h-12 w-12 mx-auto" style={{ color: c.checkColor }} />
          </motion.div>
        ) : (
          <motion.span
            className="text-4xl font-bold tabular-nums"
            style={{ color: c.text }}
            key={percent}
            initial={{ scale: 1.05, opacity: 0.8 }}
            animate={{ scale: 1, opacity: 1 }}
            transition={{ duration: 0.15 }}
          >
            {percent}%
          </motion.span>
        )}
      </div>

      {/* Gradient progress bar */}
      <div className="relative h-2.5 rounded-full overflow-hidden" style={{ backgroundColor: c.barBg }}>
        <div
          className="absolute inset-y-0 start-0 rounded-full"
          style={{
            width: `${Math.max(percent, 2)}%`,
            background: c.barGradient,
            transition: 'width 0.7s cubic-bezier(0.4, 0, 0.2, 1)',
          }}
        />
        {/* Glowing leading edge */}
        {percent > 0 && percent < 100 && (
          <div
            className="absolute top-1/2 -translate-y-1/2 h-5 w-5 rounded-full animate-pulse"
            style={{
              right: `calc(${percent}% - 10px)`,
              background: c.dotActive,
              opacity: 0.4,
              filter: 'blur(8px)',
              transition: 'right 0.7s cubic-bezier(0.4, 0, 0.2, 1)',
            }}
          />
        )}
      </div>

      {/* Step dots with labels */}
      <div className="flex justify-between px-0.5">
        {steps.map((step, i) => {
          const isCompleted = i < activeStepIdx;
          const isActive = i === activeStepIdx;

          return (
            <div key={i} className="flex flex-col items-center gap-1.5">
              <div
                className="rounded-full transition-all duration-500 flex items-center justify-center"
                style={{
                  height: isActive ? 14 : isCompleted ? 11 : 8,
                  width: isActive ? 14 : isCompleted ? 11 : 8,
                  backgroundColor: isCompleted ? c.dotCompleted : isActive ? c.dotActive : c.dotUpcoming,
                  boxShadow: isActive ? `0 0 0 4px ${c.glow}` : 'none',
                }}
              >
                {isCompleted && (
                  <svg width="7" height="7" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round">
                    <polyline points="20 6 9 17 4 12" />
                  </svg>
                )}
              </div>
              <span
                className="text-[10px] font-medium text-center leading-tight transition-colors duration-300"
                style={{ color: isCompleted || isActive ? c.labelActive : c.labelUpcoming }}
              >
                {t(step.label)}
              </span>
            </div>
          );
        })}
      </div>

      {/* Current phase label */}
      <div className="text-center space-y-1.5 pt-1">
        <div className="flex items-center justify-center gap-1.5">
          <Loader2 className="h-3.5 w-3.5 animate-spin" style={{ color: c.text }} />
          <p className="text-sm font-semibold" style={{ color: c.text }}>{phase}</p>
        </div>
        <p className="text-xs text-muted-foreground">{t('common.loading')}</p>
      </div>
    </div>
  );
}

// -------------------------------------------------------
// Props
// -------------------------------------------------------
interface SummaryViewProps {
  summaryId: string;
  onBack: () => void;
  onViewQuiz?: (quizId: string, reviewMode?: boolean) => void;
  /** If true, show quiz creation with subject_id (teacher mode) */
  teacherMode?: boolean;
}

// -------------------------------------------------------
// Animation variants
// -------------------------------------------------------
const fadeInUp = {
  hidden: { opacity: 0, y: 20 },
  visible: { opacity: 1, y: 0, transition: { duration: 0.4, ease: 'easeOut' as const } },
};

const staggerContainer = {
  hidden: { opacity: 0 },
  visible: { opacity: 1, transition: { staggerChildren: 0.1 } },
};

// -------------------------------------------------------
// Scroll to Top Button
// -------------------------------------------------------
function ScrollToTopButton() {
  const { t } = useTranslations();
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const onScroll = () => setVisible(window.scrollY > 300);
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  if (!visible) return null;

  return (
    <motion.button
      onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
      className="fixed bottom-20 start-4 z-50 h-11 w-11 rounded-full bg-sky-600 text-white shadow-lg shadow-sky-600/30 flex items-center justify-center hover:bg-sky-700 active:scale-95 transition-all print:hidden sm:bottom-6 sm:start-6 dark:shadow-md dark:shadow-black/20 dark:bg-white/15 dark:border dark:border-border dark:border dark:border-border dark:text-foreground"
      initial={{ opacity: 0, scale: 0.5, y: 20 }}
      animate={{ opacity: 1, scale: 1, y: 0 }}
      exit={{ opacity: 0, scale: 0.5, y: 20 }}
      transition={{ type: 'spring', stiffness: 400, damping: 25 }}
      aria-label={t('common.back')}
    >
      <ArrowUp className="h-5 w-5" />
    </motion.button>
  );
}

// -------------------------------------------------------
// Version helpers — preview text & relative timestamp
// -------------------------------------------------------

/** Strip markdown noise and return a short one-line preview of version content */
function previewVersionText(content: string, maxLen = 150): string {
  const clean = content
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[#*_>`~|]/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return '…';
  return clean.length > maxLen ? clean.slice(0, maxLen).trimEnd() + '…' : clean;
}

/** Format a version timestamp as "date • time" in a compact human form */
function formatVersionWhen(iso: string): string {
  try {
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    const date = d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
    const time = d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
    return `${date} • ${time}`;
  } catch {
    return '';
  }
}

// -------------------------------------------------------
// Main Component
// -------------------------------------------------------
export default function SummaryView({ summaryId, onBack, onViewQuiz, teacherMode }: SummaryViewProps) {
  const { t, direction } = useTranslations();
  // ─── State ───
  const [summary, setSummary] = useState<Summary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // ─── Detect transcribed content (original_content === summary_content means no AI summarization) ───
  const isTranscribed = !!(summary?.original_content && summary?.summary_content &&
    summary.original_content.trim() === summary.summary_content.trim());

  // ─── v135g: content-language-aware directionality (RTL/LTR) ───
  // The summary may be in Arabic, English, or any other language regardless of
  // the app locale. The rendered Markdown container follows the content's own
  // dominant script so text, lists, headings, and code blocks all align correctly.
  const summaryDir = useMemo(
    () => textDir(summary?.summary_content || ''),
    [summary?.summary_content],
  );

  // ─── Detect source file type for display ───
  const sourceFileType = summary?.source_file_type || null;

  // ─── Action states ───
  const [regenerating, setRegenerating] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [generatingQuiz, setGeneratingQuiz] = useState(false);
  // A short coin balance is a refusal with numbers, not a failed generation: it gets its own dialog.
  const [insufficientCoins, setInsufficientCoins] = useState<InsufficientCoinsInfo | null>(null);
  const goToCoins = useGoToCoins();
  const [regeneratingQuiz, setRegeneratingQuiz] = useState(false);
  const [copied, setCopied] = useState(false);
  const [refining, setRefining] = useState(false);
  // v135d: dedicated translation state — replaces the old translateToArabic toggle
  const [translating, setTranslating] = useState(false);
  const [translateTargetLang, setTranslateTargetLang] = useState<string | null>(null);

  // ─── AI Progress trackers (pass raw constant arrays for stable references) ───
  const summaryProgress = useAiProgress(regenerating, AI_PHASES_SUMMARY, 60000);
  const refineProgress = useAiProgress(refining, AI_PHASES_REFINE, 60000);
  const translateProgress = useAiProgress(translating, AI_PHASES_TRANSLATE, 60000);
  const quizProgress = useAiProgress(generatingQuiz || regeneratingQuiz, AI_PHASES_QUIZ, 60000);

  // ─── Tab state ───
  const [summaryTab, setSummaryTab] = useState<'summary' | 'quiz' | 'completed'>('summary');

  // ─── Delete quiz confirmation ───
  const [deleteQuizConfirmOpen, setDeleteQuizConfirmOpen] = useState(false);
  const [deletingQuiz, setDeletingQuiz] = useState(false);

  // ─── Quiz config states ───
  const [quizConfigTypes, setQuizConfigTypes] = useState({ mcq: 2, boolean: 2, completion: 2, matching: 2 });
  // v136: difficulty strategy (level / teacher-controlled mix / content scope)
  const [quizDifficulty, setQuizDifficulty] = useState<DifficultyMode>('mixed');
  const [quizMixCounts, setQuizMixCounts] = useState<DifficultyMixCounts>(DEFAULT_MIX_COUNTS);
  const [quizContentScope, setQuizContentScope] = useState<ContentScope>('file_only');
  // v135e: single toggle replaces the duplicated 'after/during' button pair.
  // ON → student sees score + questions review after submission.
  const [quizShowResults, setQuizShowResults] = useState(true);
  const [quizAllowRetake, setQuizAllowRetake] = useState(true);
  const [quizShuffleQuestions, setQuizShuffleQuestions] = useState(true);
  const [showQuizConfig, setShowQuizConfig] = useState(false);

  // ─── v135e: Assign summary as lesson (teacher only) ───
  type TeacherSubject = { id: string; name: string; color?: string | null };
  const [assignDialogOpen, setAssignDialogOpen] = useState(false);
  const [assignSubjects, setAssignSubjects] = useState<TeacherSubject[]>([]);
  const [assignSubjectsLoading, setAssignSubjectsLoading] = useState(false);
  const [assignSelectedSubject, setAssignSelectedSubject] = useState<string>('');
  const [assigning, setAssigning] = useState(false);

  // ─── Summary versions state (النسخ المؤرشفة) ───
  type SummaryVersion = {
    id: string;
    content: string;
    version_label: 'original' | 'previous';
    source_op: string;
    created_at: string;
  };
  const [versions, setVersions] = useState<SummaryVersion[]>([]);
  const [versionsLoading, setVersionsLoading] = useState(false);
  const [restoringVersion, setRestoringVersion] = useState(false);
  const [restoreVersionId, setRestoreVersionId] = useState<string | null>(null);
  const [versionsDialogOpen, setVersionsDialogOpen] = useState(false);
  // Timer for the two-click restore confirmation (auto-disarm)
  const confirmArmTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // ─── Related quiz ───
  const [relatedQuiz, setRelatedQuiz] = useState<Quiz | null>(null);

  // ─── Student's score for the related quiz (determines completion) ───
  const [studentScore, setStudentScore] = useState<Score | null>(null);

  // -------------------------------------------------------
  // Fetch summary — with robust retry for mobile/PWA
  // -------------------------------------------------------
  // Track whether we already have valid data to avoid unnecessary loading resets on mobile
  const hasValidDataRef = useRef(false);

  const fetchSummary = useCallback(async () => {
    // Only show loading spinner if we don't already have data
    // This prevents the page from collapsing to a loading state on mobile
    // when the auth state change triggers a re-fetch after returning from background
    if (!hasValidDataRef.current) {
      setLoading(true);
    }
    setError(null);
    try {
      // Use waitForSession for reliable auth token on mobile PWA
      const { waitForSession } = await import('@/lib/client-auth');
      const token = await waitForSession(8000);
      if (!token) {
        console.warn('[fetchSummary] No token available after waiting');
        // If we already have data, don't show error — just keep existing data
        if (hasValidDataRef.current) return;
        setError(t('common.loading'));
        return;
      }

      // ─── Strategy 1: Fetch by ID using the new ?id= endpoint (efficient) ───
      const headers: Record<string, string> = {};
      if (token) headers['Authorization'] = `Bearer ${token}`;

      const res = await fetch(`/api/summaries?id=${encodeURIComponent(summaryId)}`, { headers });

      if (res.ok) {
        const { data } = await res.json();
        if (data) {
          setSummary(data as Summary);
          hasValidDataRef.current = true;
          return; // Success!
        }
      }

      // ─── Strategy 2: If 401, auth not ready yet ───
      if (res.status === 401) {
        console.warn('[fetchSummary] Auth not ready (401), will retry on auth state change');
        // If we already have data, don't overwrite with error
        if (!hasValidDataRef.current) {
          setError(t('common.loading'));
        }
        return;
      }

      // ─── Strategy 3: If 404, the summary might not be saved yet (still generating) ───
      if (res.status === 404) {
        console.warn('[fetchSummary] Summary not found in DB, might still be generating');
        setError(t('common.notFound'));
        return;
      }

      // ─── Strategy 4: Fallback — fetch all summaries and filter (legacy compatibility) ───
      console.warn('[fetchSummary] Single-fetch failed, falling back to list endpoint...');
      const fallbackRes = await fetch('/api/summaries', { headers });
      if (fallbackRes.ok) {
        const { data } = await fallbackRes.json();
        const found = (data as Summary[])?.find((s) => s.id === summaryId);
        if (found) {
          setSummary(found);
          hasValidDataRef.current = true;
          return;
        }
      }

      // ─── Strategy 5: Last resort — direct Supabase query (subject to RLS) ───
      const { data, error: fetchError } = await supabase
        .from('summaries')
        .select('*')
        .eq('id', summaryId)
        .single();

      if (fetchError || !data) {
        // If we already have data, don't overwrite with error
        if (!hasValidDataRef.current) {
          setError(t('common.notFound'));
        }
        return;
      }
      setSummary(data as Summary);
      hasValidDataRef.current = true;
    } catch {
      // If we already have data, don't overwrite with error
      if (!hasValidDataRef.current) {
        setError(t('common.unexpectedError'));
      }
    } finally {
      setLoading(false);
    }
  }, [summaryId]);

  // -------------------------------------------------------
  // Fetch related quiz
  // -------------------------------------------------------
  const fetchRelatedQuiz = useCallback(async () => {
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const token = session?.access_token || '';
      const res = await fetch(`/api/quizzes?summaryId=${summaryId}`, {
        headers: token ? { 'Authorization': `Bearer ${token}` } : {},
      });
      if (res.ok) {
        const { data } = await res.json();
        const quizzes = data as Quiz[];
        if (quizzes && quizzes.length > 0) {
          setRelatedQuiz(quizzes[0]); // Most recent quiz for this summary
        } else {
          setRelatedQuiz(null);
        }
      }
    } catch {
      // Non-critical
    }
  }, [summaryId]);

  // -------------------------------------------------------
  // Fetch student's score for the related quiz
  // This is the CORRECT way to check completion (vs. is_finished
  // which is a teacher-set flag meaning "quiz is closed")
  // -------------------------------------------------------
  const fetchStudentScore = useCallback(async () => {
    if (!relatedQuiz) {
      setStudentScore(null);
      return;
    }
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const userId = session?.user?.id;
      if (!userId) {
        setStudentScore(null);
        return;
      }
      const { data } = await supabase
        .from('scores')
        .select('*')
        .eq('student_id', userId)
        .eq('quiz_id', relatedQuiz.id)
        .order('completed_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      setStudentScore((data as Score) ?? null);
    } catch {
      setStudentScore(null);
    }
  }, [relatedQuiz?.id]);

  // Fetch student score whenever the related quiz changes
  useEffect(() => {
    fetchStudentScore();
  }, [fetchStudentScore]);

  // Refresh student score when user switches to the "completed" tab
  // (they may have just finished a quiz and returned)
  useEffect(() => {
    if (summaryTab === 'completed' && relatedQuiz) {
      fetchStudentScore();
    }
  }, [summaryTab, relatedQuiz, fetchStudentScore]);

  useEffect(() => {
    fetchSummary();
    fetchRelatedQuiz();
  }, [fetchSummary, fetchRelatedQuiz]);

  // ─── Loading timeout for mobile ───
  // IMPORTANT: Removed the aggressive 30s timeout that was killing the page
  // while AI was still working. The server handles its own timeouts, and the
  // client-side fetch calls have their own AbortController timeouts.
  // We only use a VERY long safety net (5 minutes) to prevent truly stuck states.
  useEffect(() => {
    if (!loading) return;
    const timer = setTimeout(() => {
      console.warn('[SummaryView] Loading timeout (5min safety net) — forcing error state');
      setLoading(false);
      // Only set error if we don't already have data
      setSummary((prev) => {
        if (!prev) {
          setError(t('common.connectionError'));
        }
        return prev;
      });
    }, 300000); // 5 minutes — just a safety net, not a real timeout
    return () => clearTimeout(timer);
  }, [loading]);

  // ─── Re-fetch summary when auth session becomes available (mobile fix) ───
  // This handles the case where the initial fetch fails because auth isn't ready yet.
  // CRITICAL: Only show loading state if we don't already have data.
  // On mobile, returning from background triggers INITIAL_SESSION, which previously
  // reset the page to loading — causing the "infinity loading" crash.
  useEffect(() => {
    let cancelled = false;
    const { data: authListener } = supabase.auth.onAuthStateChange(async (event, session) => {
      if (cancelled) return;
      if ((event === 'INITIAL_SESSION' || event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED') && session?.access_token) {
        console.log('[SummaryView] Session event:', event, ', hasValidData:', hasValidDataRef.current);
        // Only reset to loading if we don't have data yet
        if (!hasValidDataRef.current) {
          setError(null);
          setLoading(true);
        }
        // Always re-fetch in background to refresh data, but don't disrupt the UI if we already have data
        fetchSummary();
        fetchRelatedQuiz();
      }
    });
    return () => {
      cancelled = true;
      authListener?.subscription?.unsubscribe();
    };
  }, [fetchSummary, fetchRelatedQuiz]);

  // ─── Supabase Realtime: score updates for the related quiz ───
  // When a teacher grades or updates a score, the summary view reflects it live.
  useEffect(() => {
    if (!relatedQuiz?.id) return;

    const channel = supabase
      .channel(`summary-scores-${relatedQuiz.id}`)
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'scores', filter: `quiz_id=eq.${relatedQuiz.id}` },
        (payload) => {
          const newScore = payload.new as Score;
          if (newScore) {
            // Only update if this score belongs to the current student
            setStudentScore(prev => {
              if (!prev || prev.student_id === newScore.student_id) {
                return newScore;
              }
              return prev;
            });
          }
        }
      )
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'scores', filter: `quiz_id=eq.${relatedQuiz.id}` },
        (payload) => {
          const updatedScore = payload.new as Score;
          if (updatedScore) {
            // Only update if this is the score we're currently tracking
            setStudentScore(prev => {
              if (prev?.id === updatedScore.id) {
                return updatedScore;
              }
              return prev;
            });
          }
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [relatedQuiz?.id]);

  // ─── Keep auth cache fresh ───
  useEffect(() => {
    initAuthCacheListener();
  }, []);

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

    // Block common screenshot shortcuts
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'PrintScreen') {
        e.preventDefault();
        navigator.clipboard?.writeText('').catch(() => {});
        toast.warning(t('quiz.antiCheat.screenRecording'));
        return;
      }
      if (e.metaKey && e.shiftKey && (e.key === 's' || e.key === 'S')) {
        e.preventDefault();
        toast.warning(t('quiz.antiCheat.screenRecording'));
        return;
      }
      if (e.metaKey && e.shiftKey && ['3', '4', '5'].includes(e.key)) {
        e.preventDefault();
        toast.warning(t('quiz.antiCheat.screenRecording'));
        return;
      }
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

  // -------------------------------------------------------
  // Progress Persistence — Save/restore via sessionStorage
  // Prevents data loss when the page is refreshed during an
  // AI operation (refine, regenerate, quiz generation).
  // -------------------------------------------------------
  const STORAGE_KEY_OP = `attendo-op-${summaryId}`;
  const STORAGE_KEY_DATA = `attendo-data-${summaryId}`;

  const markOpPending = useCallback((op: string) => {
    try {
      sessionStorage.setItem(STORAGE_KEY_OP, JSON.stringify({
        operation: op,
        timestamp: Date.now(),
        previousContent: summary?.summary_content || '',
      }));
    } catch { /* sessionStorage may be unavailable in some environments */ }
  }, [STORAGE_KEY_OP, summary?.summary_content]);

  const markOpComplete = useCallback(() => {
    try {
      sessionStorage.removeItem(STORAGE_KEY_OP);
    } catch {}
  }, [STORAGE_KEY_OP]);

  // Save summary data to sessionStorage on beforeunload (page refresh/close)
  useEffect(() => {
    const handleBeforeUnload = () => {
      if (summary) {
        try {
          sessionStorage.setItem(STORAGE_KEY_DATA, JSON.stringify(summary));
        } catch {}
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [summary, STORAGE_KEY_DATA]);

  // Auto-recover on mount: restore data + resume pending operations
  useEffect(() => {
    try {
      // 1. Restore summary data for instant display
      const savedData = sessionStorage.getItem(STORAGE_KEY_DATA);
      if (savedData && !hasValidDataRef.current) {
        const parsed = JSON.parse(savedData);
        if (parsed?.id === summaryId) {
          setSummary(parsed);
          hasValidDataRef.current = true;
          setLoading(false);
        }
      }

      // 2. Check for pending AI operations and try to recover results from DB
      const savedOp = sessionStorage.getItem(STORAGE_KEY_OP);
      if (!savedOp) return;
      const { operation, timestamp, previousContent } = JSON.parse(savedOp);
      // Only recover if operation was started within the last 5 minutes
      if (Date.now() - timestamp > 300000) {
        sessionStorage.removeItem(STORAGE_KEY_OP);
        return;
      }
      console.log('[SummaryView] Found pending operation:', operation, '— attempting recovery');

      if (operation === 'refine') {
        setRefining(true);
        recoverSummaryFromDB(summaryId, previousContent, 5).then(recovered => {
          if (recovered) {
            setSummary(recovered);
            hasValidDataRef.current = true;
            toast.success(t('common.success'));
          } else {
            toast.info(t('common.noData'));
          }
          setRefining(false);
          sessionStorage.removeItem(STORAGE_KEY_OP);
        });
      } else if (operation === 'regenerate') {
        setRegenerating(true);
        recoverSummaryFromDB(summaryId, previousContent, 5).then(recovered => {
          if (recovered) {
            setSummary(recovered);
            hasValidDataRef.current = true;
            toast.success(t('common.success'));
          } else {
            toast.info(t('common.noData'));
          }
          setRegenerating(false);
          sessionStorage.removeItem(STORAGE_KEY_OP);
        });
      } else if (operation === 'quiz') {
        setGeneratingQuiz(true);
        recoverQuizFromDB(summaryId, 5).then(recovered => {
          if (recovered) {
            setRelatedQuiz(recovered);
            toast.success(t('common.success'));
          }
          setGeneratingQuiz(false);
          sessionStorage.removeItem(STORAGE_KEY_OP);
        });
      }
    } catch { /* sessionStorage unavailable */ }
     
  }, [summaryId]); // Only run once on mount

  // -------------------------------------------------------
  // Summary versions — fetch & restore
  // -------------------------------------------------------
  const fetchVersions = useCallback(async () => {
    setVersionsLoading(true);
    try {
      const res = await fetch(`/api/summaries/versions?summaryId=${encodeURIComponent(summaryId)}`, {
        headers: await getCachedAuthHeaders(),
      });
      if (res.ok) {
        const { data } = await res.json();
        setVersions((data as SummaryVersion[]) || []);
      } else {
        console.warn('[fetchVersions] Failed:', res.status);
      }
    } catch (err) {
      console.warn('[fetchVersions] Error:', err);
    } finally {
      setVersionsLoading(false);
    }
  }, [summaryId]);

  const openVersionsDialog = useCallback(() => {
    fetchVersions();
    setVersionsDialogOpen(true);
  }, [fetchVersions]);

  const handleRestoreVersion = async (versionId: string) => {
    setRestoringVersion(true);
    try {
      const res = await fetch('/api/summaries/versions', {
        method: 'PUT',
        headers: await getCachedAuthHeaders(),
        body: JSON.stringify({ summaryId, versionId }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setSummary(data.data as Summary);
        hasValidDataRef.current = true;
        toast.success(t('summary.restoredSuccess'));
        setRestoreVersionId(null);
        fetchVersions();
      } else {
        toast.error(data.error || t('summary.restoreError'));
      }
    } catch {
      toast.error(t('summary.restoreError'));
    } finally {
      setRestoringVersion(false);
    }
  };

  // -------------------------------------------------------
  // Re-generate summary
  // -------------------------------------------------------
  const handleRegenerateSummary = async () => {
    setRegenerating(true);
    markOpPending('regenerate');
    const previousContent = summary?.summary_content || '';

    try {
      const res = await fetchWithRetry('/api/summaries', {
        method: 'PUT',
        headers: await getCachedAuthHeaders(),
        body: JSON.stringify({ summaryId }),
        timeoutMs: 300000,
      }, 1);
      const data = await res.json();
      if (res.ok && data.success) {
        summaryProgress.completeProgress(t('summary.completed'));
        setSummary(data.data as Summary);
        hasValidDataRef.current = true;
        markOpComplete();
        toast.success(t('common.success'));
        setRegenerating(false);
        return; // ✅ Success — exit loading
      }
      // Server returned an error — try recovery before giving up
    } catch {
      // Network error or timeout — try recovery before giving up
    }

    // ─── RECOVERY: The fetch failed, but the server may have completed the operation ───
    // and saved to DB even though the HTTP response was lost (Vercel 60s timeout, etc.)
    console.log('[handleRegenerateSummary] Fetch failed, attempting DB recovery...');
    const recovered = await recoverSummaryFromDB(summaryId, previousContent);
    if (recovered) {
      summaryProgress.completeProgress(t('summary.completed'));
      setSummary(recovered);
      hasValidDataRef.current = true;
      markOpComplete();
      toast.success(t('common.success'));
      setRegenerating(false);
      return; // ✅ Recovered — exit loading
    }

    // Truly failed — all recovery attempts exhausted
    markOpComplete();
    toast.error(t('common.unexpectedError'));
    setRegenerating(false);
  };

  // -------------------------------------------------------
  // Delete summary
  // -------------------------------------------------------
  const handleDeleteSummary = async () => {
    setDeleting(true);
    try {
      const res = await fetch('/api/summaries', {
        method: 'DELETE',
        headers: await getCachedAuthHeaders(),
        body: JSON.stringify({ summaryId }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        toast.success(t('common.success'));
        onBack();
      } else {
        toast.error(data.error || t('common.unexpectedError'));
      }
    } catch {
      toast.error(t('common.unexpectedError'));
    } finally {
      setDeleting(false);
      setDeleteConfirmOpen(false);
    }
  };

  // -------------------------------------------------------
  // Delete related quiz
  // -------------------------------------------------------
  const handleDeleteQuiz = async () => {
    if (!relatedQuiz) return;
    setDeletingQuiz(true);
    try {
      const { error } = await supabase.from('quizzes').delete().eq('id', relatedQuiz.id);
      if (error) {
        toast.error(t('common.unexpectedError'));
      } else {
        toast.success(t('common.success'));
        setRelatedQuiz(null);
      }
    } catch {
      toast.error(t('common.unexpectedError'));
    } finally {
      setDeletingQuiz(false);
      setDeleteQuizConfirmOpen(false);
    }
  };

  // -------------------------------------------------------
  // Generate quiz from summary (with config)
  // -------------------------------------------------------
  const handleGenerateQuiz = async () => {
    setGeneratingQuiz(true);
    markOpPending('quiz');

    try {
      const content = summary?.summary_content || summary?.original_content || '';
      const quizRes = await fetchWithRetry('/api/gemini/quiz', {
        method: 'POST',
        headers: await getCachedAuthHeaders(),
        body: JSON.stringify({
          content,
          questionTypes: quizConfigTypes,
          difficulty: quizDifficulty,
          contentScope: quizContentScope,
          // Lets the route pass this summary's existing questions into the dedup guard, so asking
          // twice for a quiz from the same summary does not hand back the same questions.
          ...(summaryId ? { summaryId } : {}),
          ...(quizDifficulty === 'mixed' ? { mixCounts: quizMixCounts } : {}),
        }),
        timeoutMs: 300000,
      }, 1);
      const quizData = await quizRes.json();
      if (quizRes.ok && quizData.success) notifyCoinsChanged();

      if (!quizRes.ok || !quizData.success) {
        const coinsShort = readInsufficientCoins(quizRes.status, quizData);
        if (coinsShort) {
          setInsufficientCoins(coinsShort);
          setGeneratingQuiz(false);
          return;
        }
        // Try recovery — quiz might have been created but response lost
        const recoveredQuiz = await recoverQuizFromDB(summaryId);
        if (recoveredQuiz) {
          quizProgress.completeProgress(t('summary.completed'));
          setRelatedQuiz({ ...recoveredQuiz, shuffle_questions: quizShuffleQuestions } as Quiz);
          toast.success(t('common.success'));
          setShowQuizConfig(false);
          setGeneratingQuiz(false);
          return; // ✅ Recovered
        }
        toast.error(quizData.error || t('common.unexpectedError'));
        setGeneratingQuiz(false);
        return;
      }

      // Save the quiz
      const quizPayload: Record<string, unknown> = {
        title: `${t('quiz.quiz')}: ${summary?.title || t('summary.summary')}`,
        questions: quizData.data.questions,
        summaryId,
        show_results: quizShowResults,
        allow_retake: quizAllowRetake,
        // v136: difficulty strategy metadata
        difficulty_mode: quizDifficulty,
        content_scope: quizContentScope,
        shuffle_questions: quizShuffleQuestions,
      };

      // Summary quizzes are independent from courses — do NOT link subject_id

      const saveRes = await fetch('/api/quizzes', {
        method: 'POST',
        headers: await getCachedAuthHeaders(),
        body: JSON.stringify(quizPayload),
      });

      if (saveRes.ok) {
        const saveData = await saveRes.json();
        const savedQuiz = { ...saveData.data, shuffle_questions: quizShuffleQuestions } as Quiz;
        quizProgress.completeProgress(t('summary.completed'));
        setRelatedQuiz(savedQuiz);
        toast.success(t('common.success'));
        setShowQuizConfig(false);
        setGeneratingQuiz(false);
      } else {
        const saveErrData = await saveRes.json().catch(() => ({}));
        console.error('[SummaryView] Quiz save failed:', saveRes.status, saveErrData);
        toast.error(saveErrData.error || t('common.unexpectedError'));
      }
    } catch {
      // Network error — try recovery
      const recoveredQuiz = await recoverQuizFromDB(summaryId);
      if (recoveredQuiz) {
        quizProgress.completeProgress(t('summary.completed'));
        setRelatedQuiz({ ...recoveredQuiz, shuffle_questions: quizShuffleQuestions } as Quiz);
        toast.success(t('common.success'));
        setShowQuizConfig(false);
        setGeneratingQuiz(false);
        return; // ✅ Recovered
      }
      toast.error(t('common.unexpectedError'));
    } finally {
      setGeneratingQuiz(false);
    }
  };

  // -------------------------------------------------------
  // Re-generate quiz
  // -------------------------------------------------------
  const handleRegenerateQuiz = async () => {
    if (!relatedQuiz) return;
    setRegeneratingQuiz(true);

    try {
      const res = await fetchWithRetry('/api/quizzes', {
        method: 'PUT',
        headers: await getCachedAuthHeaders(),
        body: JSON.stringify({ quizId: relatedQuiz.id }),
        timeoutMs: 300000,
      }, 1);
      const data = await res.json();
      if (res.ok && data.success) {
        setRelatedQuiz(data.data as Quiz);
        quizProgress.completeProgress();
        toast.success(t('common.success'));
        setRegeneratingQuiz(false);
        return; // ✅ Success
      }
    } catch {
      // Network error — try recovery
    }

    // ─── RECOVERY ───
    const recoveredQuiz = await recoverQuizFromDB(summaryId);
    if (recoveredQuiz) {
      setRelatedQuiz(recoveredQuiz);
      quizProgress.completeProgress();
      toast.success(t('common.success'));
      setRegeneratingQuiz(false);
      return; // ✅ Recovered
    }

    toast.error(t('common.unexpectedError'));
    setRegeneratingQuiz(false);
  };

  // -------------------------------------------------------
  // Refine/format transcribed text
  // -------------------------------------------------------
  const handleRefineText = async () => {
    if (!summary) return;
    setRefining(true);
    markOpPending('refine');
    const previousContent = summary?.summary_content || '';

    try {
      const res = await fetchWithRetry('/api/gemini/summary', {
        method: 'PUT',
        headers: await getCachedAuthHeaders(),
        body: JSON.stringify({ summaryId }),
        timeoutMs: 300000,
      }, 1);
      const data = await res.json();
      if (res.ok && data.success) {
        announcePartial(data);
        notifyCoinsChanged();
        refineProgress.completeProgress(t('summary.completed'));
        setSummary(data.data as Summary);
        hasValidDataRef.current = true;
        markOpComplete();
        toast.success(t('common.success'));
        setRefining(false);
        return; // ✅ Success — exit loading
      }
      // Server returned an error — try recovery before giving up
    } catch {
      // Network error or timeout — try recovery before giving up
    }

    // ─── RECOVERY: The fetch failed, but the server may have completed the operation ───
    console.log('[handleRefineText] Fetch failed, attempting DB recovery...');
    const recovered = await recoverSummaryFromDB(summaryId, previousContent);
    if (recovered) {
      refineProgress.completeProgress(t('summary.completed'));
      setSummary(recovered);
      hasValidDataRef.current = true;
      markOpComplete();
      toast.success(t('common.success'));
      setRefining(false);
      return; // ✅ Recovered — exit loading
    }

    // Truly failed — all recovery attempts exhausted
    markOpComplete();
    toast.error(t('common.unexpectedError'));
    setRefining(false);
  };

  // -------------------------------------------------------
  // Translate current content to a target language (v135d)
  // -------------------------------------------------------
  const LANGUAGE_LABEL_KEYS: Record<string, string> = {
    ar: 'summary.translateLanguageArabic',
    en: 'summary.translateLanguageEnglish',
    fr: 'summary.translateLanguageFrench',
    es: 'summary.translateLanguageSpanish',
    de: 'summary.translateLanguageGerman',
    tr: 'summary.translateLanguageTurkish',
    ru: 'summary.translateLanguageRussian',
    it: 'summary.translateLanguageItalian',
  };

  const handleTranslate = async (targetLang: string) => {
    if (!summary) return;
    setTranslating(true);
    setTranslateTargetLang(targetLang);
    markOpPending('translate');
    const previousContent = summary?.summary_content || '';

    try {
      const res = await fetchWithRetry('/api/gemini/translate', {
        method: 'PUT',
        headers: await getCachedAuthHeaders(),
        body: JSON.stringify({ summaryId, target_language: targetLang }),
        timeoutMs: 300000,
      }, 1);
      const data = await res.json();
      if (res.ok && data.success) {
        announcePartial(data);
        notifyCoinsChanged();
        translateProgress.completeProgress(t('summary.completed'));
        setSummary(data.data as Summary);
        hasValidDataRef.current = true;
        markOpComplete();
        toast.success(t('summary.translateSuccess'));
        setTranslating(false);
        setTranslateTargetLang(null);
        // Refresh versions list (translate archives a 'previous' version)
        fetchVersions();
        return;
      }
    } catch {
      // Network error — try recovery below
    }

    // Recovery: server may have completed despite lost HTTP response
    console.log('[handleTranslate] Fetch failed, attempting DB recovery...');
    const recovered = await recoverSummaryFromDB(summaryId, previousContent);
    if (recovered) {
      translateProgress.completeProgress(t('summary.completed'));
      setSummary(recovered);
      hasValidDataRef.current = true;
      markOpComplete();
      toast.success(t('summary.translateSuccess'));
      setTranslating(false);
      setTranslateTargetLang(null);
      fetchVersions();
      return;
    }

    markOpComplete();
    toast.error(t('summary.translateError'));
    setTranslating(false);
    setTranslateTargetLang(null);
  };

  // -------------------------------------------------------
  // v135e: Assign this summary/transcription as a lesson (teacher only)
  // -------------------------------------------------------
  const openAssignDialog = useCallback(async () => {
    setAssignDialogOpen(true);
    setAssignSelectedSubject('');
    if (assignSubjects.length === 0) {
      setAssignSubjectsLoading(true);
      try {
        const res = await fetch('/api/teacher/subjects', { headers: await getCachedAuthHeaders() });
        if (res.ok) {
          const data = await res.json();
          setAssignSubjects((data.data as TeacherSubject[]) || []);
        } else {
          console.warn('[openAssignDialog] Failed to fetch subjects:', res.status);
        }
      } catch (err) {
        console.warn('[openAssignDialog] Error:', err);
      } finally {
        setAssignSubjectsLoading(false);
      }
    }
  }, [assignSubjects.length]);

  const handleAssignAsLesson = async () => {
    if (!summary || !assignSelectedSubject) return;
    setAssigning(true);
    try {
      // 1. Create the lesson shell
      const createRes = await fetch('/api/lessons', {
        method: 'POST',
        headers: await getCachedAuthHeaders(),
        body: JSON.stringify({
          subject_id: assignSelectedSubject,
          title: summary.title || t('summary.summary'),
        }),
      });
      const createData = await createRes.json();
      if (!createRes.ok || !createData.lesson?.id) {
        throw new Error(createData.error || 'create failed');
      }
      const lessonId = createData.lesson.id as string;

      // 2. Fill it with the summary content (Markdown → HTML for TipTap)
      const html = markdownToHtml(cleanMarkdownForDisplay(summary.summary_content || ''));
      const updateRes = await fetch(`/api/lessons/${lessonId}`, {
        method: 'PUT',
        headers: await getCachedAuthHeaders(),
        body: JSON.stringify({ content_html: html, summary: summary.title || undefined }),
      });
      if (!updateRes.ok) {
        const updateData = await updateRes.json().catch(() => ({}));
        throw new Error(updateData.error || 'update failed');
      }

      toast.success(t('summary.assignLessonSuccess'));
      setAssignDialogOpen(false);
    } catch (err) {
      console.error('[handleAssignAsLesson] Failed:', err);
      toast.error(t('summary.assignLessonError'));
    } finally {
      setAssigning(false);
    }
  };

  // -------------------------------------------------------
  // Copy content
  // -------------------------------------------------------
  const handleCopyContent = async () => {
    if (!summary?.summary_content) return;
    try {
      await navigator.clipboard.writeText(summary.summary_content);
      setCopied(true);
      toast.success(t('common.copied'));
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Fallback for older browsers
      const textArea = document.createElement('textarea');
      textArea.value = summary.summary_content;
      textArea.style.position = 'fixed';
      textArea.style.left = '-9999px';
      document.body.appendChild(textArea);
      textArea.select();
      try {
        document.execCommand('copy');
        setCopied(true);
        toast.success(t('common.copied'));
        setTimeout(() => setCopied(false), 2000);
      } catch {
        toast.error(t('common.unexpectedError'));
      }
      document.body.removeChild(textArea);
    }
  };

  // -------------------------------------------------------
  // Print handler
  // -------------------------------------------------------
  const handlePrint = () => {
    window.print();
  };

  // -------------------------------------------------------
  // Error state — with retry button (FIX: check error BEFORE loading
  // to prevent stuck loading when error is set but loading is also true)
  // -------------------------------------------------------
  if (error && !loading) {
    return (
      <div className="flex min-h-[60vh] flex-col items-center justify-center gap-4 px-4" dir={direction}>
        <div className="flex h-16 w-16 items-center justify-center rounded-full bg-rose-100 dark:bg-white/15 dark:border dark:border-border">
          <XCircle className="h-8 w-8 text-rose-600 dark:text-rose-300" />
        </div>
        <p className="text-lg font-semibold text-foreground">{error || t('common.unexpectedError')}</p>
        <div className="flex gap-2">
          <Button
            onClick={() => fetchSummary()}
            variant="outline"
            className="gap-2 border-sky-300 text-sky-800 hover:bg-sky-50 dark:border-border dark:text-foreground dark:hover:bg-sky-500/15 dark:bg-white/10 dark:border dark:border-border"
          >
            <RefreshCw className="h-4 w-4" />
            {t('common.retry')}
          </Button>
          <Button
            onClick={onBack}
            variant="outline"
            className="gap-2 border-sky-300 text-sky-800 dark:text-foreground hover:bg-sky-50 dark:hover:bg-sky-900/30 dark:border-border"
          >
            <ChevronLeft className="h-4 w-4" />
            {t('common.back')}
          </Button>
        </div>
      </div>
    );
  }

  // -------------------------------------------------------
  // Error / not-found state — only when loading is done
  // -------------------------------------------------------
  if (!loading && !summary) {
    return (
      <div className="flex min-h-[60vh] flex-col items-center justify-center gap-4 px-4" dir="rtl">
        <p className="text-lg font-semibold text-foreground">{t('common.notFound')}</p>
        <Button onClick={onBack} variant="outline" className="gap-2">
          <ChevronLeft className="h-4 w-4" />
          {t('common.back')}
        </Button>
      </div>
    );
  }

  // -------------------------------------------------------
  // Main view
  // -------------------------------------------------------
  return (
    <motion.div
      initial="hidden"
      animate="visible"
      variants={staggerContainer}
      className="mx-auto max-w-3xl space-y-6 px-4 py-6 overflow-x-hidden"
      dir={direction}
    >
      {/* Header */}
      <motion.div variants={fadeInUp} className="flex items-start gap-3">
        <button
          onClick={onBack}
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-sky-200 text-sky-800 dark:text-foreground hover:bg-sky-50 dark:hover:bg-sky-900/30 transition-colors dark:border-border"
        >
          <ChevronLeft className="h-5 w-5" />
        </button>
        <div className="min-w-0 flex-1">
          {loading ? (
            <>
              <div className="h-6 w-48 animate-pulse rounded bg-sky-100 dark:bg-white/10 dark:bg-white/10 dark:border dark:border-border" />
              <div className="mt-2 h-3 w-20 animate-pulse rounded bg-sky-50 dark:bg-white/10 dark:bg-white/10 dark:border dark:border-border" />
            </>
          ) : (
            <>
              <h1 className="text-xl font-bold text-foreground leading-relaxed">{summary?.title}</h1>
              <p className="text-xs text-muted-foreground mt-1 flex items-center gap-1.5">
                <BookOpen className="h-3 w-3" />
                {t('summary.summary')}
              </p>
            </>
          )}
        </div>
        <div className="flex shrink-0 gap-1.5">
          {/* Delete button — always visible on mobile */}
          <Button
            onClick={() => setDeleteConfirmOpen(true)}
            variant="outline"
            size="sm"
            className="gap-1.5 border-rose-300 text-rose-600 hover:bg-rose-50 print:hidden sm:hidden dark:border-rose-500/30 dark:text-rose-300 dark:hover:bg-rose-500/15"
            title={t('summary.deleteSummary')}
            disabled={deleting}
          >
            {deleting ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Trash2 className="h-4 w-4" />
            )}
          </Button>
          {/* Copy button */}
          <Button
            onClick={handleCopyContent}
            variant="outline"
            size="sm"
            className="gap-1.5 border-sky-300 text-sky-800 dark:text-foreground hover:bg-sky-50 dark:hover:bg-sky-900/30 print:hidden dark:border-border"
            title={t('common.copy')}
          >
            {copied ? (
              <CheckCircle2 className="h-4 w-4 text-sky-600 dark:text-foreground" />
            ) : (
              <Copy className="h-4 w-4" />
            )}
            <span className="hidden sm:inline">{copied ? t('common.copied') : t('common.copy')}</span>
          </Button>
          {/* Print button */}
          <Button
            onClick={handlePrint}
            variant="outline"
            size="sm"
            className="gap-1.5 border-sky-300 text-sky-800 dark:text-foreground hover:bg-sky-50 dark:hover:bg-sky-900/30 print:hidden dark:border-border"
          >
            <Printer className="h-4 w-4" />
            <span className="hidden sm:inline">{t('common.print')}</span>
          </Button>
        </div>
      </motion.div>

      {/* Tab Switcher — Summary / Quiz / Completed */}
      <div className="flex items-center gap-1 rounded-lg border bg-muted/50 p-0.5 print:hidden">
        <button
          onClick={() => setSummaryTab('summary')}
          className={`flex items-center gap-1.5 rounded-md px-3 py-2 text-sm font-medium transition-all ${
            summaryTab === 'summary'
              ? 'bg-sky-100 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-sky-800 dark:text-foreground shadow-sm'
              : 'text-muted-foreground hover:text-foreground hover:bg-muted/50'
          }`}
        >
          <BookOpen className="h-4 w-4" />
          {t('summary.summary')}
        </button>
        <button
          onClick={() => setSummaryTab('quiz')}
          className={`flex items-center gap-1.5 rounded-md px-3 py-2 text-sm font-medium transition-all ${
            summaryTab === 'quiz'
              ? 'bg-teal-100 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-teal-800 dark:text-foreground shadow-sm'
              : 'text-muted-foreground hover:text-foreground hover:bg-muted/50'
          }`}
        >
          <ClipboardList className="h-4 w-4" />
          {t('quiz.quiz')}
        </button>
        <button
          onClick={() => setSummaryTab('completed')}
          className={`flex items-center gap-1.5 rounded-md px-3 py-2 text-sm font-medium transition-all ${
            summaryTab === 'completed'
              ? 'bg-violet-100 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-violet-800 dark:text-foreground shadow-sm'
              : 'text-muted-foreground hover:text-foreground hover:bg-muted/50'
          }`}
        >
          <CheckCircle2 className="h-4 w-4" />
          {t('course.graded')}
        </button>
      </div>

      {/* Summary content card */}
      {summaryTab === 'summary' && (
      <motion.div variants={fadeInUp}>
        <Card className={`${isTranscribed ? 'border-teal-200' : 'border-sky-200'} bg-white shadow-sm print:shadow-none print:border-none`}>
          <CardContent className="p-6 sm:p-8">
            {/* Decorative header */}
            <div className="flex items-center justify-between mb-6 pb-4 border-b border-sky-100 print:hidden">
              <div className="flex items-center gap-3">
                <div className={`flex h-10 w-10 items-center justify-center rounded-xl ${isTranscribed ? 'bg-teal-100 dark:bg-white/15 dark:border dark:border-border' : 'bg-sky-100 dark:bg-white/15 dark:border dark:border-border'}`}>
                  {isTranscribed ? <BookOpen className="h-5 w-5 text-teal-600 dark:text-foreground" /> : <Sparkles className="h-5 w-5 text-sky-700 dark:text-foreground" />}
                </div>
                <div>
                  <h2 className={`text-sm font-bold ${isTranscribed ? 'text-teal-700' : 'text-sky-800'}`}>
                    {isTranscribed ? t('summary.generateFromTranscription') : t('summary.summary')}
                  </h2>
                  <p className={`text-xs ${isTranscribed ? 'text-teal-600/70' : 'text-sky-700/70'}`}>
                    {isTranscribed
                      ? sourceFileType === 'docx'
                        ? t('summary.summaryGenerated')
                        : sourceFileType === 'pdf'
                          ? t('summary.summaryGenerated')
                          : t('summary.summaryGenerated')
                      : sourceFileType === 'docx'
                        ? t('summary.aiProcessing')
                        : sourceFileType === 'pdf'
                          ? t('summary.aiProcessing')
                          : t('summary.aiProcessing')
                    }
                  </p>
                </div>
              </div>
              {/* v135d: Tools cluster — source file, versions, single Tools dropdown */}
              <div className="flex items-center gap-1.5 flex-wrap justify-end">
              {/* Source file download link */}
              {summary?.source_file_url && (
                <a
                  href={summary.source_file_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium text-sky-700 dark:text-foreground hover:bg-sky-50 dark:hover:bg-sky-900/30 hover:border-sky-300 transition-colors dark:hover:border-sky-500/30"
                >
                  <FileText className="h-3.5 w-3.5" />
                  {t('common.download')}
                </a>
              )}
              {/* Versions quick-access button */}
              <button
                onClick={openVersionsDialog}
                disabled={restoringVersion}
                className="flex items-center gap-1.5 rounded-lg border border-violet-200 dark:border-border bg-violet-50/50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm px-2.5 py-1.5 text-xs font-medium text-violet-700 dark:text-foreground transition-colors hover:bg-violet-50 dark:hover:bg-violet-900/25 disabled:opacity-50"
                title={t('summary.versions')}
              >
                {restoringVersion ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <History className="h-3.5 w-3.5" />
                )}
                <span className="hidden sm:inline">{t('summary.versions')}</span>
                {versions.length > 0 && (
                  <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-violet-600 px-1 text-[10px] font-bold text-white dark:bg-white/15 dark:border dark:border-border dark:border dark:border-border dark:text-foreground">
                    {versions.length}
                  </span>
                )}
              </button>
              {/* Tools dropdown — Refine / Summarize / Translate (submenu) / Versions */}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    disabled={regenerating || refining || translating || restoringVersion}
                    className="gap-1.5 text-white shadow-sm h-8 bg-slate-800 hover:bg-slate-900 dark:bg-slate-700 dark:hover:bg-slate-800"
                    size="sm"
                    title={t('summary.toolsMenu')}
                  >
                    {regenerating || refining || translating || restoringVersion ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Sparkles className="h-4 w-4" />
                    )}
                    <span className="hidden sm:inline">
                      {regenerating || refining || translating
                        ? `${t('common.loading')}...`
                        : t('summary.toolsMenu')}
                    </span>
                    <ChevronDown className="h-3 w-3" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-72">
                  <DropdownMenuLabel className="text-xs text-muted-foreground uppercase tracking-wide">
                    {t('summary.toolsMenuDesc')}
                  </DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  {/* Refine — teal, keeps source language */}
                  <DropdownMenuItem
                    onClick={handleRefineText}
                    disabled={refining || translating || regenerating}
                    className="gap-2.5 cursor-pointer py-2.5"
                  >
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-teal-100 dark:bg-white/15 dark:border dark:border-border">
                      <Wand2 className="h-4 w-4 text-teal-600 dark:text-foreground" />
                    </span>
                    <div className="flex flex-col">
                      <span className="font-medium">{t('summary.refineFormat')}</span>
                      <span className="text-xs text-muted-foreground">{t('summary.refineFormatDesc')}</span>
                    </div>
                  </DropdownMenuItem>
                  {/* Summarize — sky, keeps source language */}
                  <DropdownMenuItem
                    onClick={handleRegenerateSummary}
                    disabled={refining || translating || regenerating}
                    className="gap-2.5 cursor-pointer py-2.5"
                  >
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-sky-100 dark:bg-white/15 dark:border dark:border-border">
                      <Sparkles className="h-4 w-4 text-sky-700 dark:text-foreground" />
                    </span>
                    <div className="flex flex-col">
                      <span className="font-medium">{t('summary.summarizeOption')}</span>
                      <span className="text-xs text-muted-foreground">{t('summary.summarizeOptionDesc')}</span>
                    </div>
                  </DropdownMenuItem>
                  {/* Translate — violet, with multi-language submenu */}
                  <DropdownMenuSub>
                    <DropdownMenuSubTrigger
                      disabled={refining || translating || regenerating}
                      className="gap-2.5 cursor-pointer py-2.5"
                    >
                      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-violet-100 dark:bg-white/15 dark:border dark:border-border">
                        <Languages className="h-4 w-4 text-violet-600 dark:text-foreground" />
                      </span>
                      <div className="flex flex-col items-start">
                        <span className="font-medium">{t('summary.translateTo')}</span>
                        <span className="text-xs text-muted-foreground">{t('summary.translateToDesc')}</span>
                      </div>
                    </DropdownMenuSubTrigger>
                    <DropdownMenuSubContent className="w-56">
                      <DropdownMenuLabel className="text-xs text-muted-foreground uppercase tracking-wide">
                        {t('summary.translateTo')}
                      </DropdownMenuLabel>
                      <DropdownMenuSeparator />
                      {([
                        { code: 'ar', key: 'summary.translateLanguageArabic' },
                        { code: 'en', key: 'summary.translateLanguageEnglish' },
                        { code: 'fr', key: 'summary.translateLanguageFrench' },
                        { code: 'es', key: 'summary.translateLanguageSpanish' },
                        { code: 'de', key: 'summary.translateLanguageGerman' },
                        { code: 'tr', key: 'summary.translateLanguageTurkish' },
                        { code: 'ru', key: 'summary.translateLanguageRussian' },
                        { code: 'it', key: 'summary.translateLanguageItalian' },
                      ]).map(({ code, key }) => (
                        <DropdownMenuItem
                          key={code}
                          onClick={() => handleTranslate(code)}
                          disabled={translating}
                          className="gap-2 cursor-pointer"
                        >
                          <Languages className="h-3.5 w-3.5 text-violet-600 dark:text-foreground" />
                          <span>{t(key)}</span>
                          {translateTargetLang === code && translating && (
                            <Loader2 className="h-3.5 w-3.5 animate-spin ms-auto" />
                          )}
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuSubContent>
                  </DropdownMenuSub>
                  <DropdownMenuSeparator />
                  {/* v135e: Assign as lesson — teacher only */}
                  {teacherMode && (
                    <DropdownMenuItem
                      onClick={openAssignDialog}
                      className="gap-2.5 cursor-pointer py-2.5"
                    >
                      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-emerald-100 dark:bg-white/15 dark:border dark:border-border">
                        <GraduationCap className="h-4 w-4 text-emerald-600 dark:text-foreground" />
                      </span>
                      <div className="flex flex-col">
                        <span className="font-medium">{t('summary.assignAsLesson')}</span>
                        <span className="text-xs text-muted-foreground">{t('summary.assignAsLessonDesc')}</span>
                      </div>
                    </DropdownMenuItem>
                  )}
                  {/* Versions — history */}
                  <DropdownMenuItem
                    onClick={openVersionsDialog}
                    className="gap-2.5 cursor-pointer py-2.5"
                  >
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-amber-100 dark:bg-white/15 dark:border dark:border-border">
                      <History className="h-4 w-4 text-amber-600 dark:text-foreground" />
                    </span>
                    <div className="flex flex-col">
                      <span className="font-medium">{t('summary.versions')}</span>
                      <span className="text-xs text-muted-foreground">{t('summary.versionsDesc')}</span>
                    </div>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
              </div>
            </div>

            {/* Markdown content with RTL typography */}
            {regenerating ? (
              <div className="flex flex-col items-center justify-center py-12">
                <StepProgress
                  percent={summaryProgress.progress.percent}
                  phase={summaryProgress.progress.phase}
                  steps={AI_PHASES_SUMMARY}
                  color="sky"
                  mascot="book"
                  title={t('summary.opSummarize')}
                  pleaseWaitText={t('summary.pleaseWait')}
                />
              </div>
            ) : refining ? (
              <div className="flex flex-col items-center justify-center py-12">
                <StepProgress
                  percent={refineProgress.progress.percent}
                  phase={refineProgress.progress.phase}
                  steps={AI_PHASES_REFINE}
                  color="teal"
                  title={t('summary.opRefine')}
                  pleaseWaitText={t('summary.pleaseWait')}
                />
              </div>
            ) : translating ? (
              <div className="flex flex-col items-center justify-center py-12">
                <StepProgress
                  percent={translateProgress.progress.percent}
                  phase={translateProgress.progress.phase}
                  steps={AI_PHASES_TRANSLATE}
                  color="violet"
                  title={
                    translateTargetLang
                      ? t('summary.translatingTo', { lang: t(LANGUAGE_LABEL_KEYS[translateTargetLang] || 'summary.translateTo') })
                      : t('summary.opTranslate')
                  }
                  pleaseWaitText={t('summary.pleaseWait')}
                />
              </div>
            ) : loading ? (
              <div className="space-y-3 py-4">
                <div className="h-4 w-full animate-pulse rounded bg-sky-50 dark:bg-white/10 dark:bg-white/10 dark:border dark:border-border" />
                <div className="h-4 w-5/6 animate-pulse rounded bg-sky-50 dark:bg-white/10 dark:bg-white/10 dark:border dark:border-border" />
                <div className="h-4 w-4/6 animate-pulse rounded bg-sky-50 dark:bg-white/10 dark:bg-white/10 dark:border dark:border-border" />
                <div className="h-4 w-full animate-pulse rounded bg-sky-50 dark:bg-white/10 dark:bg-white/10 dark:border dark:border-border" />
                <div className="h-4 w-3/4 animate-pulse rounded bg-sky-50 dark:bg-white/10 dark:bg-white/10 dark:border dark:border-border" />
                <div className="h-4 w-5/6 animate-pulse rounded bg-sky-50 dark:bg-white/10 dark:bg-white/10 dark:border dark:border-border" />
              </div>
            ) : (
              <div className="prose-summary" dir={summaryDir}>
                <ReactMarkdown>{cleanMarkdownForDisplay(summary?.summary_content || '')}</ReactMarkdown>
              </div>
            )}
          </CardContent>
        </Card>
      </motion.div>
      )}

      {/* Quiz Section */}
      {summaryTab === 'quiz' && (
      <motion.div variants={fadeInUp}>
        <Card className="border-teal-200 bg-white shadow-sm print:hidden dark:bg-none dark:bg-card">
          <CardContent className="p-6">
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-teal-100 dark:bg-white/15 dark:border dark:border-border dark:bg-white/15 dark:border dark:border-border dark:border dark:border-border">
                  <ClipboardList className="h-5 w-5 text-teal-600 dark:text-foreground" />
                </div>
                <div>
                  <h2 className="text-sm font-bold text-teal-700 dark:text-foreground">{t('quiz.quiz')}</h2>
                  <p className="text-xs text-teal-600/70">
                    {relatedQuiz
                      ? `${relatedQuiz.questions?.length || 0} ${t('quiz.question')}`
                      : t('summary.generateQuiz')}
                  </p>
                </div>
              </div>
              {relatedQuiz && (
                <Button
                  onClick={handleRegenerateQuiz}
                  disabled={regeneratingQuiz}
                  variant="ghost"
                  size="sm"
                  className="gap-1.5 text-teal-600 hover:text-teal-700 hover:bg-teal-50 dark:text-foreground dark:hover:text-foreground dark:hover:bg-teal-500/15 dark:bg-white/10 dark:border dark:border-border"
                  title={t('quiz.editQuiz')}
                >
                  {regeneratingQuiz ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <RefreshCw className="h-4 w-4" />
                  )}
                  <span className="hidden sm:inline">{regeneratingQuiz ? `${t('common.loading')}...` : t('quiz.editQuiz')}</span>
                </Button>
              )}
            </div>

            {relatedQuiz ? (
              <div className="space-y-3">
                {/* Quiz info */}
                <div className="flex flex-col gap-3 p-3 rounded-lg bg-teal-50/70 border border-teal-100 dark:bg-teal-600 dark:border-border dark:bg-teal-600">
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-teal-800 dark:text-white break-words">{relatedQuiz.title}</p>
                    <div className="flex items-center gap-1.5 mt-1 flex-wrap text-xs text-teal-600 dark:text-white">
                      <span>
                        {relatedQuiz.questions?.length || 0} {t('quiz.question')}
                      </span>
                      <span className="text-teal-400">•</span>
                      <span>
                        {relatedQuiz.questions?.filter(q => q.type === 'mcq').length || 0} {t('quiz.questionTypes.mcq')}
                      </span>
                      <span className="text-teal-400">•</span>
                      <span>
                        {relatedQuiz.questions?.filter(q => q.type === 'boolean').length || 0} {t('quiz.questionTypes.trueFalse')}
                      </span>
                      <span className="text-teal-400">•</span>
                      <span>
                        {relatedQuiz.questions?.filter(q => q.type === 'completion').length || 0} {t('quiz.questionTypes.completion')}
                      </span>
                      <span className="text-teal-400">•</span>
                      <span>
                        {relatedQuiz.questions?.filter(q => q.type === 'matching').length || 0} {t('quiz.questionTypes.matching')}
                      </span>
                    </div>
                  </div>
                  <Button
                    onClick={() => onViewQuiz?.(relatedQuiz.id)}
                    className="gap-1.5 bg-teal-600 hover:bg-teal-700 text-white shrink-0 w-full sm:w-auto self-start dark:bg-teal-600 dark:text-white"
                    size="sm"
                  >
                    <Play className="h-4 w-4" />
                    {t('quiz.startQuiz')}
                  </Button>
                </div>
              </div>
            ) : generatingQuiz ? (
              <div className="flex flex-col items-center justify-center py-8">
                <StepProgress
                  percent={quizProgress.progress.percent}
                  phase={quizProgress.progress.phase}
                  steps={AI_PHASES_QUIZ}
                  color="teal"
                  pleaseWaitText={t('summary.pleaseWait')}
                />
              </div>
            ) : showQuizConfig ? (
              <div className="space-y-4">
                {/* v136: Difficulty strategy (level / mix / content scope) */}
                <DifficultySelector
                  difficulty={quizDifficulty}
                  onDifficultyChange={setQuizDifficulty}
                  mixCounts={quizMixCounts}
                  onMixCountsChange={setQuizMixCounts}
                  contentScope={quizContentScope}
                  onContentScopeChange={setQuizContentScope}
                  disabled={generatingQuiz}
                />

                {/* v136-fix: question types & counts stay visible in EVERY difficulty mode, including mixed (they define the quiz total) */}
                <div className="space-y-2">
                  <label className="text-sm font-medium text-foreground">{t('quiz.questionCount')}</label>
                  {([
                    { key: 'mcq' as const, label: t('quiz.questionTypes.mcq'), icon: <ListChecks className="h-4 w-4" /> },
                    { key: 'boolean' as const, label: t('quiz.questionTypes.trueFalse'), icon: <CheckCircle2 className="h-4 w-4" /> },
                    { key: 'completion' as const, label: t('quiz.questionTypes.completion'), icon: <Type className="h-4 w-4" /> },
                    { key: 'matching' as const, label: t('quiz.questionTypes.matching'), icon: <Link2 className="h-4 w-4" /> },
                  ]).map((qt) => (
                    <div key={qt.key} className="flex items-center justify-between gap-3 rounded-lg border bg-card p-2.5">
                      <div className="flex items-center gap-2 text-sm font-medium text-foreground">
                        {qt.icon}
                        {qt.label}
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          onClick={() => setQuizConfigTypes(prev => ({ ...prev, [qt.key]: Math.max(0, prev[qt.key] - 1) }))}
                          className="flex h-6 w-6 items-center justify-center rounded border text-muted-foreground hover:bg-muted transition-colors text-xs"
                        >
                          -
                        </button>
                        <span className="w-6 text-center text-sm font-bold text-foreground">{quizConfigTypes[qt.key]}</span>
                        <button
                          onClick={() => setQuizConfigTypes(prev => ({ ...prev, [qt.key]: prev[qt.key] + 1 }))}
                          className="flex h-6 w-6 items-center justify-center rounded border text-muted-foreground hover:bg-muted transition-colors text-xs"
                        >
                          +
                        </button>
                      </div>
                    </div>
                  ))}
                </div>

                {/* v135e: Quiz settings — single toggle menu (show results / retake / shuffle) */}
                <div className="space-y-2">
                  <label className="text-sm font-medium text-foreground">{t('quiz.quizSettings')}</label>
                  <div className="flex items-center justify-between rounded-lg border bg-card p-2.5">
                    <div className="flex flex-col">
                      <span className="text-sm font-medium text-foreground">{t('quiz.showResultsAfter')}</span>
                      <span className="text-xs text-muted-foreground">{t('quiz.showReviewDesc')}</span>
                    </div>
                    <Switch
                      checked={quizShowResults}
                      onCheckedChange={setQuizShowResults}
                      className="data-[state=checked]:bg-teal-600"
                    />
                  </div>
                  <div className="flex items-center justify-between rounded-lg border bg-card p-2.5">
                    <span className="text-sm font-medium text-foreground">{t('quiz.allowRetake')}</span>
                    <Switch
                      checked={quizAllowRetake}
                      onCheckedChange={setQuizAllowRetake}
                      className="data-[state=checked]:bg-teal-600"
                    />
                  </div>
                  <div className="flex items-center justify-between rounded-lg border bg-card p-2.5">
                    <span className="text-sm font-medium text-foreground">{t('quiz.shuffleQuestions')}</span>
                    <Switch
                      checked={quizShuffleQuestions}
                      onCheckedChange={setQuizShuffleQuestions}
                      className="data-[state=checked]:bg-teal-600"
                    />
                  </div>
                </div>

                {/* Confirm / Cancel */}
                <div className="flex gap-2">
                  <Button
                    onClick={handleGenerateQuiz}
                    disabled={generatingQuiz || (quizDifficulty === 'mixed'
                      ? mixTotal(quizMixCounts) === 0
                      : (quizConfigTypes.mcq + quizConfigTypes.boolean + quizConfigTypes.completion + quizConfigTypes.matching === 0))}
                    className="gap-1.5 bg-teal-600 hover:bg-teal-700 text-white dark:bg-teal-600 dark:text-white"
                    size="sm"
                  >
                    <ClipboardList className="h-4 w-4" />
                    {t('common.confirm')}
                  </Button>
                  <Button
                    onClick={() => setShowQuizConfig(false)}
                    variant="outline"
                    size="sm"
                    className="border-teal-300 text-teal-700 dark:text-white hover:bg-teal-50 dark:hover:bg-teal-900/30 dark:border-border"
                  >
                    {t('common.cancel')}
                  </Button>
                </div>
              </div>
            ) : (
              <div className="flex flex-col items-center justify-center py-6 gap-3">
                <div className="flex h-12 w-12 items-center justify-center rounded-full bg-teal-50 dark:bg-white/15 dark:bg-white/15">
                  <ClipboardList className="h-6 w-6 text-teal-400" />
                </div>
                <p className="text-sm text-muted-foreground">{t('quiz.noQuizzesDesc')}</p>
                <Button
                  onClick={() => {
                    setQuizConfigTypes({ mcq: 2, boolean: 2, completion: 2, matching: 2 });
                    setQuizShowResults(true);
                    setQuizAllowRetake(true);
                    setQuizShuffleQuestions(true);
                    setShowQuizConfig(true);
                  }}
                  disabled={generatingQuiz}
                  className="gap-1.5 bg-teal-600 hover:bg-teal-700 text-white dark:bg-teal-600 dark:text-white"
                  size="sm"
                >
                  <ClipboardList className="h-4 w-4" />
                  {t('quiz.createQuiz')}
                </Button>
              </div>
            )}

          </CardContent>
        </Card>
      </motion.div>
      )}

      {/* Completed Quizzes Tab */}
      {summaryTab === 'completed' && (
      <motion.div variants={fadeInUp}>
        <Card className="border-violet-200 bg-white shadow-sm print:hidden dark:bg-none dark:bg-card">
          <CardContent className="p-6">
            <div className="flex items-center gap-3 mb-4">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-violet-100 dark:bg-white/15 dark:bg-white/15">
                <CheckCircle2 className="h-5 w-5 text-violet-600 dark:text-white" />
              </div>
              <div>
                <h2 className="text-sm font-bold text-violet-700 dark:text-white">{t('quiz.quizCompleted')}</h2>
                <p className="text-xs text-violet-600/70">
                  {studentScore
                    ? t('quiz.quizCompleted')
                    : t('quiz.noQuizzesDesc')}
                </p>
              </div>
            </div>

            {studentScore ? (
              <div className="space-y-3">
                <div className="flex items-center justify-between rounded-lg border border-violet-100 bg-violet-50/30 p-3 dark:border-border dark:bg-teal-600 dark:bg-teal-600">
                  <div className="flex items-center gap-3">
                    <div className="flex h-8 w-8 items-center justify-center rounded-full bg-violet-100 text-violet-700 text-xs font-bold dark:bg-white/15 dark:text-white dark:bg-white/15">
                      <CheckCircle2 className="h-4 w-4" />
                    </div>
                    <div>
                      <p className="text-sm font-medium text-foreground">
                        {relatedQuiz?.title || studentScore.quiz_title || t('summary.generateQuiz')}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {studentScore.score} / {studentScore.total} — {Math.round((studentScore.score / studentScore.total) * 100)}%
                      </p>
                    </div>
                  </div>
                  <div className="text-start">
                    <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium ${studentScore.score / studentScore.total >= 0.5 ? 'bg-teal-100 dark:bg-white/15 dark:border dark:border-border text-teal-700' : 'bg-red-100 dark:bg-white/15 dark:border dark:border-border text-red-700'}`}>
                      <CheckCircle2 className="h-3 w-3" />
                      {t('course.graded')}
                    </span>
                  </div>
                </div>
                {relatedQuiz && (
                <Button
                  onClick={() => onViewQuiz?.(relatedQuiz.id, true)}
                  className="gap-1.5 bg-violet-600 hover:bg-violet-700 text-white w-full sm:w-auto dark:bg-white/10 dark:border dark:border-border dark:text-foreground"
                  size="sm"
                >
                  <Eye className="h-4 w-4" />
                  {t('quiz.reviewMode')}
                </Button>
                )}
              </div>
            ) : (
              <div className="flex flex-col items-center justify-center py-8 text-center">
                <CheckCircle2 className="h-12 w-12 text-violet-200 mb-3" />
                <p className="text-sm text-muted-foreground">{t('quiz.noQuizzesDesc')}</p>
                {relatedQuiz && !studentScore && (
                  <Button
                    onClick={() => setSummaryTab('quiz')}
                    variant="outline"
                    size="sm"
                    className="mt-3 gap-1.5 border-violet-300 text-violet-700 dark:text-foreground hover:bg-violet-50 dark:hover:bg-violet-900/30 dark:border-border"
                  >
                    <Play className="h-4 w-4" />
                    {t('quiz.startQuiz')}
                  </Button>
                )}
              </div>
            )}
          </CardContent>
        </Card>
      </motion.div>
      )}

      {/* ─── Versions History Dialog — beautiful version browser ─── */}
      <Dialog open={versionsDialogOpen} onOpenChange={setVersionsDialogOpen}>
        <DialogContent dir={direction} className="max-w-lg max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2.5 text-violet-800 dark:text-foreground">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-violet-100 dark:bg-white/15 dark:border dark:border-border">
                <History className="h-4.5 w-4.5 text-violet-600 dark:text-foreground" />
              </span>
              <span>{t('summary.versions')}</span>
              {versions.length > 0 && (
                <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-violet-600 px-1.5 text-[11px] font-bold text-white dark:bg-white/15 dark:border dark:border-border dark:border dark:border-border dark:text-foreground">
                  {versions.length}
                </span>
              )}
            </DialogTitle>
            <DialogDescription>{t('summary.versionsDesc')}</DialogDescription>
          </DialogHeader>

          <div className="space-y-2.5">
            {/* Current version card */}
            <div className="rounded-xl border-2 border-violet-200 dark:border-border bg-violet-50/40 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm p-3.5">
              <div className="flex items-center justify-between gap-2 mb-2">
                <span className="inline-flex items-center gap-1 rounded-full bg-violet-600 px-2.5 py-0.5 text-[11px] font-bold text-white dark:bg-white/10 dark:border dark:border-border dark:text-foreground">
                  <CheckCircle2 className="h-3 w-3" />
                  {t('summary.currentVersion')}
                </span>
                <span className="text-[11px] text-muted-foreground">
                  {(summary?.updated_at || summary?.created_at) ? formatVersionWhen(summary.updated_at || summary.created_at || '') : ''}
                </span>
              </div>
              <p className="text-xs leading-relaxed text-muted-foreground mb-2.5 line-clamp-2">
                {previewVersionText(summary?.summary_content || '')}
              </p>
              <button
                onClick={handleCopyContent}
                className="flex items-center gap-1.5 rounded-lg border border-violet-200 dark:border-border px-2.5 py-1.5 text-[11px] font-medium text-violet-700 dark:text-foreground hover:bg-violet-100 dark:bg-white/15 dark:border dark:border-border dark:hover:bg-violet-900/30 transition-colors"
              >
                {copied ? <CheckCircle2 className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                {copied ? t('common.copied') : t('common.copy')}
              </button>
            </div>

            {/* Archived versions list */}
            {versionsLoading ? (
              <div className="flex items-center justify-center gap-2 py-8">
                <Loader2 className="h-5 w-5 animate-spin text-violet-600 dark:text-foreground" />
                <span className="text-sm text-muted-foreground">{t('common.loading')}...</span>
              </div>
            ) : versions.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2 py-8 text-center">
                <div className="flex h-12 w-12 items-center justify-center rounded-full bg-muted">
                  <History className="h-6 w-6 text-muted-foreground/50" />
                </div>
                <p className="text-sm text-muted-foreground">{t('summary.noVersions')}</p>
                <p className="text-xs text-muted-foreground/70">{t('summary.noVersionsHint')}</p>
              </div>
            ) : (
              versions.map((v) => {
                const isConfirming = restoreVersionId === v.id;
                const sourceLabel =
                  v.source_op === 'initial' ? t('summary.versionSourceInitial') :
                  v.source_op === 'regenerate' ? t('summary.versionSourceRegenerate') :
                  v.source_op === 'refine' ? t('summary.versionSourceRefine') :
                  v.source_op === 'translate' ? t('summary.versionSourceTranslate') :
                  v.source_op === 'restore' ? t('summary.versionSourceRestore') : '';
                return (
                  <div
                    key={v.id}
                    className={`rounded-xl border p-3.5 transition-colors ${
                      isConfirming
                        ? 'border-sky-300 dark:border-border bg-sky-50/50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm'
                        : 'border-border bg-card hover:border-violet-200 dark:hover:border-violet-800/60'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 mb-1.5">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                          v.version_label === 'original'
                            ? 'bg-amber-100 dark:bg-white/10 text-amber-700 dark:text-foreground'
                            : 'bg-slate-100 dark:bg-slate-800/60 text-slate-600 dark:text-slate-300'
                        }`}>
                          {v.version_label === 'original' ? <Sparkles className="h-3 w-3" /> : <History className="h-3 w-3" />}
                          {v.version_label === 'original' ? t('summary.versionLabelOriginal') : t('summary.versionLabelPrevious')}
                        </span>
                        {sourceLabel && (
                          <span className="text-[11px] text-muted-foreground">• {sourceLabel}</span>
                        )}
                      </div>
                      <span className="text-[11px] text-muted-foreground shrink-0">
                        {formatVersionWhen(v.created_at)}
                      </span>
                    </div>
                    <p className="text-xs leading-relaxed text-muted-foreground mb-2.5 line-clamp-2">
                      {previewVersionText(v.content)}
                    </p>
                    {/* Restore — single click arms confirm, second click restores */}
                    <button
                      onClick={() => {
                        if (isConfirming) {
                          handleRestoreVersion(v.id);
                        } else {
                          setRestoreVersionId(v.id);
                          // Auto-disarm after 3.5s
                          if (confirmArmTimer.current) clearTimeout(confirmArmTimer.current);
                          confirmArmTimer.current = setTimeout(() => setRestoreVersionId(null), 3500);
                        }
                      }}
                      disabled={restoringVersion}
                      className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition-colors disabled:opacity-50 ${
                        isConfirming
                          ? 'border-sky-600 bg-sky-600 text-white hover:bg-sky-700 dark:bg-sky-600 dark:text-white'
                          : 'border-border text-foreground hover:bg-muted'
                      }`}
                    >
                      {restoringVersion && isConfirming ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <RotateCcw className="h-3.5 w-3.5" />
                      )}
                      {isConfirming ? t('summary.restoreConfirmShort') : t('summary.restoreVersion')}
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </DialogContent>
      </Dialog>

      {/* v135e: Assign as Lesson Dialog (teacher only) */}
      <Dialog open={assignDialogOpen} onOpenChange={setAssignDialogOpen}>
        <DialogContent showCloseButton={false} dir={direction} className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2.5 text-emerald-800 dark:text-foreground">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-100 dark:bg-white/15 dark:border dark:border-border">
                <GraduationCap className="h-4.5 w-4.5 text-emerald-600 dark:text-foreground" />
              </span>
              <span>{t('summary.assignAsLesson')}</span>
            </DialogTitle>
            <DialogDescription>{t('summary.assignAsLessonDesc')}</DialogDescription>
          </DialogHeader>

          <div className="space-y-3">
            {/* Summary title preview */}
            <div className="rounded-lg border bg-muted/40 px-3 py-2">
              <p className="text-xs text-muted-foreground">{t('summary.summaryTitle')}</p>
              <p className="text-sm font-medium text-foreground truncate">{summary?.title}</p>
            </div>

            {/* Subject picker */}
            <div className="space-y-1.5">
              <label className="text-sm font-medium text-foreground">{t('summary.assignPickCourse')}</label>
              {assignSubjectsLoading ? (
                <div className="flex items-center gap-2 rounded-lg border bg-card px-3 py-3">
                  <Loader2 className="h-4 w-4 animate-spin text-emerald-600 dark:text-foreground" />
                  <span className="text-sm text-muted-foreground">{t('common.loading')}...</span>
                </div>
              ) : assignSubjects.length === 0 ? (
                <div className="rounded-lg border border-dashed px-3 py-4 text-center">
                  <p className="text-sm text-muted-foreground">{t('summary.assignNoCourses')}</p>
                </div>
              ) : (
                <div className="max-h-56 space-y-1.5 overflow-y-auto pe-1">
                  {assignSubjects.map((subject) => (
                    <button
                      key={subject.id}
                      onClick={() => setAssignSelectedSubject(subject.id)}
                      className={`flex w-full items-center justify-between gap-2 rounded-lg border px-3 py-2.5 text-start transition-colors ${
                        assignSelectedSubject === subject.id
                          ? 'border-emerald-500 bg-emerald-50 dark:bg-white/10'
                          : 'border-border bg-card hover:bg-muted/50'
                      }`}
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <span
                          className="h-3 w-3 shrink-0 rounded-full"
                          style={{ backgroundColor: subject.color || '#10b981' }}
                        />
                        <span className="truncate text-sm font-medium text-foreground">{subject.name}</span>
                      </span>
                      {assignSelectedSubject === subject.id && (
                        <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600 dark:text-foreground" />
                      )}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Actions */}
            <div className="flex gap-2 justify-end pt-1">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setAssignDialogOpen(false)}
                disabled={assigning}
              >
                {t('common.cancel')}
              </Button>
              <Button
                size="sm"
                onClick={handleAssignAsLesson}
                disabled={assigning || !assignSelectedSubject}
                className="gap-1.5 bg-emerald-600 hover:bg-emerald-700 text-white dark:bg-emerald-600 dark:text-white"
              >
                {assigning ? <Loader2 className="h-4 w-4 animate-spin" /> : <GraduationCap className="h-4 w-4" />}
                {t('summary.assignConfirm')}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Delete Quiz Confirmation Dialog */}
      <AlertDialog open={deleteQuizConfirmOpen} onOpenChange={setDeleteQuizConfirmOpen}>
        <AlertDialogContent dir={direction}>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('summary.deleteQuizTitle')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('summary.deleteQuizConfirm')}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="flex-row gap-2 justify-end">
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => { e.preventDefault(); handleDeleteQuiz(); }}
              disabled={deletingQuiz}
              className="bg-rose-600 hover:bg-rose-700 text-white dark:bg-rose-500/20 dark:backdrop-blur-md dark:border dark:border-rose-500/30 dark:text-rose-300"
            >
              {deletingQuiz ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
              {t('common.delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Delete Summary Confirmation Dialog */}
      <AlertDialog open={deleteConfirmOpen} onOpenChange={setDeleteConfirmOpen}>
        <AlertDialogContent dir={direction}>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('summary.confirmDelete')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('summary.deleteSummaryConfirm', { title: summary?.title || '' })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="flex-row gap-2 justify-end">
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => { e.preventDefault(); handleDeleteSummary(); }}
              disabled={deleting}
              className="bg-rose-600 hover:bg-rose-700 text-white dark:bg-rose-500/20 dark:backdrop-blur-md dark:border dark:border-rose-500/30 dark:text-rose-300"
            >
              {deleting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
              {t('common.delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <InsufficientCoinsDialog
        info={insufficientCoins}
        onClose={() => setInsufficientCoins(null)}
        onGoToCoins={() => { setInsufficientCoins(null); goToCoins(); }}
      />

      {/* Scroll to Top Button */}
      <ScrollToTopButton />
    </motion.div>
  );
}

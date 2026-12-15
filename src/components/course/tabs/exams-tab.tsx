'use client';

import { tr } from '@/lib/tr';
import { useState, useEffect, useCallback, type ReactNode } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
// xlsx is dynamically imported in handleExportQuizResults to reduce initial bundle size
import {
  ClipboardList,
  Loader2,
  Trash2,
  Play,
  Calendar,
  Clock,
  Trophy,
  Eye,
  EyeOff,
  RotateCcw,
  Shuffle,
  Eye as EyeIcon,
  Settings,

  Pencil,
  Plus,
  X,
  CheckCircle2,
  PenLine,
  GripVertical,
  Minus,
  Download,
  Users,
  AlertTriangle,
  Database,
  Copy,
  FileText,
  FolderOpen,
  Sparkles,
  ListChecks,
  Type,
  Link2,
  BookOpen,
  Check,
  Lock,
} from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { toast } from 'sonner';
import { Switch } from '@/components/ui/switch';
import { getCachedAuthHeaders } from '@/lib/client-auth';
import { looksGarbled } from '@/lib/pdf-client';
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
import { Badge } from '@/components/ui/badge';
import { useAppStore } from '@/stores/app-store';
import type { UserProfile, Subject, Quiz, QuizQuestion, Score, SubjectFile, QuestionBank, BankQuestion, QuizDifficultyMode, QuizContentScope } from '@/lib/types';
import { DifficultySelector, DEFAULT_MIX_COUNTS, type DifficultyMode, type DifficultyMixCounts, type ContentScope } from '@/components/shared/difficulty-selector';
import { useTranslations } from '@/i18n/use-translations';
import MascotLoader from '@/components/shared/mascot-loader';
import { readInsufficientCoins, InsufficientCoinsError, type InsufficientCoinsInfo } from '@/lib/coins/insufficient';
import InsufficientCoinsDialog from '@/components/shared/insufficient-coins-dialog';
import { useGoToCoins } from '@/hooks/use-go-to-coins';

// -------------------------------------------------------
// Props
// -------------------------------------------------------
interface ExamsTabProps {
  /** Set by the course page when the teacher pressed «إنشاء اختبار الدرس/الوحدة» elsewhere. */
  prefill?: { lesson_id?: string; unit_id?: string; label?: string } | null;
  onPrefillUsed?: () => void;
  profile: UserProfile;
  role: 'teacher' | 'student';
  subjectId: string;
  subject: Subject;
  teacherName: string;
}

// -------------------------------------------------------
// Sub-tab type
// -------------------------------------------------------
type ExamSubTab = 'active' | 'scheduled' | 'finished';

// -------------------------------------------------------
// Animation variants
// -------------------------------------------------------
const containerVariants = {
  hidden: { opacity: 0 },
  visible: {
    opacity: 1,
    transition: { staggerChildren: 0.06 },
  },
};

const itemVariants = {
  hidden: { opacity: 0, y: 16 },
  visible: { opacity: 1, y: 0, transition: { duration: 0.35, ease: 'easeOut' as const } },
};

// -------------------------------------------------------
// Helpers
// -------------------------------------------------------
function formatDate(dateStr: string, locale: string = 'ar'): string {
  try {
    return new Date(dateStr).toLocaleDateString(locale === 'en' ? 'en-US' : 'ar-SA', { year: 'numeric', month: 'short', day: 'numeric' });
  } catch { return dateStr; }
}

function scorePercentage(score: number, total: number): number {
  if (total === 0) return 0;
  return Math.round((score / total) * 100);
}

// -------------------------------------------------------
// Safe local-time date parser
// Avoids timezone ambiguity when parsing "YYYY-MM-DDTHH:MM"
// strings (some browsers treat them as UTC, others as local).
// Using the Date constructor with numeric args guarantees local time.
// -------------------------------------------------------
function parseLocalDateTime(dateStr: string | undefined, timeStr?: string | null | undefined): Date | null {
  try {
    if (!dateStr) return null;
    const datePart = dateStr.trim();
    const timePart = (timeStr || '23:59').trim();
    const [y, m, d] = datePart.split('-').map(Number);
    const timeTokens = timePart.split(':').map(Number);
    const h = timeTokens[0] ?? 23;
    const min = timeTokens[1] ?? 59;
    if (isNaN(y) || isNaN(m) || isNaN(d) || isNaN(h) || isNaN(min)) return null;
    const dt = new Date(y, m - 1, d, h, min, 0, 0);
    if (isNaN(dt.getTime())) return null;
    return dt;
  } catch { return null; }
}

// -------------------------------------------------------
// Compute the quiz end time: scheduled_time + duration
// If duration is not set, end time = scheduled start time
// (a quiz without duration ends instantly once it starts)
// -------------------------------------------------------
function getQuizEndTime(quiz: Quiz): Date | null {
  const start = parseLocalDateTime(quiz.scheduled_date, quiz.scheduled_time ?? null);
  if (!start) return null;
  if (quiz.duration && quiz.duration > 0) {
    return new Date(start.getTime() + quiz.duration * 60_000);
  }
  return start;
}

// -------------------------------------------------------
// Countdown timer for scheduled quizzes
// -------------------------------------------------------
function QuizCountdown({ scheduledDate, scheduledTime }: { scheduledDate: string; scheduledTime?: string }) {
  const { t } = useTranslations();
  const [remaining, setRemaining] = useState<{ d: number; h: number; m: number; s: number } | null>(null);
  const [started, setStarted] = useState(false);

  useEffect(() => {
    const target = parseLocalDateTime(scheduledDate, scheduledTime || '00:00');
    if (!target) return;

    const tick = () => {
      const diff = target.getTime() - Date.now();
      if (diff <= 0) {
        setStarted(true);
        setRemaining(null);
        return;
      }
      setStarted(false);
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
  }, [scheduledDate, scheduledTime]);

  if (started) {
    return (
      <div className="flex items-center gap-1.5 mt-2 p-2 rounded-lg bg-sky-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm border border-sky-200 dark:border-border">
        <Play className="h-3.5 w-3.5 text-sky-600 dark:text-foreground" />
        <span className="text-xs font-bold text-sky-700 dark:text-foreground">{t('exams.availableNow')}</span>
      </div>
    );
  }

  if (!remaining) return null;

  const parts: string[] = [];
  if (remaining.d > 0) parts.push(t('exams.dayUnit', { n: remaining.d }));
  if (remaining.h > 0 || remaining.d > 0) parts.push(t('exams.hourUnit', { n: remaining.h }));
  if (remaining.m > 0 || remaining.h > 0 || remaining.d > 0) parts.push(t('exams.minuteUnit', { n: remaining.m }));
  parts.push(t('exams.secondUnit', { n: remaining.s }));

  return (
    <div className="flex items-center gap-1.5 mt-2 p-2 rounded-lg bg-amber-50 dark:bg-white/10 border border-amber-200 dark:border-border">
      <Clock className="h-3.5 w-3.5 text-amber-600 dark:text-foreground animate-pulse" />
      <span className="text-xs font-semibold text-amber-700 dark:text-foreground">
        {t('exams.startsIn')} {parts.join(` ${t('exams.and')} `)}
      </span>
    </div>
  );
}

/**
 * Determines if a quiz belongs in the "finished" tab.
 * A quiz is considered finished if:
 * 1. The explicit `is_finished` flag is set, OR
 * 2. The quiz's end time (start + duration) has passed AND the teacher has not set is_finished=false explicitly
 * This ensures expired quizzes automatically move to the finished tab
 * while still allowing teachers to manually control the state.
 */
function isQuizFinished(quiz: Quiz): boolean {
  if (!quiz) return false;
  if (quiz.is_finished) return true;
  // Auto-classify expired quizzes (end time has passed) as finished
  if (quiz.scheduled_date && !quiz.is_finished) {
    const endTime = getQuizEndTime(quiz);
    if (endTime && endTime < new Date()) return true;
  }
  return false;
}

/**
 * Determines if a quiz's end time (start + duration) has passed.
 * Used ONLY for display badges, not for tab classification.
 */
function isQuizExpired(quiz: Quiz): boolean {
  if (!quiz || !quiz.scheduled_date) return false;
  const endTime = getQuizEndTime(quiz);
  if (!endTime) return false;
  return endTime < new Date();
}

// -------------------------------------------------------
// Main Component
// -------------------------------------------------------
export default function ExamsTab({ profile, role, subjectId, subject, prefill, onPrefillUsed }: ExamsTabProps) {
  const { setViewingQuizId, justCompletedQuizIds, addJustCompletedQuiz } = useAppStore();
  const { t, direction, locale } = useTranslations();

  // Option letter labels: أ, ب, ج, د... (Arabic) or A, B, C, D... (English)
  const arabicLetters = ['أ','ب','ج','د','هـ','و','ز','ح','ط','ي','ك','ل','م','ن','س','ع','ف','ص','ق','ر','ش','ت','ث','خ','ذ','ض','ظ','غ'];
  const getOptionLabel = (idx: number) => {
    if (locale === 'ar') return arabicLetters[idx] || String(idx + 1);
    return String.fromCharCode(65 + idx); // A, B, C, D...
  };

  // ─── Sub-tab ───
  const [subTab, setSubTab] = useState<ExamSubTab>('active');


  // ─── Data ───
  const [quizzes, setQuizzes] = useState<Quiz[]>([]);
  const [scores, setScores] = useState<Score[]>([]);
  const [subjectStudents, setSubjectStudents] = useState<UserProfile[]>([]);
  const [loading, setLoading] = useState(true);

  // ─── Create / Edit quiz modal ───
  const [quizModalOpen, setQuizModalOpen] = useState(false);
  const [editingQuiz, setEditingQuiz] = useState<Quiz | null>(null);
  const [quizInputMode, setQuizInputMode] = useState<'manual' | 'ai-file' | 'bank'>('manual');
  const [quizTitle, setQuizTitle] = useState('');
  // «إنشاء اختبار الدرس/الوحدة» pre-fills the quiz with the lesson or unit it belongs to.
  const [quizLessonId, setQuizLessonId] = useState<string | null>(null);
  const [quizUnitId, setQuizUnitId] = useState<string | null>(null);
  const [quizPrefillLabel, setQuizPrefillLabel] = useState<string | null>(null);
  const [quizDuration, setQuizDuration] = useState('');
  const [quizDate, setQuizDate] = useState('');
  const [quizTime, setQuizTime] = useState('');
  const [quizQuestions, setQuizQuestions] = useState<QuizQuestion[]>([]);
  const [currentQuestionType, setCurrentQuestionType] = useState<QuizQuestion['type']>('mcq');
  const [currentQuestionText, setCurrentQuestionText] = useState('');
  const [mcqOptions, setMcqOptions] = useState(['', '', '', '']);
  const [mcqCorrect, setMcqCorrect] = useState(0);
  const [booleanCorrect, setBooleanCorrect] = useState(true);
  const [completionAnswer, setCompletionAnswer] = useState('');
  const [matchingPairs, setMatchingPairs] = useState<{ key: string; value: string }[]>([
    { key: '', value: '' },
  ]);
  // ─── Quiz settings in creation form ───
  const [quizShowResults, setQuizShowResults] = useState(true);
  const [quizShowReview, setQuizShowReview] = useState(true);
  const [quizPassThreshold, setQuizPassThreshold] = useState('');
  const [quizIsGate, setQuizIsGate] = useState(false);
  // What a gate blocks, and the four controls the teacher sets. Every one of them defaults to
  // today's behaviour, so an untouched quiz behaves exactly as it did before these existed.
  const [quizGateMode, setQuizGateMode] = useState<'warn' | 'next_lesson' | 'next_unit'>('warn');
  const [quizHideKeyOnRetake, setQuizHideKeyOnRetake] = useState(true);
  const [quizEnforceDuration, setQuizEnforceDuration] = useState(false);
  const [quizStrictCompletion, setQuizStrictCompletion] = useState(true);
  const [quizAllowEditWithAttempts, setQuizAllowEditWithAttempts] = useState(false);
  const [quizAllowRetake, setQuizAllowRetake] = useState(true);
  const [quizRequireFace, setQuizRequireFace] = useState(false);
  const [quizRequireBio, setQuizRequireBio] = useState(false);
  const [quizShuffleQuestions, setQuizShuffleQuestions] = useState(true);
  const [quizQuestionsPerPage, setQuizQuestionsPerPage] = useState(''); // v145: '' = one question at a time

  const [savingQuiz, setSavingQuiz] = useState(false);

  // ─── AI quiz from file ───
  const [courseFiles, setCourseFiles] = useState<SubjectFile[]>([]);
  const [selectedCourseFile, setSelectedCourseFile] = useState<SubjectFile | null>(null);
  const [loadingCourseFiles, setLoadingCourseFiles] = useState(false);
  const [generatingFromAi, setGeneratingFromAi] = useState(false);
  // A short coin balance opens the coins dialog with the numbers, instead of reading as a bad file.
  const [insufficientCoins, setInsufficientCoins] = useState<InsufficientCoinsInfo | null>(null);
  const goToCoins = useGoToCoins();
  const [aiQuizConfigTypes, setAiQuizConfigTypes] = useState({ mcq: 3, boolean: 2, completion: 2, matching: 2 });
  // v136: difficulty strategy for AI generation + metadata carried into the saved quiz
  const [aiQuizDifficulty, setAiQuizDifficulty] = useState<DifficultyMode>('mixed');
  const [aiQuizMixCounts, setAiQuizMixCounts] = useState<DifficultyMixCounts>(DEFAULT_MIX_COUNTS);
  const [aiQuizContentScope, setAiQuizContentScope] = useState<ContentScope>('file_only');
  // Metadata attached to the quiz being built (from AI generation or preserved on edit)
  const [quizDifficultyMode, setQuizDifficultyMode] = useState<QuizDifficultyMode | null>(null);
  const [quizContentScopeMeta, setQuizContentScopeMeta] = useState<QuizContentScope | null>(null);

  // ─── Import from bank ───
  const [subjectBanks, setSubjectBanks] = useState<QuestionBank[]>([]);
  const [selectedBank, setSelectedBank] = useState<QuestionBank | null>(null);
  const [bankQuestions, setBankQuestions] = useState<BankQuestion[]>([]);
  const [selectedBankQuestionIds, setSelectedBankQuestionIds] = useState<Set<string>>(new Set());
  const [loadingBanks, setLoadingBanks] = useState(false);
  const [importingFromBank, setImportingFromBank] = useState(false);
  // v136: difficulty filter when importing from a bank
  const [bankDifficultyFilter, setBankDifficultyFilter] = useState<string>('');

  // ─── Delete quiz ───
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [deleteQuizConfirmId, setDeleteQuizConfirmId] = useState<string | null>(null);
  const [deleteResultsMode, setDeleteResultsMode] = useState<'keep' | 'erase'>('keep');

  // ─── Duplicate quiz ───
  const [duplicatingId, setDuplicatingId] = useState<string | null>(null);

  // ─── Quiz toggles ───
  const [togglingQuizId, setTogglingQuizId] = useState<string | null>(null);
  const [reactivateQuiz, setReactivateQuiz] = useState<Quiz | null>(null);
  const [reactivateDate, setReactivateDate] = useState('');
  const [reactivateTime, setReactivateTime] = useState('');
  const [reactivateReset, setReactivateReset] = useState(false);
  const [reactivateOnlyNew, setReactivateOnlyNew] = useState(true);
  const [reactivating, setReactivating] = useState(false);
  const handleReactivateWithTime = async () => {
    if (!reactivateQuiz || reactivating) return;
    if (!reactivateDate || !reactivateTime) { toast.error(t('exams.reactivatePickTime')); return; }
    setReactivating(true);
    try {
      const res = await fetch('/api/quizzes', {
        method: 'PUT',
        headers: await getCachedAuthHeaders(),
        body: JSON.stringify({ quizId: reactivateQuiz.id, reactivate: { date: reactivateDate, time: reactivateTime, resetAttempts: reactivateReset, onlyNew: reactivateOnlyNew } }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        toast.success(t('exams.reactivatedWithTime'));
        setReactivateQuiz(null);
        fetchData();
      } else {
        toast.error(data.error || t('common.unexpectedError'));
      }
    } catch {
      toast.error(t('common.unexpectedError'));
    } finally {
      setReactivating(false);
    }
  };

  // ─── Quiz settings modal ───
  const [releasingId, setReleasingId] = useState<string | null>(null);
  const handleReleaseResults = async (quiz: Quiz) => {
    if (releasingId) return;
    setReleasingId(quiz.id);
    try {
      const res = await fetch('/api/quizzes', {
        method: 'PUT',
        headers: await getCachedAuthHeaders(),
        body: JSON.stringify({ quizId: quiz.id, updates: { show_results: true, show_review: true } }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setQuizzes(prev => prev.map(q => q.id === quiz.id ? { ...q, show_results: true, show_review: true } : q));
        toast.success(t('exams.resultsReleased'));
      } else {
        toast.error(data.error || t('common.unexpectedError'));
      }
    } catch {
      toast.error(t('common.unexpectedError'));
    } finally {
      setReleasingId(null);
    }
  };

  // -------------------------------------------------------
  // Fetch quizzes and scores
  // -------------------------------------------------------
  const fetchData = useCallback(async () => {
    setLoading(true);
    try {
      // Fetch quizzes and scores in parallel
      const quizzesPromise = supabase
        .from(role === 'student' ? 'quizzes_safe' : 'quizzes')
        .select('*')
        .eq('subject_id', subjectId)
        .order('created_at', { ascending: false });

      const scoresPromise = role === 'student'
        ? supabase.from('scores').select('*').eq('student_id', profile.id)
        : supabase.from('scores').select('*').eq('teacher_id', profile.id);

      const studentsPromise = role === 'teacher'
        ? supabase.from('subject_students').select('student_id').eq('subject_id', subjectId)
        : Promise.resolve({ data: [], error: null });

      const [quizzesResult, scoresResult, studentsResult] = await Promise.all([
        quizzesPromise,
        scoresPromise,
        studentsPromise,
      ]);

      // Process quizzes — defensively ensure questions is always an array
      const { data, error } = quizzesResult;
      if (error) {
        console.error('Error fetching quizzes:', error);
      } else {
        const rawQuizzes = (data as Quiz[]) || [];
        // Ensure each quiz has a valid questions array (JSONB may come back as string or null)
        const safeQuizzes = rawQuizzes.map(q => ({
          ...q,
          questions: Array.isArray(q.questions) ? q.questions : [],
        }));
        setQuizzes(safeQuizzes);
      }

      // Process scores — defensively handle null/undefined
      const rawScores = (scoresResult.data as Score[]) || [];
      const safeScores = rawScores.map(s => ({
        ...s,
        user_answers: Array.isArray(s.user_answers) ? s.user_answers : [],
      }));
      setScores(safeScores);

      // Process subject students for teacher
      if (role === 'teacher' && studentsResult.data && studentsResult.data.length > 0) {
        const studentIds = (studentsResult.data as { student_id: string }[]).map((l) => l.student_id);
        const { data: studentProfiles } = await supabase
          .from('users_safe')
          .select('*')
          .in('id', studentIds);
        setSubjectStudents((studentProfiles as UserProfile[]) || []);
      } else {
        setSubjectStudents([]);
      }
    } catch (err) {
      console.error('Fetch data error:', err);
    } finally {
      setLoading(false);
    }
  }, [subjectId, profile.id, role]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  // -------------------------------------------------------
  // Realtime subscriptions for quizzes and scores
  // -------------------------------------------------------
  useEffect(() => {
    const channel = supabase
      .channel(`exams-${subjectId}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'quizzes', filter: `subject_id=eq.${subjectId}` }, (payload) => {
        const newQuiz = payload.new as Quiz;
        if (newQuiz) {
          setQuizzes(prev => [{ ...newQuiz, questions: Array.isArray(newQuiz.questions) ? newQuiz.questions : [] }, ...prev]);
        }
      })
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'quizzes', filter: `subject_id=eq.${subjectId}` }, (payload) => {
        const updated = payload.new as Quiz;
        if (updated) {
          setQuizzes(prev => prev.map(q => q.id === updated.id ? { ...q, ...updated, questions: Array.isArray(updated.questions) ? updated.questions : q.questions } : q));
        }
      })
      .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'quizzes', filter: `subject_id=eq.${subjectId}` }, (payload) => {
        const deletedId = payload.old?.id;
        if (deletedId) {
          setQuizzes(prev => prev.filter(q => q.id !== deletedId));
        }
      })
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'scores', filter: role === 'student' ? `student_id=eq.${profile.id}` : `teacher_id=eq.${profile.id}` }, (payload) => {
        const newScore = payload.new as Score;
        if (newScore) {
          setScores(prev => [{ ...newScore, user_answers: Array.isArray(newScore.user_answers) ? newScore.user_answers : [] }, ...prev]);
        }
      })
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'scores', filter: role === 'student' ? `student_id=eq.${profile.id}` : `teacher_id=eq.${profile.id}` }, (payload) => {
        const updated = payload.new as Score;
        if (updated) {
          setScores(prev => prev.map(s => s.id === updated.id ? { ...s, ...updated, user_answers: Array.isArray(updated.user_answers) ? updated.user_answers : s.user_answers } : s));
        }
      })
      .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'scores', filter: role === 'student' ? `student_id=eq.${profile.id}` : `teacher_id=eq.${profile.id}` }, (payload) => {
        const deletedId = payload.old?.id;
        if (deletedId) {
          setScores(prev => prev.filter(s => s.id !== deletedId));
        }
      })
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [subjectId, profile.id, role]);

  // -------------------------------------------------------
  // Timer: force re-render when scheduled quizzes should become active
  // Checks every 15 seconds so tabs update automatically when time arrives
  // -------------------------------------------------------
  const [quizTick, setQuizTick] = useState(0);
  useEffect(() => {
    const interval = setInterval(() => {
      setQuizTick(prev => prev + 1);
    }, 15000);
    return () => clearInterval(interval);
  }, []);
  // quizTick triggers recalculation of scheduledQuizzes/activeQuizzes via re-render
  void quizTick;

  // -------------------------------------------------------
  // Question builder helpers
  // -------------------------------------------------------
  const resetQuestionForm = () => {
    setCurrentQuestionText('');
    setMcqOptions(['', '', '', '']);
    setMcqCorrect(0);
    setBooleanCorrect(true);
    setCompletionAnswer('');
    setMatchingPairs([{ key: '', value: '' }]);
  };

  const resetQuizForm = () => {
    setQuizTitle('');
    setQuizLessonId(null);
    setQuizUnitId(null);
    setQuizPrefillLabel(null);
    setQuizDuration('');
    setQuizDate('');
    setQuizTime('');
    setQuizQuestions([]);
    setEditingQuiz(null);
    setQuizInputMode('manual');
    setSelectedCourseFile(null);
    setGeneratingFromAi(false);
    setSelectedBank(null);
    setBankQuestions([]);
    setSelectedBankQuestionIds(new Set());
    // v136: reset difficulty metadata
    setQuizDifficultyMode(null);
    setQuizContentScopeMeta(null);
    setSubjectBanks([]);
    setQuizShowResults(true);
    setQuizShowReview(true);
    setQuizPassThreshold('');
    setQuizIsGate(false);
    setQuizGateMode('warn');
    setQuizHideKeyOnRetake(true);
    setQuizEnforceDuration(false);
    setQuizStrictCompletion(true);
    setQuizAllowEditWithAttempts(false);
    setQuizAllowRetake(true);
    setQuizRequireFace(false);
    setQuizRequireBio(false);
    setQuizShuffleQuestions(true);
    setQuizQuestionsPerPage('');
    resetQuestionForm();
  };

  const handleAddQuestion = () => {
    if (!currentQuestionText.trim()) {
      toast.error(t('exams.toastQuestionTextRequired'));
      return;
    }

    let question: QuizQuestion;

    switch (currentQuestionType) {
      case 'mcq': {
        const filledOptions = mcqOptions.filter((o) => o.trim());
        if (filledOptions.length < 2) {
          toast.error(t('exams.toastTwoOptionsRequired'));
          return;
        }
        if (!mcqOptions[mcqCorrect]?.trim()) {
          toast.error(t('exams.toastCorrectAnswerRequired'));
          return;
        }
        question = {
          type: 'mcq',
          question: currentQuestionText.trim(),
          options: mcqOptions.map((o) => o.trim()),
          correctAnswer: mcqOptions[mcqCorrect].trim(),
        };
        break;
      }
      case 'boolean': {
        question = {
          type: 'boolean',
          question: currentQuestionText.trim(),
          correctAnswer: booleanCorrect ? t('exams.toastTrue') : t('exams.toastFalse'),
        };
        break;
      }
      case 'completion': {
        if (!completionAnswer.trim()) {
          toast.error(t('exams.toastCorrectAnswerInput'));
          return;
        }
        question = {
          type: 'completion',
          question: currentQuestionText.trim(),
          correctAnswer: completionAnswer.trim(),
        };
        break;
      }
      case 'matching': {
        const validPairs = matchingPairs.filter((p) => p.key.trim() && p.value.trim());
        if (validPairs.length < 2) {
          toast.error(t('exams.toastTwoPairsRequired'));
          return;
        }
        question = {
          type: 'matching',
          question: currentQuestionText.trim(),
          pairs: validPairs.map((p) => ({ key: p.key.trim(), value: p.value.trim() })),
        };
        break;
      }
      default:
        return;
    }

    setQuizQuestions([...quizQuestions, question]);
    resetQuestionForm();
    toast.success(t('exams.toastQuestionAdded'));
  };

  const handleRemoveQuestion = (index: number) => {
    setQuizQuestions(quizQuestions.filter((_, i) => i !== index));
  };

  // -------------------------------------------------------
  // Send quiz notification to students
  // -------------------------------------------------------
  const sendQuizNotification = useCallback(async (quiz: Quiz) => {
    try {
      if (role !== 'teacher' || !subjectId || !quiz.id) return;
      await fetch('/api/notify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'quiz_created',
          subjectId,
          quizId: quiz.id,
          quizTitle: quiz.title,
          quizDate: quiz.scheduled_date || undefined,
          quizTime: quiz.scheduled_time || undefined,
          teacherName: profile.name,
          subjectName: subject?.name || undefined,
        }),
      });
    } catch (err) {
      console.error('[notify] Failed to send quiz notification:', err);
    }
  }, [role, subjectId, profile.name, subject?.name]);

  // -------------------------------------------------------
  // Create / Update quiz
  // -------------------------------------------------------
  const handleSaveQuiz = async () => {
    if (!quizTitle.trim()) {
      toast.error(t('exams.toastQuizTitleRequired'));
      return;
    }
    if (quizQuestions.length === 0) {
      toast.error(t('exams.toastOneQuestionRequired'));
      return;
    }

    setSavingQuiz(true);

    // Safety timeout: ensure savingQuiz is reset even if something goes wrong
    const safetyTimeout = setTimeout(() => {
      setSavingQuiz(false);
      toast.error(t('exams.toastSaveTimeout'));
    }, 30000); // 30 second timeout (AI generation may take longer)
    
    try {
      const quizData: Record<string, unknown> = {
        title: quizTitle.trim(),
        questions: quizQuestions,
        show_results: quizShowResults,
        // The gate switch and the mark it needs were rendered but never saved: the form state
        // stopped at the component. Both are real columns now (v319, v320).
        is_gate: quizIsGate,
        pass_threshold: quizPassThreshold.trim()
          ? Math.max(0, Math.min(100, parseInt(quizPassThreshold, 10)))
          : 60,
        gate_mode: quizGateMode,
        hide_key_on_retake: quizHideKeyOnRetake,
        enforce_duration: quizEnforceDuration,
        strict_completion: quizStrictCompletion,
        allow_edit_with_attempts: quizAllowEditWithAttempts,
        show_review: quizShowReview,
        allow_retake: quizAllowRetake,
        require_face: quizRequireFace,
        require_bio: quizRequireBio,
        // v136: difficulty strategy metadata (from AI generation or preserved on edit)
        difficulty_mode: quizDifficultyMode ?? null,
        content_scope: quizContentScopeMeta ?? null,
        // NOTE: shuffle_questions is NOT a DB column — stored client-side only
      };

      {
        // v145: paging only applies to quizzes with more than 5 questions
        const perPage = parseInt(quizQuestionsPerPage, 10);
        // Saved whenever set; the quiz taker only pages quizzes with more than 5 questions.
        quizData.questions_per_page = perPage > 1 ? Math.min(perPage, 50) : null;
      }

      if (quizDuration.trim()) {
        quizData.duration = parseInt(quizDuration, 10);
      } else {
        quizData.duration = null;
      }
      if (quizDate.trim()) {
        quizData.scheduled_date = quizDate;
      } else {
        quizData.scheduled_date = null;
      }
      if (quizTime.trim()) {
        quizData.scheduled_time = quizTime;
      } else {
        quizData.scheduled_time = null;
      }

      if (editingQuiz) {
        // Update existing quiz — preserve is_finished state
        quizData.is_finished = editingQuiz.is_finished ?? false;

        // Go through the API first so students are notified when results/review get released.
        try {
          await fetch('/api/quizzes', {
            method: 'PUT',
            headers: await getCachedAuthHeaders(),
            body: JSON.stringify({ quizId: editingQuiz.id, updates: { show_results: quizShowResults, show_review: quizShowReview } }),
          });
        } catch { /* the direct update below still saves the settings */ }

        const { error } = await supabase
          .from('quizzes')
          .update(quizData)
          .eq('id', editingQuiz.id);

        if (error) {
          console.error('Error updating quiz:', error);
          // Check if is_finished column is missing
          if (error.message?.includes('is_finished') || error.code === '42703') {
            // Try again without is_finished
            const { is_finished, ...dataWithoutFinished } = quizData as Record<string, unknown> & { is_finished?: unknown };
            const { error: retryError } = await supabase
              .from('quizzes')
              .update(dataWithoutFinished)
              .eq('id', editingQuiz.id);
            
            if (retryError) {
              toast.error(t('exams.toastQuizUpdateFailed') + ': ' + retryError.message);
            } else {
              toast.success(t('exams.toastQuizUpdated'));
              setQuizModalOpen(false);
              resetQuizForm();
              fetchData();
            }
          } else {
            toast.error(t('exams.toastQuizUpdateFailed') + ': ' + error.message);
          }
        } else {
          toast.success(t('exams.toastQuizUpdated'));
          setQuizModalOpen(false);
          resetQuizForm();
          fetchData();
        }
      } else {
        // Create new quiz
        if (quizLessonId) quizData.lesson_id = quizLessonId;
        if (quizUnitId) quizData.unit_id = quizUnitId;
        quizData.user_id = profile.id;
        quizData.subject_id = subjectId;
        quizData.is_finished = false; // Explicitly set to ensure it appears in active tab

        // Optimistic: add to local state immediately for instant appearance
        const tempId = `temp-${Date.now()}`;
        const optimisticQuiz = {
          ...quizData,
          id: tempId,
          created_at: new Date().toISOString(),
        } as Quiz;
        setQuizzes(prev => [optimisticQuiz, ...prev]);
        setQuizModalOpen(false);
        resetQuizForm();
        toast.success(t('exams.toastQuizCreated'));

        // Save to server in background
        try {
          const { data: insertedData, error } = await supabase.from('quizzes').insert(quizData).select();
          if (error) {
            // Check if is_finished column is missing
            if (error.message?.includes('is_finished') || error.code === '42703') {
              const { is_finished, ...dataWithoutFinished } = quizData as Record<string, unknown> & { is_finished?: unknown };
              const { data: retryData, error: retryError } = await supabase.from('quizzes').insert(dataWithoutFinished).select();
              if (retryError) {
                toast.error(t('exams.toastQuizCreateFailed') + ': ' + retryError.message);
                // Revert: remove the optimistic entry and refetch
                setQuizzes(prev => prev.filter(q => q.id !== tempId));
                fetchData();
              } else if (retryData && retryData.length > 0) {
                // Replace optimistic entry with real data from server
                const realQuiz = { ...retryData[0], questions: Array.isArray(retryData[0].questions) ? retryData[0].questions : [] } as Quiz;
                setQuizzes(prev => prev.map(q => q.id === tempId ? realQuiz : q));
                // Send notification to students
                sendQuizNotification(realQuiz);
              } else {
                fetchData();
              }
            } else {
              toast.error(t('exams.toastQuizCreateFailed') + ': ' + error.message);
              setQuizzes(prev => prev.filter(q => q.id !== tempId));
              fetchData();
            }
          } else if (insertedData && insertedData.length > 0) {
            // Replace optimistic entry with real data from server (no full refetch needed)
            const realQuiz = { ...insertedData[0], questions: Array.isArray(insertedData[0].questions) ? insertedData[0].questions : [] } as Quiz;
            setQuizzes(prev => prev.map(q => q.id === tempId ? realQuiz : q));
            // Send notification to students
            sendQuizNotification(realQuiz);
          } else {
            // Fallback: full refetch if no data returned
            fetchData();
          }
        } catch {
          // Revert on unexpected error
          setQuizzes(prev => prev.filter(q => q.id !== tempId));
          fetchData();
        }
      }
    } catch (err) {
      console.error('Save quiz catch error:', err);
      toast.error(t('common.unexpectedError'));
    } finally {
      clearTimeout(safetyTimeout);
      setSavingQuiz(false);
    }
  };

  // -------------------------------------------------------
  // Open edit modal
  // -------------------------------------------------------
  const handleEditQuiz = (quiz: Quiz) => {
    setEditingQuiz(quiz);
    setQuizTitle(quiz.title);
    setQuizDuration(quiz.duration?.toString() || '');
    setQuizDate(quiz.scheduled_date || '');
    setQuizTime(quiz.scheduled_time || '');
    setQuizQuestions([...(quiz.questions || [])]);
    setQuizShowResults(quiz.show_results ?? true);
    setQuizShowReview(quiz.show_review ?? true);
    setQuizPassThreshold(quiz.pass_threshold != null ? String(quiz.pass_threshold) : '');
    setQuizIsGate(quiz.is_gate ?? false);
    setQuizGateMode((quiz.gate_mode as 'warn' | 'next_lesson' | 'next_unit') ?? 'warn');
    setQuizHideKeyOnRetake(quiz.hide_key_on_retake !== false);
    setQuizEnforceDuration(quiz.enforce_duration === true);
    setQuizStrictCompletion(quiz.strict_completion === true);
    setQuizAllowEditWithAttempts(quiz.allow_edit_with_attempts === true);
    setQuizAllowRetake(quiz.allow_retake ?? true);
    setQuizRequireFace(quiz.require_face ?? false);
    setQuizRequireBio(quiz.require_bio ?? false);
    setQuizShuffleQuestions(quiz.shuffle_questions ?? true);
    setQuizQuestionsPerPage(quiz.questions_per_page && quiz.questions_per_page > 1 ? String(quiz.questions_per_page) : '');
    // v136: preserve difficulty metadata through the edit
    setQuizDifficultyMode(quiz.difficulty_mode ?? null);
    setQuizContentScopeMeta(quiz.content_scope ?? null);
    resetQuestionForm();
    setQuizModalOpen(true);
  };

  // -------------------------------------------------------
  // Open create modal
  // -------------------------------------------------------
  const handleOpenCreateModal = () => {
    resetQuizForm();
    setQuizModalOpen(true);
  };

  // The lessons tab asked for a quiz on a specific lesson or unit: open the editor
  // already attached to it, then tell the course page the request was consumed.
  useEffect(() => {
    if (!prefill || role !== 'teacher') return;
    resetQuizForm();
    setQuizLessonId(prefill.lesson_id ?? null);
    setQuizUnitId(prefill.unit_id ?? null);
    setQuizPrefillLabel(prefill.label ?? null);
    setQuizModalOpen(true);
    onPrefillUsed?.();
  }, [prefill]);

  // -------------------------------------------------------
  // Load course files for AI quiz generation
  // -------------------------------------------------------
  const loadCourseFiles = useCallback(async () => {
    if (courseFiles.length > 0) return; // Already loaded
    setLoadingCourseFiles(true);
    try {
      const { data, error } = await supabase
        .from('subject_files')
        .select('*')
        .eq('subject_id', subjectId)
        .order('created_at', { ascending: false });
      if (!error && data) {
        // Filter to document files only (PDF/Word)
        const docFiles = (data as SubjectFile[]).filter(f =>
          /\.(pdf|docx?)$/i.test(f.file_name)
        );
        setCourseFiles(docFiles);
      }
    } catch {
      // Non-critical
    } finally {
      setLoadingCourseFiles(false);
    }
  }, [subjectId, courseFiles.length]);

  // -------------------------------------------------------
  // Generate quiz from file using AI
  // -------------------------------------------------------
  const handleGenerateFromAiFile = async () => {
    if (!selectedCourseFile) {
      toast.error(t('exams.toastSelectFile'));
      return;
    }

    setGeneratingFromAi(true);
    try {
      // Step 1: Extract text from the file
      const { data: { session } } = await supabase.auth.getSession();
      const token = session?.access_token || '';

      const extractRes = await fetch('/api/files/extract-pdf-url', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { 'Authorization': `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          url: selectedCourseFile.file_url,
          fileName: selectedCourseFile.file_name,
        }),
      });

      const extractData = await extractRes.json();

      let content: string | null = extractData.data?.text || null;
      const extractOk = extractRes.ok && extractData.success;

      // ─── OCR fallback for scanned/image-heavy/garbled PDFs ───
      // pdfjs-dist cannot read scanned PDFs (no text layer). If extraction
      // failed, returned very little text, or the text looks garbled, retry
      // with the OCR engine (/api/files/extract-pdf-vlm: Gemini → VLM).
      const isPdfFile = /\.pdf$/i.test(selectedCourseFile.file_name) || !/\.(docx?|pptx|txt|md|csv)$/i.test(selectedCourseFile.file_name);
      if ((!extractOk || !content || content.trim().length < 50 || looksGarbled(content)) && isPdfFile) {
        try {
          console.log('[Exams AI] Trying OCR fallback for scanned PDF...');
          const ocrController = new AbortController();
          // 70s: the server parallel-chunks long scans and may use its full
          // 52s internal budget — 55s here would cut it off prematurely.
          const ocrTimeoutId = setTimeout(() => ocrController.abort(), 70000);

          const ocrRes = await fetch('/api/files/extract-pdf-vlm', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(token ? { 'Authorization': `Bearer ${token}` } : {}),
            },
            body: JSON.stringify({
              url: selectedCourseFile.file_url,
              fileName: selectedCourseFile.file_name,
            }),
            signal: ocrController.signal,
          });

          clearTimeout(ocrTimeoutId);
          const ocrData = await ocrRes.json();

          const ocrCoinsShort = readInsufficientCoins(ocrRes.status, ocrData);
          if (ocrCoinsShort) throw new InsufficientCoinsError(ocrCoinsShort);

          if (ocrRes.ok && ocrData.success && ocrData.data?.text) {
            const ocrText: string = ocrData.data.text;
            content = ocrText;
            console.log('[Exams AI] OCR extraction succeeded (engine:', ocrData.data.engine || 'vlm', '), text length:', ocrText.length);
          }
        } catch (ocrErr) {
          if (ocrErr instanceof InsufficientCoinsError) {
            setInsufficientCoins(ocrErr.info);
            setGeneratingFromAi(false);
            return;
          }
          console.warn('[Exams AI] OCR fallback failed:', ocrErr instanceof Error ? ocrErr.message : ocrErr);
        }
      }

      if (!extractOk && !content) {
        toast.error(extractData.error || t('exams.toastExtractFailed'));
        setGeneratingFromAi(false);
        return;
      }

      if (!content || content.trim().length < 50) {
        toast.error(t('exams.toastContentTooShort'));
        setGeneratingFromAi(false);
        return;
      }

      // Step 2: Generate quiz questions using AI
      const quizRes = await fetch('/api/gemini/quiz', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { 'Authorization': `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          content,
          questionTypes: aiQuizConfigTypes,
          difficulty: aiQuizDifficulty,
          contentScope: aiQuizContentScope,
          ...(aiQuizDifficulty === 'mixed' ? { mixCounts: aiQuizMixCounts } : {}),
        }),
      });

      const quizData = await quizRes.json();
      if (!quizRes.ok || !quizData.success) {
        const quizCoinsShort = readInsufficientCoins(quizRes.status, quizData);
        if (quizCoinsShort) {
          setInsufficientCoins(quizCoinsShort);
          setGeneratingFromAi(false);
          return;
        }
        toast.error(quizData.error || t('exams.toastGenerateFailed'));
        setGeneratingFromAi(false);
        return;
      }

      // Step 3: Populate the quiz form with generated questions
      const questions = quizData.data.questions as QuizQuestion[];
      if (!questions || questions.length === 0) {
        toast.error(t('exams.toastNoQuestionsGenerated'));
        setGeneratingFromAi(false);
        return;
      }

      setQuizQuestions(questions);
      // v136: carry the difficulty strategy into the saved quiz
      setQuizDifficultyMode(aiQuizDifficulty);
      setQuizContentScopeMeta(aiQuizContentScope);
      // Auto-set title if empty
      if (!quizTitle.trim()) {
        const baseName = selectedCourseFile.file_name.replace(/\.[^.]+$/, '');
        setQuizTitle(t('exams.quizTitlePrefix', { name: baseName }));
      }
      toast.success(t('exams.toastQuestionsGenerated', { count: questions.length }));
    } catch {
      toast.error(t('exams.toastAiCreateFailed'));
    } finally {
      setGeneratingFromAi(false);
    }
  };

  // -------------------------------------------------------
  // Load question banks for this subject
  // -------------------------------------------------------
  const loadSubjectBanks = useCallback(async () => {
    if (subjectBanks.length > 0) return; // Already loaded
    setLoadingBanks(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const token = session?.access_token || '';

      const res = await fetch(`/api/question-bank?subjectId=${subjectId}`, {
        headers: { 'Authorization': `Bearer ${token}` },
      });
      const data = await res.json();
      if (data.success) {
        setSubjectBanks(data.data);
      }
    } catch {
      // Non-critical
    } finally {
      setLoadingBanks(false);
    }
  }, [subjectId, subjectBanks.length]);

  // -------------------------------------------------------
  // Load questions from a selected bank
  // -------------------------------------------------------
  const handleSelectBank = async (bank: QuestionBank) => {
    setSelectedBank(bank);
    setBankQuestions([]);
    setSelectedBankQuestionIds(new Set());
    setBankDifficultyFilter('');
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const token = session?.access_token || '';

      const res = await fetch(`/api/question-bank?bankId=${bank.id}`, {
        headers: { 'Authorization': `Bearer ${token}` },
      });
      const data = await res.json();
      if (data.success && data.data.questions) {
        setBankQuestions(data.data.questions);
        // Pre-select all questions
        setSelectedBankQuestionIds(new Set(data.data.questions.map((q: BankQuestion) => q.id)));
      }
    } catch {
      toast.error(t('exams.toastBankLoadFailed'));
    }
  };

  // -------------------------------------------------------
  // Import selected questions from bank to quiz
  // -------------------------------------------------------
  const handleImportFromBank = () => {
    if (!selectedBank || selectedBankQuestionIds.size === 0) {
      toast.error(t('exams.toastSelectOneQuestion'));
      return;
    }

    const selectedQuestions = bankQuestions
      .filter(q => selectedBankQuestionIds.has(q.id))
      .map(q => {
        // Convert BankQuestion to QuizQuestion format
        const quizQ: QuizQuestion = {
          type: q.type,
          question: q.question,
          // v136: carry the per-question difficulty into the quiz
          difficulty: q.difficulty ?? null,
        };
        if (q.type === 'mcq') {
          quizQ.options = (q.options as string[]) || [];
          quizQ.correctAnswer = q.correct_answer || '';
        } else if (q.type === 'boolean') {
          quizQ.correctAnswer = q.correct_answer || t('exams.toastTrue');
        } else if (q.type === 'completion') {
          quizQ.correctAnswer = q.correct_answer || '';
        } else if (q.type === 'matching') {
          quizQ.pairs = (q.pairs as { key: string; value: string }[]) || [];
        }
        return quizQ;
      });

    setQuizQuestions([...quizQuestions, ...selectedQuestions]);
    // Auto-set title if empty
    if (!quizTitle.trim()) {
      setQuizTitle(t('exams.quizTitlePrefix', { name: selectedBank.name }));
    }
    toast.success(t('exams.toastImported', { count: selectedQuestions.length }));
    // Reset bank state
    setSelectedBank(null);
    setBankQuestions([]);
    setSelectedBankQuestionIds(new Set());
    // Switch to manual mode to show imported questions
    setQuizInputMode('manual');
  };

  // -------------------------------------------------------
  // Toggle a bank question selection
  // -------------------------------------------------------
  const toggleBankQuestion = (qId: string) => {
    setSelectedBankQuestionIds(prev => {
      const next = new Set(prev);
      if (next.has(qId)) {
        next.delete(qId);
      } else {
        next.add(qId);
      }
      return next;
    });
  };

  // -------------------------------------------------------
  // Delete quiz
  // -------------------------------------------------------
  const handleDelete = async (quizId: string) => {
    // Results belong to the students' history: the teacher picks keep or erase in the
    // dialog, and the API does that and then deletes the quiz.
    const previousQuizzes = quizzes;
    const previousScores = scores;
    setQuizzes(prev => prev.filter(q => q.id !== quizId));
    if (deleteResultsMode === 'erase') {
      setScores(prev => prev.filter(s => s.quiz_id !== quizId));
    }
    setDeletingId(quizId);
    try {
      const res = await fetch('/api/quizzes', {
        method: 'DELETE',
        headers: await getCachedAuthHeaders(),
        body: JSON.stringify({ quizId, deleteResults: deleteResultsMode }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok || payload?.success === false) {
        toast.error(t('exams.toastQuizDeleteFailed'));
        setQuizzes(previousQuizzes); // Revert on failure
        setScores(previousScores);
      } else {
        toast.success(t('exams.toastQuizDeleted'));
        fetchData();
      }
    } catch {
      toast.error(t('common.unexpectedError'));
      setQuizzes(previousQuizzes); // Revert on failure
      setScores(previousScores);
    } finally {
      setDeletingId(null);
    }
  };

  // -------------------------------------------------------
  // Duplicate quiz
  // -------------------------------------------------------
  const handleDuplicateQuiz = async (quiz: Quiz) => {
    setDuplicatingId(quiz.id);
    try {
      const newTitle = t('exams.duplicateTitle', { title: quiz.title });
      const quizData: Record<string, unknown> = {
        title: newTitle,
        questions: quiz.questions || [],
        duration: quiz.duration ?? null,
        show_results: quiz.show_results ?? true,
        show_review: quiz.show_review ?? true,
        allow_retake: quiz.allow_retake ?? false,
        // New quiz starts as active (no schedule, not finished)
        is_finished: false,
        scheduled_date: null,
        scheduled_time: null,
        user_id: profile.id,
        subject_id: subjectId,
      };

      // Optimistic: add to local state immediately
      const tempId = `temp-dup-${Date.now()}`;
      const optimisticQuiz = {
        ...quizData,
        id: tempId,
        created_at: new Date().toISOString(),
      } as Quiz;
      setQuizzes(prev => [optimisticQuiz, ...prev]);
      toast.success(t('exams.toastQuizDuplicated'));

      const { data: insertedData, error } = await supabase.from('quizzes').insert(quizData).select();
      if (error) {
        toast.error(t('exams.toastQuizDuplicateFailed'));
        setQuizzes(prev => prev.filter(q => q.id !== tempId));
      } else if (insertedData && insertedData.length > 0) {
        const realQuiz = { ...insertedData[0], questions: Array.isArray(insertedData[0].questions) ? insertedData[0].questions : [] } as Quiz;
        setQuizzes(prev => prev.map(q => q.id === tempId ? realQuiz : q));
      } else {
        fetchData();
      }
    } catch {
      toast.error(t('exams.toastQuizDuplicateFailed'));
    } finally {
      setDuplicatingId(null);
    }
  };

  // -------------------------------------------------------
  // Toggle is_finished
  // -------------------------------------------------------
  const handleToggleFinished = async (quiz: Quiz) => {
    setTogglingQuizId(quiz.id);
    const currentlyFinished = isQuizFinished(quiz);
    try {
      const updateData: Record<string, unknown> = {
        is_finished: !currentlyFinished,
      };

      // When reactivating a quiz (moving from finished to active),
      // also clear the scheduled date/time so it doesn't auto-classify as finished again
      if (currentlyFinished) {
        updateData.scheduled_date = null;
        updateData.scheduled_time = null;
      }

      const { error } = await supabase
        .from('quizzes')
        .update(updateData)
        .eq('id', quiz.id);
      if (error) {
        console.error('Error toggling quiz finished state:', error);
        toast.error(t('exams.toastStatusUpdateFailed'));
      } else {
        toast.success(currentlyFinished ? t('exams.toastQuizReactivated') : t('exams.toastQuizFinished'));
        fetchData();
      }
    } catch {
      toast.error(t('common.unexpectedError'));
    } finally {
      setTogglingQuizId(null);
    }
  };



  // -------------------------------------------------------
  // Export quiz results (Excel)
  // -------------------------------------------------------
  const handleExportQuizResults = async (quiz: Quiz) => {
    try {
      const ExcelJS = await import('exceljs');
      const qScores = scores.filter((s) => s.quiz_id === quiz.id);
      if (qScores.length === 0) {
        toast.error(t('exams.toastNoResultsExport'));
        return;
      }
      const wb = new ExcelJS.Workbook();
      wb.creator = 'Migo LMS';

      // ─── Sheet 1: Summary ───
      const summarySheet = wb.addWorksheet(t('exams.excelSummarySheet'));
      const summaryHeaders = [
        t('exams.excelStudentName'),
        t('exams.excelEmail'),
        t('exams.excelScore'),
        t('exams.excelPercentage'),
        t('exams.excelCompletionDate'),
      ];
      summarySheet.columns = summaryHeaders.map((h) => ({
        header: h,
        key: h,
        width: Math.max(h.length + 4, 18),
      }));

      // Style summary header row
      summarySheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
      summarySheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF4F46E5' } };
      summarySheet.getRow(1).alignment = { horizontal: 'center' };

      qScores.forEach((s) => {
        const student = subjectStudents.find((st) => st.id === s.student_id);
        summarySheet.addRow({
          [summaryHeaders[0]]: student?.name || '—',
          [summaryHeaders[1]]: student?.email || '—',
          [summaryHeaders[2]]: `${s.score}/${s.total}`,
          [summaryHeaders[3]]: `${scorePercentage(s.score, s.total)}%`,
          [summaryHeaders[4]]: formatDate(s.completed_at, locale),
        });
      });

      // Auto-fit summary column widths
      summarySheet.columns.forEach((col, i) => {
        let maxLen = summaryHeaders[i].length;
        summarySheet.eachRow((row) => {
          const cellVal = row.getCell(i + 1).text || '';
          maxLen = Math.max(maxLen, cellVal.length);
        });
        col.width = maxLen + 4;
      });

      // ─── Sheet 2: Per-student answers matrix (one row per student, questions as columns) ───
      const questions = quiz.questions || [];
      const studentNameKey = t('exams.excelStudentName');
      const emailKey = t('exams.excelEmail');
      const submissionTimeKey = t('exams.excelCompletionDate');
      const scoreKey = t('exams.excelScore');

      // Build header labels
      const headerLabels: string[] = [studentNameKey, emailKey];
      questions.forEach((q, idx) => {
        const typeLabel = q.type === 'mcq' ? '☁' : q.type === 'boolean' ? '✓✗' : q.type === 'completion' ? '✍' : '🔗';
        const questionText = (q.question || '').substring(0, 60);
        headerLabels.push(`${t('exams.excelQuestion')}${idx + 1}: ${questionText}${q.question && q.question.length > 60 ? '...' : ''} ${typeLabel}`);
      });
      headerLabels.push(submissionTimeKey);
      headerLabels.push(scoreKey);

      const detailSheet = wb.addWorksheet(t('exams.excelDetailSheet'));
      detailSheet.columns = headerLabels.map((h, i) => ({
        header: h,
        key: `col${i}`,
        width: i === 0 ? 25 : i === 1 ? 30 : i === headerLabels.length - 2 ? 20 : i === headerLabels.length - 1 ? 12 : Math.min(50, Math.max(20, h.length + 2)),
      }));

      // Style detail header row
      const headerRow = detailSheet.getRow(1);
      headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      headerRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF4F46E5' } };
      headerRow.alignment = { horizontal: 'center', wrapText: true };
      headerRow.height = 30;

      // Build data rows with conditional formatting
      qScores.forEach((s) => {
        const student = subjectStudents.find((st) => st.id === s.student_id);
        const rowValues: (string | number)[] = [student?.name || '—', student?.email || '—'];

        questions.forEach((q, idx) => {
          // KEY FIX: match by questionIndex (original order), NOT array position
          // This handles shuffled quizzes where user_answers are sorted by original questionIndex
          const ua = s.user_answers?.find((a: { questionIndex: number }) => a.questionIndex === idx);
          if (!ua) {
            rowValues.push('—');
          } else if (q.type === 'matching' && typeof ua.answer === 'object') {
            const pairs = Object.entries(ua.answer as Record<string, string>)
              .map(([k, v]) => `${k}→${v}`)
              .join(', ');
            rowValues.push(pairs);
          } else {
            rowValues.push(String(ua.answer));
          }
        });

        // Submission time
        const submissionTime = s.completed_at
          ? new Date(s.completed_at).toLocaleString(locale === 'en' ? 'en-US' : 'ar-SA', {
              year: 'numeric',
              month: 'short',
              day: 'numeric',
              hour: '2-digit',
              minute: '2-digit',
            })
          : '—';
        rowValues.push(submissionTime);
        rowValues.push(`${s.score}/${s.total}`);

        const addedRow = detailSheet.addRow(rowValues);

        // Apply conditional formatting: green for correct, red for wrong
        questions.forEach((_, qIdx) => {
          const cell = addedRow.getCell(qIdx + 3); // +3: col 1=name, col 2=email, questions start at col 3
          // KEY FIX: match by questionIndex (original order), NOT array position
          const ua = s.user_answers?.find((a: { questionIndex: number }) => a.questionIndex === qIdx);
          if (ua) {
            if (ua.isCorrect) {
              // Correct answer: green background, green font
              cell.font = { color: { argb: 'FF16A34A' }, bold: false };
              cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFDCFCE7' } };
            } else {
              // Wrong answer: red background, red bold font
              cell.font = { color: { argb: 'FFDC2626' }, bold: true };
              cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEE2E2' } };
            }
          }
        });

        // Style score column
        const scoreCell = addedRow.getCell(headerLabels.length);
        scoreCell.font = { bold: true };
      });

      // Add borders to all cells in detail sheet
      detailSheet.eachRow((row) => {
        row.eachCell((cell) => {
          cell.border = {
            top: { style: 'thin', color: { argb: 'FFD1D5DB' } },
            left: { style: 'thin', color: { argb: 'FFD1D5DB' } },
            bottom: { style: 'thin', color: { argb: 'FFD1D5DB' } },
            right: { style: 'thin', color: { argb: 'FFD1D5DB' } },
          };
        });
      });

      // Also add borders to summary sheet
      summarySheet.eachRow((row) => {
        row.eachCell((cell) => {
          cell.border = {
            top: { style: 'thin', color: { argb: 'FFD1D5DB' } },
            left: { style: 'thin', color: { argb: 'FFD1D5DB' } },
            bottom: { style: 'thin', color: { argb: 'FFD1D5DB' } },
            right: { style: 'thin', color: { argb: 'FFD1D5DB' } },
          };
        });
      });

      // Generate file and trigger download
      const buffer = await wb.xlsx.writeBuffer();
      const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${quiz.title}_${t('exams.exportResults')}_${new Date().toISOString().split('T')[0]}.xlsx`;
      a.click();
      URL.revokeObjectURL(url);
      toast.success(t('exams.toastExportSuccess'));
    } catch (err) {
      console.error('Excel export error:', err);
      toast.error(t('exams.toastExportFailed'));
    }
  };

  // -------------------------------------------------------
  // Get quiz status
  // -------------------------------------------------------
  const getQuizStatus = (quiz: Quiz): 'scheduled' | 'active' | 'completed' | 'expired' | 'finished' => {
    if (!quiz) return 'active';
    if (isQuizFinished(quiz)) return 'finished';
    if (isQuizExpired(quiz)) return 'expired';
    if (quiz.scheduled_date) {
      const startTime = parseLocalDateTime(quiz.scheduled_date, quiz.scheduled_time || '00:00');
      if (startTime && startTime > new Date()) return 'scheduled';
    }
    // Check if student completed
    const completed = scores.find((s) => s.quiz_id === quiz.id);
    if (completed) return 'completed';
    return 'active';
  };

  // -------------------------------------------------------
  // Status badge
  // -------------------------------------------------------
  const getStatusBadge = (status: 'scheduled' | 'active' | 'completed' | 'expired' | 'finished') => {
    switch (status) {
      case 'scheduled':
        return (
          <Badge variant="outline" className="text-amber-700 dark:text-foreground border-amber-300 dark:border-border bg-amber-50 dark:bg-white/10 text-[10px]">
            <Clock className="h-2.5 w-2.5 me-1" />
            {t('exams.scheduled')}
          </Badge>
        );
      case 'active':
        return (
          <Badge className="bg-sky-100 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-sky-800 dark:text-foreground border-sky-200 dark:border-border text-[10px]">
            <Play className="h-2.5 w-2.5 me-1" />
            {t('exams.available')}
          </Badge>
        );
      case 'completed':
        return (
          <Badge variant="outline" className="text-teal-700 dark:text-foreground border-teal-300 bg-teal-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-[10px] dark:border-border">
            <Trophy className="h-2.5 w-2.5 me-1" />
            {t('exams.completed')}
          </Badge>
        );
      case 'expired':
        return (
          <Badge variant="outline" className="text-orange-700 border-orange-300 bg-orange-50 dark:bg-white/10 text-[10px] dark:text-foreground dark:border-border">
            <Clock className="h-2.5 w-2.5 me-1" />
            {t('exams.timeExpired')}
          </Badge>
        );
      case 'finished':
        return (
          <Badge variant="outline" className="text-muted-foreground text-[10px]">
            <ClipboardList className="h-2.5 w-2.5 me-1" />
            {t('exams.finishedLabel')}
          </Badge>
        );
      default:
        return null;
    }
  };

  // -------------------------------------------------------
  // Computed: split quizzes into scheduled, active and finished
  // - Scheduled: start time is in the future (hasn't started yet)
  // - Active: currently within the quiz time window (started but not ended)
  // - Finished: end time has passed or is_finished flag is set
  // -------------------------------------------------------
  const scheduledQuizzes = quizzes.filter((q) => {
    if (isQuizFinished(q)) return false;
    if (!q.scheduled_date) return false;
    const startTime = parseLocalDateTime(q.scheduled_date, q.scheduled_time || '00:00');
    return startTime !== null && startTime > new Date();
  });
  const activeQuizzes = quizzes.filter((q) => {
    if (isQuizFinished(q)) return false;
    // Not scheduled in the future → it's active (either no schedule, or time has come)
    if (q.scheduled_date) {
      const startTime = parseLocalDateTime(q.scheduled_date, q.scheduled_time || '00:00');
      if (startTime !== null && startTime > new Date()) return false; // scheduled in future → not active
    }
    return true;
  });
  const finishedQuizzes = quizzes.filter((q) => isQuizFinished(q));

  // -------------------------------------------------------
  // Render: Question builder (shared between create & edit)
  // -------------------------------------------------------
  const renderQuestionBuilder = () => (
    <div className="border-t pt-5">
      <h4 className="text-sm font-bold text-foreground mb-4 flex items-center gap-2">
        <Plus className="h-4 w-4 text-sky-700 dark:text-foreground" />
        {t('exams.addQuestion')}
      </h4>

      {/* Question type selector */}
      <div className="mb-4">
        <label className="text-sm font-medium text-foreground mb-1.5 block">{t('exams.questionType')}</label>
        <div className="flex flex-wrap gap-2">
          {[
            { type: 'mcq' as const, label: t('exams.mcqLabel') },
            { type: 'boolean' as const, label: t('exams.booleanLabel') },
            { type: 'completion' as const, label: t('exams.completionLabel') },
            { type: 'matching' as const, label: t('exams.matchingLabel') },
          ].map((opt) => (
            <button
              key={opt.type}
              onClick={() => setCurrentQuestionType(opt.type)}
              disabled={savingQuiz}
              className={`rounded-lg border px-3 py-2 text-xs font-medium transition-all ${
                currentQuestionType === opt.type
                  ? 'border-sky-600 bg-sky-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-sky-800 dark:text-foreground'
                  : 'border-border text-muted-foreground hover:bg-muted/50'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {/* Question text */}
      <div className="mb-4">
        <label className="text-sm font-medium text-foreground mb-1.5 block">{t('exams.questionText')}</label>
        <input
          type="text"
          value={currentQuestionText}
          onChange={(e) => setCurrentQuestionText(e.target.value)}
          placeholder={
            currentQuestionType === 'completion'
              ? t('exams.completionPlaceholder')
              : t('exams.questionPlaceholder')
          }
          className="w-full rounded-lg border bg-background px-3 py-2.5 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-sky-600/30 focus:border-sky-600 transition-colors"
          disabled={savingQuiz}
          dir={direction}
        />
      </div>

      {/* MCQ options */}
      {currentQuestionType === 'mcq' && (
        <div className="space-y-2 mb-4">
          <label className="text-sm font-medium text-foreground mb-1.5 block">{t('exams.options')}</label>
          {mcqOptions.map((opt, idx) => (
            <div key={idx} className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setMcqCorrect(idx)}
                className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-2 transition-colors ${
                  mcqCorrect === idx
                    ? 'border-sky-600 bg-sky-600 text-white dark:bg-sky-600 dark:text-white'
                    : 'border-muted-foreground/30 hover:border-sky-400'
                }`}
              >
                {mcqCorrect === idx && <CheckCircle2 className="h-3.5 w-3.5" />}
              </button>
              <input
                type="text"
                value={opt}
                onChange={(e) => {
                  const newOpts = [...mcqOptions];
                  newOpts[idx] = e.target.value;
                  setMcqOptions(newOpts);
                }}
                placeholder={`${t('exams.optionLabel', { index: getOptionLabel(idx) })}`}
                className="flex-1 rounded-lg border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-sky-600/30 focus:border-sky-600 transition-colors"
                disabled={savingQuiz}
                dir={direction}
              />
            </div>
          ))}
          <p className="text-xs text-muted-foreground">{t('exams.selectCorrectAnswer')}</p>
        </div>
      )}

      {/* Boolean */}
      {currentQuestionType === 'boolean' && (
        <div className="mb-4">
          <label className="text-sm font-medium text-foreground mb-1.5 block">{t('exams.correctAnswer')}</label>
          <div className="flex gap-2">
            <button
              onClick={() => setBooleanCorrect(true)}
              disabled={savingQuiz}
              className={`rounded-lg border px-5 py-2.5 text-sm font-medium transition-all ${
                booleanCorrect
                  ? 'border-sky-600 bg-sky-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-sky-800 dark:text-foreground'
                  : 'border-border text-muted-foreground hover:bg-muted/50'
              }`}
            >
              {t('quiz.booleanTrue')}
            </button>
            <button
              onClick={() => setBooleanCorrect(false)}
              disabled={savingQuiz}
              className={`rounded-lg border px-5 py-2.5 text-sm font-medium transition-all ${
                !booleanCorrect
                  ? 'border-rose-500 bg-rose-50 dark:bg-rose-500/15 text-rose-700 dark:text-rose-300'
                  : 'border-border text-muted-foreground hover:bg-muted/50'
              }`}
            >
              {t('quiz.booleanFalse')}
            </button>
          </div>
        </div>
      )}

      {/* Completion */}
      {currentQuestionType === 'completion' && (
        <div className="mb-4">
          <label className="text-sm font-medium text-foreground mb-1.5 block">{t('exams.correctAnswer')}</label>
          <input
            type="text"
            value={completionAnswer}
            onChange={(e) => setCompletionAnswer(e.target.value)}
            placeholder={t('exams.correctAnswerPlaceholder')}
            className="w-full rounded-lg border bg-background px-3 py-2.5 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-sky-600/30 focus:border-sky-600 transition-colors"
            disabled={savingQuiz}
            dir={direction}
          />
        </div>
      )}

      {/* Matching */}
      {currentQuestionType === 'matching' && (
        <div className="space-y-3 mb-4">
          <label className="text-sm font-medium text-foreground mb-1.5 block">{t('exams.matchingPairs')}</label>
          {matchingPairs.map((pair, idx) => (
            <div key={idx} className="flex items-center gap-2">
              <GripVertical className="h-4 w-4 text-muted-foreground shrink-0" />
              <input
                type="text"
                value={pair.key}
                onChange={(e) => {
                  const newPairs = [...matchingPairs];
                  newPairs[idx] = { ...newPairs[idx], key: e.target.value };
                  setMatchingPairs(newPairs);
                }}
                placeholder={t('exams.itemPlaceholder')}
                className="flex-1 rounded-lg border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-sky-600/30 focus:border-sky-600 transition-colors"
                disabled={savingQuiz}
                dir={direction}
              />
              <span className="text-muted-foreground text-sm">←</span>
              <input
                type="text"
                value={pair.value}
                onChange={(e) => {
                  const newPairs = [...matchingPairs];
                  newPairs[idx] = { ...newPairs[idx], value: e.target.value };
                  setMatchingPairs(newPairs);
                }}
                placeholder={t('exams.matchPlaceholder')}
                className="flex-1 rounded-lg border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-sky-600/30 focus:border-sky-600 transition-colors"
                disabled={savingQuiz}
                dir={direction}
              />
              {matchingPairs.length > 1 && (
                <button
                  onClick={() => {
                    setMatchingPairs(matchingPairs.filter((_, i) => i !== idx));
                  }}
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-rose-500 hover:bg-rose-50 transition-colors dark:hover:bg-rose-500/15"
                  disabled={savingQuiz}
                >
                  <Minus className="h-4 w-4" />
                </button>
              )}
            </div>
          ))}
          <button
            onClick={() => setMatchingPairs([...matchingPairs, { key: '', value: '' }])}
            disabled={savingQuiz}
            className="flex items-center gap-1 text-xs font-medium text-sky-700 dark:text-foreground hover:text-sky-800 transition-colors dark:hover:text-foreground"
          >
            <Plus className="h-3.5 w-3.5" />
            {t('exams.addPair')}
          </button>
        </div>
      )}

      {/* Add question button */}
      <button
        onClick={handleAddQuestion}
        disabled={savingQuiz}
        className="flex items-center gap-2 rounded-lg border-2 border-dashed border-sky-300 dark:border-border bg-sky-50/30 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm px-4 py-3 text-sm font-medium text-sky-800 dark:text-foreground hover:bg-sky-50 dark:hover:bg-sky-900/30 hover:border-sky-400 transition-colors w-full justify-center"
      >
        <Plus className="h-4 w-4" />
        {t('exams.addQuestion')}
      </button>
    </div>
  );

  // -------------------------------------------------------
  // Render: Added questions list
  // -------------------------------------------------------
  const renderQuestionsList = () => {
    if (quizQuestions.length === 0) return null;
    return (
      <div className="border-t pt-5">
        <h4 className="text-sm font-bold text-foreground mb-3">
          {t('exams.addedQuestions', { count: quizQuestions.length })}
        </h4>
        <div className="space-y-2 max-h-60 overflow-y-auto custom-scrollbar">
          {quizQuestions.map((q, idx) => (
            <div key={idx} className="flex items-center gap-3 rounded-lg border bg-muted/30 p-3">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-sky-100 dark:bg-white/15 dark:border dark:border-border text-sky-800 dark:text-foreground text-xs font-bold">
                {idx + 1}
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-foreground truncate">{q.question}</p>
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="text-xs text-muted-foreground">
                    {q.type === 'mcq' ? t('exams.mcqLabel') : q.type === 'boolean' ? t('exams.booleanLabel') : q.type === 'completion' ? t('exams.completionLabel') : t('exams.matchingLabel')}
                  </span>
                  {/* v136: teacher-only difficulty badge */}
                  {q.difficulty && (
                    <span className={`text-[10px] px-1.5 py-0.5 rounded ${
                      q.difficulty === 'easy'
                        ? 'bg-emerald-100 text-emerald-700 dark:bg-white/10 dark:text-foreground'
                        : q.difficulty === 'medium'
                          ? 'bg-sky-100 text-sky-700 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm dark:text-foreground'
                          : q.difficulty === 'hard'
                            ? 'bg-amber-100 text-amber-700 dark:bg-white/10 dark:text-foreground'
                            : 'bg-rose-100 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300'
                    }`}>
                      {q.difficulty === 'easy' ? t('quiz.difficultyEasy') : q.difficulty === 'medium' ? t('quiz.difficultyMedium') : q.difficulty === 'hard' ? t('quiz.difficultyHard') : t('quiz.difficultyVeryHard')}
                    </span>
                  )}
                </div>
              </div>
              <button
                onClick={() => handleRemoveQuestion(idx)}
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-rose-500 hover:bg-rose-50 transition-colors dark:hover:bg-rose-500/15"
                disabled={savingQuiz}
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>
      </div>
    );
  };

  // -------------------------------------------------------
  // Render: Create/Edit Quiz Modal
  // -------------------------------------------------------
  const renderQuizModal = () => (
    <AnimatePresence>
      {quizModalOpen && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, pointerEvents: 'none' as const }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4"
          onClick={() => { if (!savingQuiz) { setQuizModalOpen(false); resetQuizForm(); } }}
        >
          <motion.div
            initial={{ scale: 0.95, opacity: 0, y: 10 }}
            animate={{ scale: 1, opacity: 1, y: 0 }}
            exit={{ scale: 0.95, opacity: 0, y: 10, pointerEvents: 'none' as const }}
            transition={{ type: 'spring', stiffness: 400, damping: 30 }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-2xl rounded-2xl border bg-background shadow-xl max-h-[92vh] sm:max-h-[85vh] overflow-y-auto"
            dir={direction}
          >
            {/* Header */}
            <div className="flex items-center justify-between border-b p-4 sm:p-5 sticky top-0 bg-background z-10">
              <h3 className="text-base sm:text-lg font-bold text-foreground flex items-center gap-2 min-w-0 truncate">
                <ClipboardList className="h-5 w-5 text-sky-700 dark:text-foreground shrink-0" />
                <span className="truncate">{editingQuiz ? t('exams.editQuiz') : t('exams.createQuiz')}</span>
              </h3>
              <button
                onClick={() => { if (!savingQuiz) { setQuizModalOpen(false); resetQuizForm(); } }}
                className="flex h-9 w-9 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground transition-colors shrink-0 touch-manipulation"
                aria-label={t('common.close')}
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {/* Body */}
            <div className="p-4 sm:p-5 space-y-5">
              {/* Which lesson / unit this quiz was created for */}
              {!editingQuiz && quizPrefillLabel && (
                <div className="flex items-center gap-2 rounded-lg border border-sky-200 bg-sky-50/60 px-3 py-2 text-xs text-sky-800 dark:border-border dark:bg-white/10 dark:text-foreground">
                  <Link2 className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{t('quizPrefillAttached', { label: quizPrefillLabel }) || `مرتبط بـ: ${quizPrefillLabel}`}</span>
                </div>
              )}

              {/* Title */}
              <div>
                <label className="text-sm font-medium text-foreground mb-1.5 block">{t('exams.quizTitle')}</label>
                <input
                  type="text"
                  value={quizTitle}
                  onChange={(e) => setQuizTitle(e.target.value)}
                  placeholder={t('exams.quizTitlePlaceholder')}
                  className="w-full rounded-lg border bg-background px-3 py-2.5 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-sky-600/30 focus:border-sky-600 transition-colors"
                  disabled={savingQuiz || generatingFromAi}
                  dir={direction}
                />
              </div>

              {/* Duration & date/time — Schedule Section */}
              <div className="rounded-lg border border-sky-200 dark:border-border bg-sky-50/30 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm p-4 space-y-3">
                <div className="flex items-center gap-2">
                  <Clock className="h-4 w-4 text-sky-700 dark:text-foreground" />
                  <span className="text-sm font-bold text-sky-800 dark:text-foreground">{t('exams.scheduleSection') || 'مواعيد الاختبار'}</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
                  <div>
                    <label className="text-xs font-medium text-foreground mb-1 block">{t('exams.duration')} ({t('exams.minutes') || 'دقيقة'})</label>
                    <input
                      type="number"
                      value={quizDuration}
                      onChange={(e) => setQuizDuration(e.target.value)}
                      placeholder="30"
                      className="w-full rounded-lg border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-sky-600/30 focus:border-sky-600 transition-colors"
                      disabled={savingQuiz || generatingFromAi}
                      dir="ltr"
                    />
                  </div>
                  <div>
                    <label className="text-xs font-medium text-foreground mb-1 block">{t('exams.startDate') || 'تاريخ البدء'}</label>
                    <input
                      type="date"
                      value={quizDate}
                      onChange={(e) => setQuizDate(e.target.value)}
                      className="w-full rounded-lg border bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-sky-600/30 focus:border-sky-600 transition-colors"
                      disabled={savingQuiz || generatingFromAi}
                    />
                  </div>
                  <div>
                    <label className="text-xs font-medium text-foreground mb-1 block">{t('exams.startTime') || 'وقت البدء'}</label>
                    <input
                      type="time"
                      value={quizTime}
                      onChange={(e) => setQuizTime(e.target.value)}
                      className="w-full rounded-lg border bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-sky-600/30 focus:border-sky-600 transition-colors"
                      disabled={savingQuiz || generatingFromAi}
                    />
                  </div>
                </div>
                {/* End time hint (computed from start + duration) */}
                {quizDate && quizTime && quizDuration && parseInt(quizDuration) > 0 && (
                  <div className="flex items-center gap-2 text-xs text-sky-700 dark:text-foreground bg-sky-100/50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm rounded-md px-3 py-2">
                    <Clock className="h-3.5 w-3.5" />
                    <span>
                      {t('exams.endTimeHint') || 'ينتهي في'}: {(() => {
                        try {
                          const start = new Date(`${quizDate}T${quizTime}`);
                          const end = new Date(start.getTime() + parseInt(quizDuration) * 60000);
                          return end.toLocaleTimeString(locale === 'ar' ? 'ar-SA' : 'en-US', { hour: '2-digit', minute: '2-digit' }) + ' — ' + end.toLocaleDateString(locale === 'ar' ? 'ar-SA' : 'en-US', { month: 'short', day: 'numeric' });
                        } catch { return ''; }
                      })()}
                    </span>
                  </div>
                )}
              </div>

              {/* ─── Quiz Settings (results, review, retake, shuffle, pass mark) ─── */}
              <div className="space-y-2.5">
                <div className="flex items-center gap-2">
                  <Settings className="h-4 w-4 text-sky-700 dark:text-foreground" />
                  <span className="text-sm font-semibold text-foreground">{t('exams.quizSettings')}</span>
                </div>
                <div className="grid grid-cols-1 gap-2">
                  {([
                    { key: 'results', icon: <EyeIcon className="h-4 w-4" />, label: t('quiz.showResults'), desc: t('quiz.showResultsDesc'), checked: quizShowResults, set: setQuizShowResults },
                    { key: 'review', icon: <Eye className="h-4 w-4" />, label: t('quiz.showReview'), desc: t('quiz.showReviewDesc'), checked: quizShowReview, set: setQuizShowReview },
                    { key: 'retake', icon: <RotateCcw className="h-4 w-4" />, label: t('quiz.allowRetake'), desc: t('quiz.allowRetakeDesc'), checked: quizAllowRetake, set: setQuizAllowRetake },
                    { key: 'face', icon: <span className="text-sm">🙂</span>, label: tr('التحقق بالكاميرا (الوجه)', 'Camera check (face)'), desc: tr('يجب أن يتحقق الطالب من وجهه قبل فتح الاختبار وعند التسليم. بدون التحقق لا يمكن الدخول، ولا استثناء.', 'Students must verify their face before opening the quiz and when submitting. No check, no entry, no exceptions.'), checked: quizRequireFace, set: setQuizRequireFace },
                    { key: 'bio', icon: <span className="text-sm">🔐</span>, label: tr('التأكيد بالبصمة', 'Fingerprint confirmation'), desc: tr('يؤكّد الطالب على التطبيق ببصمته عند البدء وعند التسليم. إذا لم توجد بصمة يُسجَّل الدخول كغير مؤكَّد ولا يُمنع.', 'Students on the app confirm with their fingerprint at start and submit. Without a fingerprint it is recorded as unconfirmed and not blocked.'), checked: quizRequireBio, set: setQuizRequireBio },
                    { key: 'shuffle', icon: <Shuffle className="h-4 w-4" />, label: t('quiz.shuffleQuestions'), desc: t('quiz.shuffleOptions'), checked: quizShuffleQuestions, set: setQuizShuffleQuestions },
                    { key: 'hideKey', icon: <Eye className="h-4 w-4" />, label: tr('إخفاء الإجابات مع إعادة المحاولة', 'Hide the answers while a retake is open'), desc: tr('لا تُعرض الإجابة الصحيحة ما دام الطالب يستطيع إعادة المحاولة.', 'The correct answer is not shown while the student can still retake.'), checked: quizHideKeyOnRetake, set: setQuizHideKeyOnRetake },
                    { key: 'duration', icon: <Clock className="h-4 w-4" />, label: tr('احتساب المدة على الخادم', 'Enforce the duration on the server'), desc: tr('يُرفض التسليم بعد انتهاء المدة، والعدّ يبدأ من فتح الطالب للاختبار.', 'A submit after the duration is refused, timed from the moment the student opened the quiz.'), checked: quizEnforceDuration, set: setQuizEnforceDuration },
                    { key: 'strict', icon: <CheckCircle2 className="h-4 w-4" />, label: tr('تصحيح صارم للإكمال', 'Strict grading for fill-in answers'), desc: tr('مطابقة تامة بعد التطبيع، بلا تقدير آلي. إيقافه يعيد التصحيح المرن القديم.', 'Exact match after normalisation, no AI estimate. Turning it off restores the old lenient grading.'), checked: quizStrictCompletion, set: setQuizStrictCompletion },
                    { key: 'editAfter', icon: <PenLine className="h-4 w-4" />, label: tr('السماح بتعديل الأسئلة بعد أداء الطلاب', 'Allow editing questions after attempts'), desc: tr('بدون هذا الخيار يُمنع تغيير أسئلة اختبار أدّاه طلاب، لأن ذلك يغيّر معنى إجاباتهم المحفوظة.', 'Without this, a quiz that students already took cannot have its questions changed, because that rewrites what their stored answers mean.'), checked: quizAllowEditWithAttempts, set: setQuizAllowEditWithAttempts },
                  ] as Array<{ key: string; icon: ReactNode; label: string; desc: string; checked: boolean; set: (v: boolean) => void }>).map((row) => (
                    <div key={row.key} className="flex items-start gap-3 rounded-lg border p-3" dir={direction}>
                      <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-teal-50 dark:bg-white/15 dark:border dark:border-border text-teal-700 dark:text-foreground">{row.icon}</span>
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-medium text-foreground leading-snug">{row.label}</p>
                        <p className="mt-0.5 text-xs text-muted-foreground leading-snug">{row.desc}</p>
                      </div>
                      <Switch checked={row.checked} onCheckedChange={row.set} disabled={savingQuiz || generatingFromAi} className="mt-1 shrink-0" dir="ltr" />
                    </div>
                  ))}
                </div>

                {/* The gate switch and its pass mark. Without these a teacher cannot make a gate at all. */}
                <div className="rounded-lg border p-3" dir={direction}>
                  <div className="flex items-start gap-3">
                    <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-teal-50 dark:bg-white/15 dark:border dark:border-border text-teal-700 dark:text-foreground"><Lock className="h-4 w-4" /></span>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium text-foreground leading-snug">{tr('اختبار البوابة', 'Gate quiz')}</p>
                      <p className="mt-0.5 text-xs text-muted-foreground leading-snug">{tr('يمنع ما تختاره أدناه حتى يجتازه الطالب.', 'It holds what you choose below until the student passes it.')}</p>
                    </div>
                    <Switch checked={quizIsGate} onCheckedChange={setQuizIsGate} disabled={savingQuiz || generatingFromAi} className="mt-1 shrink-0" dir="ltr" />
                  </div>
                  {quizIsGate && (
                    <div className="mt-3 flex items-center gap-2" dir={direction}>
                      <label className="text-xs font-medium text-foreground">{t('exams.passThresholdLabel') || 'الحد الأدنى للنجاح (%)'}</label>
                      <input
                        type="number"
                        min={0}
                        max={100}
                        value={quizPassThreshold}
                        onChange={(e) => setQuizPassThreshold(e.target.value)}
                        placeholder="60"
                        className="h-8 w-20 rounded-lg border bg-background px-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-sky-600/30 focus:border-sky-600"
                        dir="ltr"
                      />
                      <span className="text-xs text-muted-foreground">%</span>
                    </div>
                  )}
                </div>

                {quizIsGate && (
                  <div className="rounded-lg border p-3" dir={direction}>
                    <p className="text-sm font-medium text-foreground leading-snug">
                      {tr('ماذا يمنع اختبار البوابة؟', 'What does the gate quiz block?')}
                    </p>
                    <div className="mt-2 flex flex-wrap gap-2">
                      {([
                        { id: 'warn', label: tr('تنبيه فقط', 'Warning only') },
                        { id: 'next_lesson', label: tr('الدرس التالي', 'The next lesson') },
                        { id: 'next_unit', label: tr('الوحدة التالية', 'The next unit') },
                      ] as Array<{ id: 'warn' | 'next_lesson' | 'next_unit'; label: string }>).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setQuizGateMode(opt.id)}
                          className={`h-8 rounded-full border px-3 text-xs font-medium transition-colors ${quizGateMode === opt.id ? 'border-sky-600 bg-sky-600 text-white' : 'border-border bg-card text-foreground hover:bg-sky-50 dark:hover:bg-white/10'}`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* v145: split into pages. Always shown: AI/bank quizzes have no questions yet at this point. */}
              {(

                <div>
                  <label className="text-sm font-medium text-foreground mb-0.5 block leading-snug">
                    {direction === 'rtl' ? 'عدد الأسئلة في كل صفحة' : 'Questions per page'}
                  </label>
                  <p className="mb-2 text-xs text-muted-foreground leading-snug">
                    {direction === 'rtl' ? 'فارغ = سؤال واحد في كل مرة. يعمل فقط لو الاختبار أكثر من ٥ أسئلة.' : 'Empty = one at a time. Applies only to quizzes with more than 5 questions.'}
                  </p>
                  <input
                    type="number"
                    min={2}
                    max={50}
                    value={quizQuestionsPerPage}
                    onChange={(e) => setQuizQuestionsPerPage(e.target.value)}
                    disabled={savingQuiz || generatingFromAi}
                    className="w-full rounded-lg border bg-background px-3 py-2 text-sm"
                    placeholder={direction === 'rtl' ? 'مثال: 5' : 'e.g. 5'}
                    dir="ltr"
                  />
                  {quizQuestionsPerPage && parseInt(quizQuestionsPerPage, 10) > 1 && quizQuestions.length > 5 && (
                    <p className="mt-1 text-xs text-muted-foreground">
                      {direction === 'rtl'
                        ? `${Math.ceil(quizQuestions.length / parseInt(quizQuestionsPerPage, 10))} صفحات. تُصحَّح الإجابات عند التسليم.`
                        : `${Math.ceil(quizQuestions.length / parseInt(quizQuestionsPerPage, 10))} pages. Answers are graded on submit.`}
                    </p>
                  )}
                </div>
              )}

              {/* ─── Quiz Input Mode Toggle (only for new quizzes, not editing) ─── */}
              {!editingQuiz && (
                <div>
                  <label className="text-sm font-medium text-foreground mb-1.5 block">{t('exams.creationMethod')}</label>
                  <div className="flex flex-wrap gap-2">
                    <button
                      onClick={() => setQuizInputMode('manual')}
                      disabled={savingQuiz || generatingFromAi}
                      className={`flex items-center gap-2 rounded-lg border px-4 py-2.5 text-sm font-medium transition-all ${
                        quizInputMode === 'manual'
                          ? 'border-sky-500 bg-sky-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-sky-700 dark:text-foreground'
                          : 'border-border text-muted-foreground hover:bg-muted/50'
                      }`}
                    >
                      <Pencil className="h-4 w-4" />
                      {t('exams.manualEntry')}
                    </button>
                    <button
                      onClick={() => {
                        setQuizInputMode('ai-file');
                        loadCourseFiles();
                      }}
                      disabled={savingQuiz || generatingFromAi}
                      className={`flex items-center gap-2 rounded-lg border px-4 py-2.5 text-sm font-medium transition-all ${
                        quizInputMode === 'ai-file'
                          ? 'border-teal-500 bg-teal-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-teal-700 dark:text-foreground'
                          : 'border-border text-muted-foreground hover:bg-muted/50'
                      }`}
                    >
                      <Sparkles className="h-4 w-4" />
                      {t('exams.fromCourseFile')}
                    </button>
                    <button
                      onClick={() => {
                        setQuizInputMode('bank');
                        loadSubjectBanks();
                      }}
                      disabled={savingQuiz || generatingFromAi}
                      className={`flex items-center gap-2 rounded-lg border px-4 py-2.5 text-sm font-medium transition-all ${
                        quizInputMode === 'bank'
                          ? 'border-violet-500 bg-violet-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-violet-700 dark:text-foreground'
                          : 'border-border text-muted-foreground hover:bg-muted/50'
                      }`}
                    >
                      <Database className="h-4 w-4" />
                      {t('exams.fromQuestionBank')}
                    </button>
                  </div>
                </div>
              )}

              {/* ─── AI File Quiz Generation Section ─── */}
              {quizInputMode === 'ai-file' && !editingQuiz && (
                <div className="space-y-4 rounded-xl border border-teal-200 dark:border-border bg-teal-50/30 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm p-4">
                  {/* Section header */}
                  <div className="flex items-center gap-3">
                    <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-teal-100 dark:bg-white/15 dark:border dark:border-border">
                      <Sparkles className="h-4 w-4 text-teal-600 dark:text-foreground" />
                    </div>
                    <div>
                      <p className="text-sm font-bold text-teal-700 dark:text-foreground">{t('exams.createFromFileTitle')}</p>
                      <p className="text-xs text-teal-600/70">{t('exams.createFromFileDesc')}</p>
                    </div>
                  </div>

                  {/* v136: Difficulty strategy (level / mix / content scope) */}
                  <DifficultySelector
                    difficulty={aiQuizDifficulty}
                    onDifficultyChange={setAiQuizDifficulty}
                    mixCounts={aiQuizMixCounts}
                    onMixCountsChange={setAiQuizMixCounts}
                    contentScope={aiQuizContentScope}
                    onContentScopeChange={setAiQuizContentScope}
                    disabled={generatingFromAi}
                  />

                  {/* v136-fix: question types & counts stay visible in EVERY difficulty mode, including mixed (they define the quiz total) */}
                  <div className="space-y-2">
                    <label className="text-sm font-medium text-foreground">{t('exams.questionTypesAndCount')}</label>
                    {([
                      { key: 'mcq' as const, label: t('exams.mcqLabel'), icon: <ListChecks className="h-4 w-4" /> },
                      { key: 'boolean' as const, label: t('exams.booleanLabel'), icon: <CheckCircle2 className="h-4 w-4" /> },
                      { key: 'completion' as const, label: t('exams.completionLabel'), icon: <Type className="h-4 w-4" /> },
                      { key: 'matching' as const, label: t('exams.matchingLabel'), icon: <Link2 className="h-4 w-4" /> },
                    ]).map((qt) => (
                      <div key={qt.key} className="flex items-center justify-between gap-3 rounded-lg border bg-card p-2.5">
                        <div className="flex items-center gap-2 text-sm font-medium text-foreground">
                          {qt.icon}
                          {qt.label}
                        </div>
                        <div className="flex items-center gap-1.5">
                          <button
                            onClick={() => setAiQuizConfigTypes(prev => ({ ...prev, [qt.key]: Math.max(0, prev[qt.key] - 1) }))}
                            disabled={generatingFromAi}
                            className="flex h-6 w-6 items-center justify-center rounded border text-muted-foreground hover:bg-muted transition-colors text-xs"
                          >
                            -
                          </button>
                          <span className="w-6 text-center text-sm font-bold text-foreground">{aiQuizConfigTypes[qt.key]}</span>
                          <button
                            onClick={() => setAiQuizConfigTypes(prev => ({ ...prev, [qt.key]: prev[qt.key] + 1 }))}
                            disabled={generatingFromAi}
                            className="flex h-6 w-6 items-center justify-center rounded border text-muted-foreground hover:bg-muted transition-colors text-xs"
                          >
                            +
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Course files selection */}
                  <div>
                    <label className="text-sm font-medium text-foreground mb-1.5 block">{t('exams.selectCourseFile')}</label>
                    {loadingCourseFiles ? (
                      <div className="flex items-center justify-center py-6 gap-2">
                        <Loader2 className="h-5 w-5 animate-spin text-teal-600 dark:text-foreground" />
                        <span className="text-sm text-muted-foreground">{t('exams.loadingFiles')}</span>
                      </div>
                    ) : courseFiles.length === 0 ? (
                      <div className="flex flex-col items-center justify-center py-6 gap-2 rounded-lg border-2 border-dashed border-teal-300 dark:border-border bg-teal-50/30 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm">
                        <FolderOpen className="h-8 w-8 text-teal-400" />
                        <span className="text-sm text-muted-foreground">{t('exams.noDocumentFiles')}</span>
                        <span className="text-xs text-muted-foreground/60">{t('exams.uploadDocsHint')}</span>
                      </div>
                    ) : (
                      <div className="max-h-48 overflow-y-auto custom-scrollbar space-y-2">
                        {courseFiles.map((file) => {
                          const isPdf = /\.pdf$/i.test(file.file_name);
                          return (
                            <button
                              key={file.id}
                              onClick={() => setSelectedCourseFile(file)}
                              disabled={generatingFromAi}
                              className={`flex items-center gap-3 w-full rounded-lg border p-3 text-end transition-all ${
                                selectedCourseFile?.id === file.id
                                  ? 'border-teal-500 bg-teal-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm'
                                  : 'border-border hover:bg-muted/50'
                              }`}
                            >
                              <div className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${
                                isPdf ? 'bg-rose-100 dark:bg-rose-500/15' : 'bg-blue-100 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm'
                              }`}>
                                {isPdf ? (
                                  <FileText className="h-4 w-4 text-rose-600 dark:text-rose-300" />
                                ) : (
                                  <FileText className="h-4 w-4 text-blue-600 dark:text-foreground" />
                                )}
                              </div>
                              <div className="min-w-0 flex-1">
                                <p className="text-sm font-medium text-foreground truncate">{file.file_name}</p>
                                <div className="flex items-center gap-2 mt-0.5 text-xs text-muted-foreground">
                                  <span>{isPdf ? 'PDF' : 'Word'}</span>
                                  <span className="text-muted-foreground/40">•</span>
                                  <span>{(file.file_size / 1024).toFixed(0)} KB</span>
                                </div>
                              </div>
                              {selectedCourseFile?.id === file.id && (
                                <CheckCircle2 className="h-4 w-4 text-teal-600 shrink-0 dark:text-foreground" />
                              )}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* Generate button */}
                  <button
                    onClick={handleGenerateFromAiFile}
                    disabled={generatingFromAi || !selectedCourseFile}
                    className="flex items-center gap-2 rounded-lg bg-teal-600 hover:bg-teal-700 px-4 py-2.5 text-sm font-medium text-white shadow-sm transition-colors disabled:opacity-60 disabled:cursor-not-allowed w-full justify-center dark:bg-teal-600 dark:text-white"
                  >
                    {generatingFromAi ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        {t('exams.generatingQuestions')}
                      </>
                    ) : (
                      <>
                        <Sparkles className="h-4 w-4" />
                        {t('exams.generateFromFile')}
                      </>
                    )}
                  </button>
                </div>
              )}

              {/* ─── Import from Bank Section ─── */}
              {quizInputMode === 'bank' && !editingQuiz && (
                <div className="space-y-4 rounded-xl border border-violet-200 dark:border-border bg-violet-50/30 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm p-4">
                  {/* Section header */}
                  <div className="flex items-center gap-3">
                    <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-violet-100 dark:bg-white/15 dark:border dark:border-border">
                      <Database className="h-4 w-4 text-violet-600 dark:text-foreground" />
                    </div>
                    <div>
                      <p className="text-sm font-bold text-violet-700 dark:text-foreground">{t('exams.importFromBankTitle')}</p>
                      <p className="text-xs text-violet-600/70">{t('exams.importFromBankDesc')}</p>
                    </div>
                  </div>

                  {/* Bank selection */}
                  {loadingBanks ? (
                    <div className="flex items-center justify-center py-6 gap-2">
                      <Loader2 className="h-5 w-5 animate-spin text-violet-600 dark:text-foreground" />
                      <span className="text-sm text-muted-foreground">{t('exams.loadingBanks')}</span>
                    </div>
                  ) : subjectBanks.length === 0 ? (
                    <div className="flex flex-col items-center justify-center py-6 gap-2 rounded-lg border-2 border-dashed border-violet-300 dark:border-border bg-violet-50/30 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm">
                      <Database className="h-8 w-8 text-violet-400" />
                      <span className="text-sm text-muted-foreground">{t('exams.noBanksInCourse')}</span>
                      <span className="text-xs text-muted-foreground/60">{t('exams.createBankHint')}</span>
                    </div>
                  ) : !selectedBank ? (
                    <div className="max-h-48 overflow-y-auto custom-scrollbar space-y-2">
                      {subjectBanks.map((bank) => (
                        <button
                          key={bank.id}
                          onClick={() => handleSelectBank(bank)}
                          disabled={importingFromBank}
                          className={`flex items-center gap-3 w-full rounded-lg border p-3 text-end transition-all ${
                            'border-border hover:bg-violet-50 dark:hover:bg-violet-900/15'
                          }`}
                        >
                          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-violet-100 dark:bg-white/15 dark:border dark:border-border">
                            <BookOpen className="h-4 w-4 text-violet-600 dark:text-foreground" />
                          </div>
                          <div className="min-w-0 flex-1">
                            <p className="text-sm font-medium text-foreground truncate">{bank.name}</p>
                            <p className="text-xs text-muted-foreground">{t('exams.questionCount', { count: bank.question_count || 0 })}</p>
                          </div>
                        </button>
                      ))}
                    </div>
                  ) : (
                    /* Selected bank — show questions for selection */
                    <div className="space-y-3">
                      {/* Bank header with back button */}
                      <div className="flex items-center gap-2">
                        <button
                          onClick={() => { setSelectedBank(null); setBankQuestions([]); setSelectedBankQuestionIds(new Set()); }}
                          disabled={importingFromBank}
                          className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted transition-colors"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                        <span className="text-sm font-medium text-foreground">{selectedBank.name}</span>
                        <span className="text-xs text-muted-foreground">({t('exams.questionCount', { count: bankQuestions.length })})</span>
                        {/* v136: difficulty filter */}
                        <select
                          value={bankDifficultyFilter}
                          onChange={(e) => setBankDifficultyFilter(e.target.value)}
                          disabled={importingFromBank}
                          className="ms-auto text-xs rounded-md border border-border bg-card px-1.5 py-1 text-foreground max-w-[9rem]"
                          aria-label={t('questionBank.filterByDifficulty')}
                        >
                          <option value="">{t('questionBank.allLevels')}</option>
                          <option value="easy">{t('quiz.difficultyEasy')}</option>
                          <option value="medium">{t('quiz.difficultyMedium')}</option>
                          <option value="hard">{t('quiz.difficultyHard')}</option>
                          <option value="very_hard">{t('quiz.difficultyVeryHard')}</option>
                        </select>
                        <button
                          onClick={() => {
                            const visible = bankQuestions.filter(q => !bankDifficultyFilter || q.difficulty === bankDifficultyFilter);
                            if (selectedBankQuestionIds.size === visible.length) {
                              setSelectedBankQuestionIds(new Set());
                            } else {
                              setSelectedBankQuestionIds(new Set(visible.map(q => q.id)));
                            }
                          }}
                          className="text-xs text-violet-600 dark:text-foreground hover:underline"
                        >
                          {selectedBankQuestionIds.size === bankQuestions.filter(q => !bankDifficultyFilter || q.difficulty === bankDifficultyFilter).length ? t('exams.deselectAll') : t('exams.selectAll')}
                        </button>
                      </div>

                      {/* Questions list with checkboxes (filtered by difficulty) */}
                      {bankQuestions.length === 0 ? (
                        <div className="py-4 text-center text-xs text-muted-foreground">{t('exams.noQuestionsInBank')}</div>
                      ) : bankQuestions.filter(q => !bankDifficultyFilter || q.difficulty === bankDifficultyFilter).length === 0 ? (
                        <div className="py-4 text-center text-xs text-muted-foreground">{t('exams.noQuestionsInBank')}</div>
                      ) : (
                        <div className="max-h-56 overflow-y-auto custom-scrollbar space-y-1.5">
                          {bankQuestions.filter(q => !bankDifficultyFilter || q.difficulty === bankDifficultyFilter).map((q) => {
                            const isSelected = selectedBankQuestionIds.has(q.id);
                            return (
                              <button
                                key={q.id}
                                onClick={() => toggleBankQuestion(q.id)}
                                disabled={importingFromBank}
                                className={`w-full flex items-start gap-2.5 rounded-lg border p-2.5 text-end transition-all ${
                                  isSelected
                                    ? 'border-violet-400 bg-violet-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm'
                                    : 'border-border hover:bg-muted/50'
                                }`}
                              >
                                <div className={`flex h-5 w-5 shrink-0 items-center justify-center rounded border-2 transition-colors mt-0.5 ${
                                  isSelected
                                    ? 'border-violet-600 bg-violet-600 text-white dark:bg-white/10 dark:border dark:border-border dark:text-foreground'
                                    : 'border-muted-foreground/30'
                                }`}>
                                  {isSelected && <Check className="h-3 w-3" />}
                                </div>
                                <div className="min-w-0 flex-1">
                                  <p className="text-xs font-medium text-foreground line-clamp-2">{q.question}</p>
                                  <div className="flex items-center gap-1.5 mt-1">
                                    <span className="text-[10px] text-muted-foreground bg-muted/50 px-1.5 py-0.5 rounded">
                                      {q.type === 'mcq' ? t('exams.mcqLabel') : q.type === 'boolean' ? t('exams.booleanLabel') : q.type === 'completion' ? t('exams.completionLabel') : t('exams.matchingLabel')}
                                    </span>
                                    {q.difficulty && (
                                      <span className={`text-[10px] px-1.5 py-0.5 rounded ${
                                        q.difficulty === 'easy'
                                          ? 'bg-emerald-100 text-emerald-700 dark:bg-white/10 dark:text-foreground'
                                          : q.difficulty === 'medium'
                                            ? 'bg-sky-100 text-sky-700 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm dark:text-foreground'
                                            : q.difficulty === 'hard'
                                              ? 'bg-amber-100 text-amber-700 dark:bg-white/10 dark:text-foreground'
                                              : 'bg-rose-100 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300'
                                      }`}>
                                        {q.difficulty === 'easy' ? t('quiz.difficultyEasy') : q.difficulty === 'medium' ? t('quiz.difficultyMedium') : q.difficulty === 'hard' ? t('quiz.difficultyHard') : t('quiz.difficultyVeryHard')}
                                      </span>
                                    )}
                                  </div>
                                </div>
                              </button>
                            );
                          })}
                        </div>
                      )}

                      {/* Import button */}
                      <button
                        onClick={handleImportFromBank}
                        disabled={importingFromBank || selectedBankQuestionIds.size === 0}
                        className="flex items-center gap-2 rounded-lg bg-violet-600 hover:bg-violet-700 px-4 py-2.5 text-sm font-medium text-white shadow-sm transition-colors disabled:opacity-60 disabled:cursor-not-allowed w-full justify-center dark:bg-white/10 dark:border dark:border-border dark:text-foreground"
                      >
                        {importingFromBank ? (
                          <>
                            <Loader2 className="h-4 w-4 animate-spin" />
                            {t('exams.importing')}
                          </>
                        ) : (
                          <>
                            <Database className="h-4 w-4" />
                            {t('exams.importCount', { count: selectedBankQuestionIds.size })}
                          </>
                        )}
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* ─── Manual Question Builder (always show when editing, or in manual mode, or after AI generation to add more) ─── */}
              {(quizInputMode === 'manual' || editingQuiz || quizQuestions.length > 0) && renderQuestionBuilder()}
              {renderQuestionsList()}
            </div>

            {/* Footer */}
            <div className="flex flex-wrap items-center gap-3 border-t p-4 sm:p-5 sticky bottom-0 bg-background">
              <button
                onClick={handleSaveQuiz}
                disabled={savingQuiz || generatingFromAi || !quizTitle.trim() || quizQuestions.length === 0}
                className="flex items-center gap-2 rounded-lg bg-sky-700 px-5 py-2.5 text-sm font-medium text-white shadow-sm transition-colors hover:bg-sky-800 disabled:opacity-60 disabled:cursor-not-allowed dark:bg-sky-700 dark:text-white"
              >
                {savingQuiz ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    {t('exams.savingQuiz')}
                  </>
                ) : generatingFromAi ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    {t('exams.generatingQuestions')}
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="h-4 w-4" />
                    {editingQuiz ? t('exams.saveChanges') : t('exams.createQuiz')}
                  </>
                )}
              </button>
              <button
                onClick={() => { if (!savingQuiz && !generatingFromAi) { setQuizModalOpen(false); resetQuizForm(); } }}
                disabled={savingQuiz || generatingFromAi}
                className="rounded-lg border px-4 py-2.5 text-sm font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground dark:hover:text-foreground disabled:opacity-60"
              >
                {t('common.cancel')}
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );



  // -------------------------------------------------------
  // Render: Teacher quiz card
  // -------------------------------------------------------
  const renderTeacherQuizCard = (quiz: Quiz, isFinishedTab: boolean) => {
    const qScores = scores.filter((s) => s.quiz_id === quiz.id);
    const avgScore = qScores.length > 0
      ? Math.round(qScores.reduce((sum, s) => sum + scorePercentage(s.score, s.total), 0) / qScores.length)
      : 0;

    return (
      <motion.div key={quiz.id} variants={itemVariants} exit={{ opacity: 0, scale: 0.95, y: 10 }} layout>
        <div className="group relative rounded-xl border bg-card p-4 sm:p-5 shadow-sm hover:shadow-md transition-all">
          {/* Teacher action buttons — prominent on mobile, hover-reveal on desktop */}
          <div className="flex items-center gap-2 mb-3 md:absolute md:top-3 md:end-3 md:mb-0 md:gap-1 md:opacity-0 md:group-hover:opacity-100 transition-opacity">
            {/* Release results (only while hidden) */}
            {(quiz.show_results === false || quiz.show_review === false) && (
              <button
                onClick={() => handleReleaseResults(quiz)}
                disabled={releasingId === quiz.id}
                className="flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50 dark:bg-white/10 px-3 py-1.5 text-xs font-medium text-emerald-700 dark:text-foreground hover:bg-emerald-100 dark:hover:bg-emerald-900/30 transition-colors disabled:opacity-50 dark:border-border"
              >
                {releasingId === quiz.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Eye className="h-4 w-4" />}
                <span>{t('exams.releaseResults')}</span>
              </button>
            )}
            {/* Edit */}
            <button
              onClick={() => handleEditQuiz(quiz)}
              className="flex items-center gap-1.5 rounded-lg border border-sky-200 dark:border-border bg-sky-50 dark:bg-white/15 dark:border dark:border-border px-3 py-1.5 text-xs font-medium text-sky-700 dark:text-foreground hover:bg-sky-100 dark:hover:bg-sky-900/25 transition-colors md:border-0 md:bg-transparent md:dark:bg-transparent md:px-0 md:py-0 md:h-7 md:w-7 md:justify-center md:rounded-md md:text-muted-foreground md:hover:bg-sky-50 md:dark:hover:bg-sky-50 md:hover:text-sky-700 md:text-sm md:font-normal md:dark:hover:bg-sky-500/15 md:dark:hover:text-foreground dark:bg-white/15 dark:border dark:border-border dark:border dark:border-border"
              title={t('exams.edit')}
            >
              <Pencil className="h-4 w-4 md:h-3.5 md:w-3.5" />
              <span className="md:hidden">{t('exams.edit')}</span>
            </button>
            {/* Duplicate */}
            <button
              onClick={() => handleDuplicateQuiz(quiz)}
              disabled={duplicatingId === quiz.id}
              className="flex items-center gap-1.5 rounded-lg border border-violet-200 dark:border-border bg-violet-50 dark:bg-white/15 dark:border dark:border-border px-3 py-1.5 text-xs font-medium text-violet-700 dark:text-foreground hover:bg-violet-100 dark:hover:bg-violet-900/25 transition-colors disabled:opacity-50 md:border-0 md:bg-transparent md:dark:bg-transparent md:px-0 md:py-0 md:h-7 md:w-7 md:justify-center md:rounded-md md:text-muted-foreground md:hover:bg-violet-50 md:dark:hover:bg-violet-50 md:hover:text-violet-700 md:text-sm md:font-normal md:dark:hover:bg-violet-500/15 md:dark:hover:text-foreground dark:bg-white/15 dark:border dark:border-border dark:border dark:border-border"
              title={t('exams.duplicate')}
            >
              {duplicatingId === quiz.id ? (
                <Loader2 className="h-4 w-4 animate-spin md:h-3.5 md:w-3.5" />
              ) : (
                <Copy className="h-4 w-4 md:h-3.5 md:w-3.5" />
              )}
              <span className="md:hidden">{t('exams.duplicate')}</span>
            </button>
            {/* Delete */}
            <button
              onClick={() => setDeleteQuizConfirmId(quiz.id)}
              disabled={deletingId === quiz.id}
              className="flex items-center gap-1.5 rounded-lg border border-rose-200 dark:border-rose-500/30 bg-rose-50 dark:bg-white/15 dark:border dark:border-border px-3 py-1.5 text-xs font-medium text-rose-700 dark:text-foreground hover:bg-rose-100 dark:hover:bg-rose-900/25 transition-colors disabled:opacity-50 md:border-0 md:bg-transparent md:dark:bg-transparent md:px-0 md:py-0 md:h-7 md:w-7 md:justify-center md:rounded-md md:text-muted-foreground md:hover:bg-rose-50 md:dark:hover:bg-rose-50 md:hover:text-rose-600 md:text-sm md:font-normal md:dark:hover:bg-rose-500/15 md:dark:hover:text-rose-300"
              title={t('exams.delete')}
            >
              {deletingId === quiz.id ? (
                <Loader2 className="h-4 w-4 animate-spin md:h-3.5 md:w-3.5" />
              ) : (
                <Trash2 className="h-4 w-4 md:h-3.5 md:w-3.5" />
              )}
              <span className="md:hidden">{t('exams.delete')}</span>
            </button>
          </div>

          <div className="flex items-center gap-3 mb-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-sky-100 dark:bg-white/15 dark:border dark:border-border">
              <ClipboardList className="h-5 w-5 text-sky-700 dark:text-foreground" />
            </div>
            <div className="min-w-0 flex-1">
              <h4 className="font-semibold text-foreground truncate">{quiz.title}</h4>
              <div className="flex items-center gap-2 mt-0.5">
                {getStatusBadge(getQuizStatus(quiz))}
                {quiz.questions && (
                  <span className="text-xs text-muted-foreground">{quiz.questions.length} {t('common.question')}</span>
                )}
              </div>
            </div>
          </div>

          {quiz.require_bio && (
            <div className="mb-2 text-xs text-muted-foreground">
              🔐 بصمة عند البدء والتسليم: {qScores.filter((s) => s.bio_start_verified && s.bio_submit_verified).length} من {qScores.length} مؤكدين
            </div>
          )}

          {/* Quiz info */}
          <div className="flex items-center gap-3 text-xs text-muted-foreground mb-3">
            {quiz.duration && (
              <span className="flex items-center gap-1">
                <Clock className="h-3 w-3" />
                {quiz.duration} {t('common.minutes')}
              </span>
            )}
            {quiz.scheduled_date && (
              <span className="flex items-center gap-1">
                <Calendar className="h-3 w-3" />
                {formatDate(quiz.scheduled_date, locale)}
                {quiz.scheduled_time && <span> {quiz.scheduled_time}</span>}
              </span>
            )}
          </div>

          {/* Finished tab: show results summary */}
          {isFinishedTab && qScores.length > 0 && (
            <div className="flex items-center gap-3 mb-3 p-2.5 rounded-lg bg-muted/50">
              <div className="flex items-center gap-1.5">
                <Users className="h-3.5 w-3.5 text-muted-foreground" />
                <span className="text-xs text-muted-foreground">{qScores.length} {t('exams.participants')}</span>
              </div>
              <div className="flex items-center gap-1.5">
                <Trophy className="h-3.5 w-3.5 text-amber-600 dark:text-foreground" />
                <span className="text-xs font-medium text-foreground">{t('exams.average')}: {avgScore}%</span>
              </div>
            </div>
          )}

          {/* Action buttons */}
          <div className="flex items-center gap-2 pt-3 border-t">
            {/* Toggle finished */}
            <button
              onClick={() => { if (isFinishedTab) { setReactivateQuiz(quiz); setReactivateDate(''); setReactivateTime(''); setReactivateReset(false); setReactivateOnlyNew(true); } else { handleToggleFinished(quiz); } }}
              disabled={togglingQuizId === quiz.id}
              className={`flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                isFinishedTab
                  ? 'text-sky-800 dark:text-foreground border-sky-200 dark:border-border bg-sky-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm hover:bg-sky-100'
                  : 'text-amber-700 dark:text-foreground border-amber-200 dark:border-border bg-amber-50 dark:bg-white/10 hover:bg-amber-100'
              }`}
            >
              {isFinishedTab ? t('exams.reactivate') : t('exams.finishQuiz')}
            </button>

            {/* Export results (finished tab only) */}
            {isFinishedTab && qScores.length > 0 && (
              <button
                onClick={() => handleExportQuizResults(quiz)}
                className="flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium text-teal-700 dark:text-foreground border-teal-200 dark:border-border bg-teal-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm hover:bg-teal-100 transition-colors dark:hover:bg-teal-500/15 dark:bg-white/10 dark:border dark:border-border"
              >
                <Download className="h-3.5 w-3.5" />
                {t('exams.exportResults')}
              </button>
            )}
          </div>
        </div>
      </motion.div>
    );
  };

  // -------------------------------------------------------
  // Render: Student quiz card
  // -------------------------------------------------------
  const renderStudentQuizCard = (quiz: Quiz, isFinishedTab: boolean) => {
    const myScore = scores.find((s) => s.quiz_id === quiz.id);
    const scorePct = myScore ? scorePercentage(myScore.score, myScore.total) : null;

    return (
      <motion.div key={quiz.id} variants={itemVariants} exit={{ opacity: 0, scale: 0.95, y: 10 }} layout>
        <div className="group relative rounded-xl border bg-card p-5 shadow-sm hover:shadow-md transition-all">
          <div className="flex items-center gap-3 mb-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-sky-100 dark:bg-white/15 dark:border dark:border-border">
              <ClipboardList className="h-5 w-5 text-sky-700 dark:text-foreground" />
            </div>
            <div className="min-w-0 flex-1">
              <h4 className="font-semibold text-foreground truncate">{quiz.title}</h4>
              <div className="flex items-center gap-2 mt-0.5">
                {getStatusBadge(getQuizStatus(quiz))}
                {quiz.questions && (
                  <span className="text-xs text-muted-foreground">{quiz.questions.length} {t('common.question')}</span>
                )}
              </div>
            </div>
          </div>

          {/* Score */}
          {myScore && (
            <div className="flex items-center gap-2 mt-2 p-2.5 rounded-lg bg-muted/50">
              <Trophy className={`h-4 w-4 ${
                scorePct !== null && scorePct >= 80 ? 'text-sky-700 dark:text-foreground' :
                scorePct !== null && scorePct >= 60 ? 'text-amber-600 dark:text-foreground' : 'text-rose-600 dark:text-rose-300'
              }`} />
              <span className="text-sm font-medium text-foreground">
                {myScore.score} / {myScore.total}
              </span>
              {scorePct !== null && (
                <span className={`text-xs font-bold ${
                  scorePct >= 80 ? 'text-sky-800 dark:text-foreground' :
                  scorePct >= 60 ? 'text-amber-700 dark:text-foreground' : 'text-rose-700 dark:text-rose-300'
                }`}>
                  {scorePct}%
                </span>
              )}
            </div>
          )}

          {/* Date & Time */}
          {quiz.scheduled_date && (
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground mt-2">
              <Calendar className="h-3 w-3" />
              <span>{formatDate(quiz.scheduled_date, locale)}</span>
              {quiz.scheduled_time && <span className="font-medium">- {quiz.scheduled_time}</span>}
            </div>
          )}

          {/* Duration */}
          {quiz.duration && (
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground mt-1">
              <Clock className="h-3 w-3" />
              {quiz.duration} {t('common.minutes')}
            </div>
          )}

          {/* Countdown timer for scheduled quizzes */}
          {quiz.scheduled_date && getQuizStatus(quiz) === 'scheduled' && (
            <QuizCountdown scheduledDate={quiz.scheduled_date} scheduledTime={quiz.scheduled_time} />
          )}

          {/* Active: Take quiz button (student) */}
          {!isFinishedTab && !myScore && !justCompletedQuizIds.has(quiz.id) && getQuizStatus(quiz) !== 'scheduled' && (
            <button
              onClick={() => { addJustCompletedQuiz(quiz.id); setViewingQuizId(quiz.id); }}
              className="flex items-center gap-1.5 rounded-lg bg-sky-700 px-4 py-2 text-xs font-medium text-white shadow-sm transition-colors hover:bg-sky-800 mt-3 w-full justify-center dark:bg-sky-700 dark:text-white"
            >
              <Play className="h-3.5 w-3.5" />
              {t('exams.startQuiz')}
            </button>
          )}

          {/* View quiz (student completed / finished) — only when teacher enabled results */}
          {myScore && quiz.show_results !== false && (
            <button
              onClick={() => setViewingQuizId(quiz.id, true)}
              className="flex items-center gap-1.5 rounded-lg border px-4 py-2 text-xs font-medium text-muted-foreground hover:bg-muted transition-colors mt-3 w-full justify-center"
            >
              <Eye className="h-3.5 w-3.5" />
              {t('exams.reviewQuiz')}
            </button>
          )}
        </div>
      </motion.div>
    );
  };

  // -------------------------------------------------------
  // Render
  // -------------------------------------------------------
  return (
    <motion.div variants={containerVariants} initial="hidden" animate="visible" className="space-y-6">
      {/* Header with sub-tab switcher */}
      <motion.div variants={itemVariants} className="flex flex-col gap-3">
        {/* Title row */}
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-xl font-bold text-foreground">{t('exams.title')}</h3>
            <p className="text-muted-foreground text-sm mt-1">{t('exams.quizCount', { count: quizzes.length })}</p>
          </div>

          {/* Create quiz button (teacher only) - icon only on mobile, full on desktop */}
          {role === 'teacher' && (
            <button
              onClick={handleOpenCreateModal}
              className="flex items-center gap-2 rounded-lg bg-sky-700 px-3 py-2 text-sm font-medium text-white shadow-sm transition-colors hover:bg-sky-800 shrink-0 dark:bg-sky-700 dark:text-white"
            >
              <Plus className="h-4 w-4" />
              <span className="hidden md:inline">{t('exams.createQuiz')}</span>
              <span className="md:hidden text-xs">{t('exams.createQuiz')}</span>
            </button>
          )}
        </div>

        {/* Sub-tab switcher - full width on mobile */}
        <div className="flex items-center rounded-lg border bg-muted/50 p-0.5 w-full sm:w-auto">
          <button
            onClick={() => setSubTab('active')}
            className={`flex flex-1 sm:flex-initial items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-all ${
              subTab === 'active'
                ? 'bg-sky-700 text-white shadow-sm dark:bg-sky-700 dark:text-white'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            <Play className="h-3 w-3" />
            {t('exams.active')}
          </button>
          <button
            onClick={() => setSubTab('scheduled')}
            className={`flex flex-1 sm:flex-initial items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-all ${
              subTab === 'scheduled'
                ? 'bg-amber-600 text-white shadow-sm dark:bg-white/10 dark:border dark:border-border dark:text-foreground'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            <Clock className="h-3 w-3" />
            {t('exams.scheduled')}
          </button>
          <button
            onClick={() => setSubTab('finished')}
            className={`flex flex-1 sm:flex-initial items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-all ${
              subTab === 'finished'
                  ? 'bg-sky-700 text-white shadow-sm dark:bg-sky-700 dark:text-white'
                  : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            <ClipboardList className="h-3 w-3" />
            {t('exams.finished')}
          </button>
        </div>
      </motion.div>

      {/* Quiz list */}
      {loading ? (
        <div className="flex items-center justify-center py-16">
          <MascotLoader kind="book" size={96} />
        </div>
      ) : subTab === 'active' ? (
        // ─── Active tab ───
        activeQuizzes.length === 0 ? (
          <motion.div
            variants={itemVariants}
            className="flex flex-col items-center justify-center rounded-xl border border-dashed border-sky-300 dark:border-border bg-sky-50/30 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm py-8"
          >
            <div className="flex h-11 w-11 items-center justify-center rounded-full bg-sky-100 dark:bg-white/15 dark:border dark:border-border mb-2">
              <ClipboardList className="h-5 w-5 text-sky-700 dark:text-foreground" />
            </div>
            <p className="text-base font-semibold text-foreground mb-1">{t('exams.noActiveQuizzes')}</p>
            <p className="text-sm text-muted-foreground">
              {role === 'teacher' ? t('exams.startQuizTeacher') : t('exams.noActiveQuizzesStudent')}
            </p>
          </motion.div>
        ) : (
          <AnimatePresence>
            <motion.div variants={containerVariants} initial="hidden" animate="visible" className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-4">
              {activeQuizzes.map((quiz) =>
                role === 'teacher'
                  ? renderTeacherQuizCard(quiz, false)
                  : renderStudentQuizCard(quiz, false)
              )}
            </motion.div>
          </AnimatePresence>
        )
      ) : subTab === 'scheduled' ? (
        // ─── Scheduled tab ───
        scheduledQuizzes.length === 0 ? (
          <motion.div
            variants={itemVariants}
            className="flex flex-col items-center justify-center rounded-xl border border-dashed border-amber-300 dark:border-border bg-amber-50/30 dark:bg-white/10 py-8"
          >
            <div className="flex h-11 w-11 items-center justify-center rounded-full bg-amber-100 dark:bg-white/15 dark:border dark:border-border mb-4">
              <Clock className="h-8 w-8 text-amber-600 dark:text-foreground" />
            </div>
            <p className="text-lg font-semibold text-foreground mb-1">{t('exams.noScheduledQuizzes')}</p>
            <p className="text-sm text-muted-foreground">
              {role === 'teacher' ? t('exams.noScheduledQuizzesHintTeacher') : t('exams.noScheduledQuizzesHintStudent')}
            </p>
          </motion.div>
        ) : (
          <AnimatePresence>
            <motion.div variants={containerVariants} initial="hidden" animate="visible" className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-4">
              {scheduledQuizzes.map((quiz) =>
                role === 'teacher'
                  ? renderTeacherQuizCard(quiz, false)
                  : renderStudentQuizCard(quiz, false)
              )}
            </motion.div>
          </AnimatePresence>
        )
      ) : (
        // ─── Finished tab ───
        finishedQuizzes.length === 0 ? (
          <motion.div
            variants={itemVariants}
            className="flex flex-col items-center justify-center rounded-xl border border-dashed border-sky-300 dark:border-border bg-sky-50/30 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm py-8"
          >
            <div className="flex h-11 w-11 items-center justify-center rounded-full bg-muted-100 mb-4">
              <ClipboardList className="h-8 w-8 text-muted-400" />
            </div>
            <p className="text-lg font-semibold text-foreground mb-1">{t('exams.noFinishedQuizzes')}</p>
            <p className="text-sm text-muted-foreground">
              {role === 'teacher' ? t('exams.finishedQuizzesHintTeacher') : t('exams.finishedQuizzesHintStudent')}
            </p>
          </motion.div>
        ) : (
          <AnimatePresence>
            <motion.div variants={containerVariants} initial="hidden" animate="visible" className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-4">
              {finishedQuizzes.map((quiz) =>
                role === 'teacher'
                  ? renderTeacherQuizCard(quiz, true)
                  : renderStudentQuizCard(quiz, true)
              )}
            </motion.div>
          </AnimatePresence>
        )
      )}

      {/* Create/Edit quiz modal */}
      {renderQuizModal()}

      {/* Reactivate with a new start time */}
      <AlertDialog open={!!reactivateQuiz} onOpenChange={(open) => { if (!open && !reactivating) setReactivateQuiz(null); }}>
        <AlertDialogContent dir={direction} className="max-h-[92vh] overflow-y-auto">
          <AlertDialogHeader>
            <AlertDialogTitle>{t('exams.reactivateTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{t('exams.reactivateDesc')}</AlertDialogDescription>
          </AlertDialogHeader>
          <div className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="text-xs font-medium text-foreground mb-1 block">{t('exams.startDate')}</label>
                <input type="date" value={reactivateDate} onChange={(e) => setReactivateDate(e.target.value)} disabled={reactivating} className="w-full rounded-lg border bg-background px-3 py-2 text-sm" />
              </div>
              <div>
                <label className="text-xs font-medium text-foreground mb-1 block">{t('exams.startTime')}</label>
                <input type="time" value={reactivateTime} onChange={(e) => setReactivateTime(e.target.value)} disabled={reactivating} className="w-full rounded-lg border bg-background px-3 py-2 text-sm" />
              </div>
            </div>
            <div className="flex items-start gap-3 rounded-lg border p-3">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-foreground leading-snug">{t('exams.reactivateReset')}</p>
                <p className="mt-0.5 text-xs text-muted-foreground leading-snug">{reactivateReset ? t('exams.reactivateResetOn') : t('exams.reactivateResetOff')}</p>
              </div>
              <Switch checked={reactivateReset} onCheckedChange={setReactivateReset} disabled={reactivating} className="mt-1 shrink-0" dir="ltr" />
            </div>
            {!reactivateReset && (
              <div className="flex items-start gap-3 rounded-lg border p-3">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-foreground leading-snug">{t('exams.reactivateOnlyNew')}</p>
                  <p className="mt-0.5 text-xs text-muted-foreground leading-snug">{reactivateOnlyNew ? t('exams.reactivateOnlyNewOn') : t('exams.reactivateOnlyNewOff')}</p>
                </div>
                <Switch checked={reactivateOnlyNew} onCheckedChange={setReactivateOnlyNew} disabled={reactivating} className="mt-1 shrink-0" dir="ltr" />
              </div>
            )}
          </div>
          <AlertDialogFooter className="gap-2 sm:gap-2">
            <AlertDialogCancel disabled={reactivating}>{t('common.cancel')}</AlertDialogCancel>
            <button
              type="button"
              onClick={() => { const q = reactivateQuiz; setReactivateQuiz(null); if (q) handleToggleFinished(q); }}
              disabled={reactivating}
              className="rounded-lg border px-4 py-2 text-sm font-medium text-muted-foreground hover:bg-muted disabled:opacity-60"
            >
              {t('exams.reactivateNow')}
            </button>
            <button
              type="button"
              onClick={handleReactivateWithTime}
              disabled={reactivating}
              className="flex items-center justify-center gap-2 rounded-lg bg-sky-700 px-4 py-2 text-sm font-medium text-white hover:bg-sky-800 disabled:opacity-60 dark:bg-sky-700 dark:text-white"
            >
              {reactivating && <Loader2 className="h-4 w-4 animate-spin" />}
              {t('exams.reactivateConfirm')}
            </button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Delete Quiz Confirmation Dialog */}
      <AlertDialog open={!!deleteQuizConfirmId} onOpenChange={(open) => { if (!open) setDeleteQuizConfirmId(null); else setDeleteResultsMode('keep'); }}>
        <AlertDialogContent dir={direction}>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('exams.deleteQuiz')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('exams.deleteQuizConfirm')}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {(() => {
            const attempts = deleteQuizConfirmId
              ? scores.filter(s => s.quiz_id === deleteQuizConfirmId).length
              : 0;
            if (!attempts) {
              return (
                <p className="text-xs text-muted-foreground">
                  {t('quizDeleteNoResults') || 'لا توجد نتائج محفوظة لهذا الاختبار.'}
                </p>
              );
            }
            return (
              <div className="space-y-2">
                <p className="text-xs font-medium text-foreground">
                  {t('quizDeleteResultsIntro', { count: attempts }) || `لهذا الاختبار ${attempts} نتيجة محفوظة. اختر ماذا يحدث لها:`}
                </p>
                {([
                  { mode: 'keep' as const, label: t('quizDeleteKeepResults'), hint: t('quizDeleteKeepResultsHint') },
                  { mode: 'erase' as const, label: t('quizDeleteEraseResults'), hint: t('quizDeleteEraseResultsHint') },
                ]).map(opt => (
                  <label
                    key={opt.mode}
                    className={`flex cursor-pointer items-start gap-2 rounded-lg border p-2.5 text-xs transition-colors ${
                      deleteResultsMode === opt.mode
                        ? 'border-sky-500 bg-sky-50/60 dark:bg-white/10'
                        : 'border-border hover:bg-muted/50'
                    }`}
                  >
                    <input
                      type="radio"
                      name="delete-results-mode"
                      className="mt-0.5 accent-sky-600"
                      checked={deleteResultsMode === opt.mode}
                      onChange={() => setDeleteResultsMode(opt.mode)}
                    />
                    <span className="min-w-0">
                      <span className="block font-medium text-foreground">{opt.label}</span>
                      <span className="block text-muted-foreground">{opt.hint}</span>
                    </span>
                  </label>
                ))}
              </div>
            );
          })()}
          <AlertDialogFooter className="flex-row gap-2 justify-end">
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                if (deleteQuizConfirmId) handleDelete(deleteQuizConfirmId);
                setDeleteQuizConfirmId(null);
              }}
              disabled={!!deletingId}
              className="bg-rose-600 hover:bg-rose-700 text-white dark:bg-rose-500/20 dark:backdrop-blur-md dark:border dark:border-rose-500/30 dark:text-rose-300"
            >
              {deletingId ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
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

    </motion.div>
  );
}

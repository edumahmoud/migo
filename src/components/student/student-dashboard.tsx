'use client';

import SectionSkeleton from '@/components/shared/section-skeleton';
import { dedupedGet } from '@/lib/dedupe-fetch';
import { courseBrowsingTeachers } from '@/lib/student/course-browsing';
import AnnouncementsBanner from '@/components/shared/announcements-banner';
import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  FileText,
  ClipboardList,
  Users,
  BookOpen,
  Award,
  Plus,
  Upload,
  X,
  Loader2,
  Search,
  Link2,
  ChevronLeft,
  ChevronRight,
  Calendar,
  Hash,
  CheckCircle2,
  Eye,
  Play,
  UserPlus,
  Trash2,
  FileUp,
  Type,
  BookMarked,
  Unlink,
  Folder,
  FolderOpen,
  TrendingUp,
  XCircle,
  AlertTriangle,
  ListChecks,
  File,
  MoreVertical,
  Pencil,
  Clock,
} from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { computeAllMetrics } from '@/lib/performance-calculator';
import { waitForSession as waitForSessionShared, getCachedAuthHeaders, initAuthCacheListener } from '@/lib/client-auth';
import AppSidebar from '@/components/shared/app-sidebar';
import AppHeader from '@/components/shared/app-header';
import MobileBottomNav from '@/components/shared/mobile-bottom-nav';
import StatCard from '@/components/shared/stat-card';
import Sparkline from '@/components/shared/sparkline';
import { cumulativeByMonth } from '@/lib/series';
import { DifficultySelector, DEFAULT_MIX_COUNTS, mixTotal, type DifficultyMode, type DifficultyMixCounts, type ContentScope } from '@/components/shared/difficulty-selector';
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
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import SubjectsSection from '@/components/shared/subjects-section';
import PersonalFilesSection from '@/components/shared/personal-files-section';
import { SectionErrorBoundary } from '@/components/shared/section-error-boundary';
import AssignmentsSection from '@/components/shared/assignments-section';
import SettingsSection from '@/components/shared/settings-section';
import ChatSection from '@/components/shared/chat-section';
import NotificationsSection from '@/components/shared/notifications-section';
import ReportsSection from '@/components/reports/reports-section';
import AllVideosSection from '@/components/shared/all-videos-section';
import TodoSection from '@/components/shared/todo-section';
import CalendarSection from '@/components/shared/calendar-section';
import CoursePage from '@/components/course/course-page';
import { useAppStore } from '@/stores/app-store';
import { readInsufficientCoins, InsufficientCoinsError, type InsufficientCoinsInfo } from '@/lib/coins/insufficient';
import InsufficientCoinsDialog from '@/components/shared/insufficient-coins-dialog';
import { useGoToCoins } from '@/hooks/use-go-to-coins';
import { useAnnouncementBannerStore } from '@/stores/announcement-banner-store';
import { useLockedSectionsStore } from '@/stores/locked-sections-store';
import { useTranslations } from '@/i18n/use-translations';
import { applyVocabulary, vocabularyForTitle } from '@/lib/vocabulary';
import { useAuthStore } from '@/stores/auth-store';
import { playNotificationFeedback, useNotificationStore } from '@/stores/notification-store';
import SectionLockedView from '@/components/shared/section-locked-view';
import UsageCounter from '@/components/shared/usage-counter';
import StoragePlansView from '@/components/shared/storage-plans-view';
import { checkSectionUsage } from '@/lib/section-usage-check';
import { toast } from 'sonner';
import { PaymentSummaryDialog, type PaymentSummaryOrder } from '@/components/student/payment-summary-dialog';
import { resolveCreatedOrder } from '@/lib/payment/created-order';
import type { UserProfile, Summary, Quiz, Score, StudentSection, Subject, UserFile, Submission, Assignment } from '@/lib/types';
import { fileServeUrl } from '@/lib/serve-url';
import { extractPdfTextClient, extractTextFromFile, looksGarbled, runOcrExtraction, createSummaryImageUploader } from '@/lib/pdf-client';
import { useIsMobile } from '@/hooks/use-mobile';
import UserAvatar from '@/components/shared/user-avatar';
import UserLink from '@/components/shared/user-link';
import SummaryView from '@/components/shared/summary-view';
import StudentGradesSection from '@/components/student/student-grades-section';
import StudentTrackingSection from '@/components/student/student-tracking-section';
import StudentSubscriptionHistorySection from '@/components/student/student-subscription-history-section';
import CoinsSection from '@/components/shared/coins-section';
import MascotLoader from '@/components/shared/mascot-loader';

// -------------------------------------------------------
// Summary background processing type
// -------------------------------------------------------
interface PendingSummary {
  id: string;
  title: string;
  mode: 'text' | 'file' | 'transcribe' | 'existing';
  status: 'extracting' | 'summarizing' | 'saving' | 'cancelled';
  startedAt: number;
  abortController: AbortController;
}

// -------------------------------------------------------
// A published course as the student browses it (teachers section, course search).
// Everything here comes from the course itself, never invented for the card.
// -------------------------------------------------------
// How many course cards a row shows. The student picks it and the choice
// sticks on the device; phones always keep one card per row.
const COURSE_GRID_CLASSES: Record<number, string> = {
  2: 'grid grid-cols-1 gap-3 sm:grid-cols-2',
  3: 'grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3',
  4: 'grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4',
};
const COURSE_GRID_STORAGE_KEY = 'migo.courseGridCols';

type CoursePlan = {
  id: string;
  label?: string | null;
  periodType?: string | null;
  durationDays?: number | null;
  /** Derived from durationDays (30 = month), so the sheet never guesses. */
  durationLabel?: string | null;
  months?: number | null;
  monthlyPrice?: number | null;
  price: number;
  currency: string;
};

type BrowseCourse = {
  id: string;
  name: string;
  price: number;
  currency: string;
  code?: string | null;
  owned?: boolean;
  expired?: boolean;
  /** An order for this course is waiting for payment. */
  pending?: boolean;
  description?: string | null;
  thumbnailUrl?: string | null;
  color?: string | null;
  termLabel?: string | null;
  categoryId?: string | null;
  categoryNameAr?: string | null;
  categoryNameEn?: string | null;
  categoryColor?: string | null;
  lessonsCount?: number;
  studentsCount?: number;
  plans?: CoursePlan[];
  teacherName: string;
  /** The owner's title (users.title_id) — it decides the words on this card. */
  teacherTitleId?: string | null;
  // Missing on «مشترك فيها فقط» rows, which never need a subscribe action.
  teacher?: UserProfile;
};

// -------------------------------------------------------
// Props
// -------------------------------------------------------
interface StudentDashboardProps {
  profile: UserProfile;
  onSignOut: () => void;
}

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

const cardHover = {
  whileHover: { scale: 1.02, y: -2 },
  whileTap: { scale: 0.98 },
  transition: { type: 'spring' as const, stiffness: 400, damping: 25 },
};

// -------------------------------------------------------
// Helper: format date to Arabic-friendly string
// -------------------------------------------------------
function formatDate(dateStr: string, locale: string): string {
  try {
    return new Date(dateStr).toLocaleDateString(locale === 'en' ? 'en-US' : 'ar-SA', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    });
  } catch {
    return dateStr;
  }
}

// -------------------------------------------------------
// Helper: calculate score percentage
// -------------------------------------------------------
function scorePercentage(score: number, total: number): number {
  if (total === 0) return 0;
  return Math.round((score / total) * 100);
}

// -------------------------------------------------------
// Safe local-time date parser
// Avoids timezone ambiguity when parsing "YYYY-MM-DDTHH:MM"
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
// Compute quiz end time: scheduled_time + duration
// -------------------------------------------------------
function getQuizEndTime(quiz: { scheduled_date?: string; scheduled_time?: string; duration?: number }): Date | null {
  const start = parseLocalDateTime(quiz.scheduled_date, quiz.scheduled_time ?? null);
  if (!start) return null;
  if (quiz.duration && quiz.duration > 0) {
    return new Date(start.getTime() + quiz.duration * 60_000);
  }
  return start;
}

// -------------------------------------------------------
// Check if quiz end time (start + duration) has passed
// -------------------------------------------------------
function isQuizTimeExpired(quiz: { scheduled_date?: string; scheduled_time?: string; duration?: number; is_finished?: boolean }): boolean {
  if (!quiz || !quiz.scheduled_date) return false;
  if (quiz.is_finished) return true;
  const endTime = getQuizEndTime(quiz);
  if (!endTime) return false;
  return endTime < new Date();
}

// -------------------------------------------------------
// Student quiz countdown timer (mini version for dashboard cards)
// Shows human-readable format: "يبدأ بعد ساعتين و 15 دقيقة"
// -------------------------------------------------------
function StudentQuizCountdown({ targetDate }: { targetDate: Date }) {
  const { t } = useTranslations();
  const [remaining, setRemaining] = useState<{ d: number; h: number; m: number; s: number } | null>(null);
  const [started, setStarted] = useState(false);

  useEffect(() => {
    const tick = () => {
      const diff = targetDate.getTime() - Date.now();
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
  }, [targetDate]);

  if (started) {
    return (
      <div className="flex items-center gap-1.5 mt-2 p-2 rounded-lg bg-teal-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm border border-teal-200 dark:border-border">
        <Play className="h-3.5 w-3.5 text-teal-600 dark:text-foreground" />
        <span className="text-xs font-bold text-teal-700 dark:text-foreground">{t('exams.availableNow')}</span>
      </div>
    );
  }

  if (!remaining) return null;

  // Build human-readable parts like: "يومان و 3 ساعات و 15 دقيقة"
  // ICU plural format includes the number, so we pass {n: value}
  const parts: string[] = [];
  if (remaining.d > 0) parts.push(t('exams.dayUnit', { n: remaining.d }));
  if (remaining.h > 0 || remaining.d > 0) parts.push(t('exams.hourUnit', { n: remaining.h }));
  if (remaining.m > 0 || remaining.h > 0 || remaining.d > 0) parts.push(t('exams.minuteUnit', { n: remaining.m }));
  // Only show seconds when countdown is short (less than 1 hour)
  if (remaining.d === 0 && remaining.h === 0) {
    parts.push(t('exams.secondUnit', { n: remaining.s }));
  }

  return (
    <div className="flex items-center gap-1.5 mt-2 p-2 rounded-lg bg-amber-50 dark:bg-white/10 border border-amber-200 dark:border-border">
      <Clock className="h-3.5 w-3.5 text-amber-600 dark:text-foreground animate-pulse" />
      <span className="text-xs font-semibold text-amber-700 dark:text-foreground">
        {t('exams.startsIn')} {parts.join(` ${t('exams.and')} `)}
      </span>
    </div>
  );
}

// -------------------------------------------------------
// Main Component
// -------------------------------------------------------
export default function StudentDashboard({ profile, onSignOut }: StudentDashboardProps) {
  // ─── i18n ───
  const { t, direction, locale } = useTranslations();

  // ─── App store ───
  const { studentSection: storedStudentSection, setStudentSection: storeSetStudentSection, setViewingQuizId, setViewingSummaryId, viewingSummaryId, selectedSubjectId, setSelectedSubjectId, sidebarOpen, setSidebarOpen, justCompletedQuizIds, addJustCompletedQuiz } = useAppStore();

  // ─── Announcement banner height (for dynamic margin below header) ───
  const bannerHeight = useAnnouncementBannerStore((s) => s.bannerHeight);

  // ─── Local active section synced with store ───
  const [activeSection, setActiveSection] = useState<StudentSection>(storedStudentSection || 'dashboard');

  // ─── Coins: the server's 402 refusal, shown as a dialog with the balance and a way to الكوينز ───
  const [insufficientCoins, setInsufficientCoins] = useState<InsufficientCoinsInfo | null>(null);
  const goToCoins = useGoToCoins();
  // v134: when the user clicks a locked section, we set this instead of
  // switching activeSection. renderSection() checks this and shows
  // SectionLockedView instead of the normal section content.
  const [lockedSectionView, setLockedSectionView] = useState<string | null>(null);

  // Keep local state in sync when store changes (e.g. notification navigation)
  useEffect(() => {
    if (storedStudentSection && storedStudentSection !== activeSection) {
      setActiveSection(storedStudentSection);
    }
  }, [storedStudentSection, activeSection]);

  // When navigating away from subjects, clear selectedSubjectId
  // IMPORTANT: Also check storedStudentSection to avoid a race condition.
  // When a notification click sets both selectedSubjectId AND studentSection='subjects'
  // in the same batch, the local activeSection hasn't updated yet (still old value),
  // so the cleanup effect would incorrectly clear selectedSubjectId before the
  // section switch completes. By also checking storedStudentSection (Zustand, sync),
  // we ensure we don't clear the ID when we're transitioning TO subjects.
  useEffect(() => {
    if (activeSection !== 'subjects' && storedStudentSection !== 'subjects' && selectedSubjectId) {
      setSelectedSubjectId(null);
    }
  }, [activeSection, storedStudentSection, selectedSubjectId, setSelectedSubjectId]);

  // ─── Auth store ───
  const { updateProfile: authUpdateProfile, signOut: authSignOut } = useAuthStore();

  // ─── Data state ───
  // RADICAL FIX: Initialize summaries from localStorage cache SYNCHRONOUSLY.
  // This eliminates the flash of empty content on page refresh.
  // Previously, useState([]) started empty and cache was loaded in useEffect (after render),
  // causing a visible flicker and a window where concurrent fetches could wipe data.
  const [summaries, setSummaries] = useState<Summary[]>(() => {
    try {
      const cached = localStorage.getItem(`summaries_${profile.id}`);
      if (cached) {
        const parsed = JSON.parse(cached);
        if (Array.isArray(parsed) && parsed.length > 0) {
          console.log('[Init] Loaded', parsed.length, 'summaries from localStorage cache (synchronous)');
          return parsed;
        }
      }
    } catch { /* ignore corrupted cache */ }
    return [];
  });
  // Ref to track current summaries for protection against wiping on refresh
  const summariesRef = useRef<Summary[]>(summaries); // Initialize with cached data

  // ─── FIX #1: Fetch queue (replaces simple mutex) ───
  // Instead of skipping duplicate fetch requests, we queue them.
  // When a fetch is already in progress, we record that a re-fetch is needed
  // and execute it after the current one finishes. This prevents data loss
  // from dropped fetches during race conditions (e.g., auth event + mount).
  const fetchInProgressRef = useRef(false);
  const fetchStartedAtRef = useRef(0);
  const fetchQueuedRef = useRef(false);

  // ─── FIX #2: Fetch generation counter ───
  // Each fetch gets a monotonically increasing generation number.
  // safeSetSummaries only accepts results from the LATEST generation,
  // so stale results from older fetches can't overwrite newer data.
  // This also allows newer empty lists to replace older non-empty data.
  const fetchGenerationRef = useRef(0);

  // Track recently deleted summary IDs to filter stale re-fetch results
  const recentlyDeletedSummaryIdsRef = useRef<Set<string>>(new Set());

  // Track recently added summary IDs to protect optimistic updates from being overwritten
  // by a stale fetchSummaries result that hasn't picked up the new summary yet.
  // Entries auto-expire after 15 seconds (enough for DB propagation + Realtime).
  const recentlyAddedSummaryIdsRef = useRef<Map<string, number>>(new Map());

  // ─── FIX #8: Fallback polling for auto-update ───
  // Poll every 60s as a fallback for Realtime disconnections
  const POLL_INTERVAL_MS = 60000;
  const [quizzes, setQuizzes] = useState<Quiz[]>([]);
  const [scores, setScores] = useState<Score[]>([]);
  const [submissions, setSubmissions] = useState<Submission[]>([]);

  // ─── Helper: Find quiz score for a summary ───
  // Chain: summary.id → quiz.summary_id → score.quiz_id
  // Returns the student's score for the quiz linked to this summary (if any)
  const getScoreForSummary = useCallback((summaryId: string): { score: number; total: number; percentage: number } | null => {
    // Find quizzes linked to this summary
    const linkedQuiz = quizzes.find(q => q.summary_id === summaryId);
    if (!linkedQuiz) return null;
    // Find the student's score for this quiz
    const quizScore = scores.find(s => s.quiz_id === linkedQuiz.id);
    if (!quizScore) return null;
    const percentage = quizScore.total > 0 ? Math.round((quizScore.score / quizScore.total) * 100) : 0;
    return { score: quizScore.score, total: quizScore.total, percentage };
  }, [quizzes, scores]);
  const [assignments, setAssignments] = useState<Assignment[]>([]);
  // Performance tracking inputs: every assignment of the student's courses (with due dates) and all of the student's submissions
  const [perfAssignments, setPerfAssignments] = useState<Assignment[]>([]);
  const [perfSubmissions, setPerfSubmissions] = useState<Submission[]>([]);
  const [attendanceRecords, setAttendanceRecords] = useState<{ id: string; session_id: string; student_id: string; checked_in_at: string; attendance_status?: 'present' | 'late' | 'partial' | 'absent' }[]>([]);
  const [attendanceSessions, setAttendanceSessions] = useState<{ id: string; subject_id: string; status: string }[]>([]);
  const [linkedTeachers, setLinkedTeachers] = useState<UserProfile[]>([]);
  // The platform switch decides whether the teachers page offers a second tab
  // with every published teacher. Off by default: linked teachers only.
  const [showAllTeachers, setShowAllTeachers] = useState(false);
  const [allTeachers, setAllTeachers] = useState<UserProfile[]>([]);
  const [teacherTab, setTeacherTab] = useState<'linked' | 'all'>('linked');
  // The course whose details dialog is open (teachers section, course search).
  const [selectedBrowseCourse, setSelectedBrowseCourse] = useState<BrowseCourse | null>(null);
  // Which plan the student picked in the course sheet; null = the first plan.
  const [browsePlanId, setBrowsePlanId] = useState<string | null>(null);
  const [courseGridCols, setCourseGridCols] = useState<number>(4);
  useEffect(() => {
    const stored = Number(localStorage.getItem(COURSE_GRID_STORAGE_KEY));
    if (stored === 2 || stored === 3 || stored === 4) setCourseGridCols(stored);
  }, []);
  // Course tab: every published course, or only the seats the student holds.
  // Category filter, built from the categories the teachers actually used.
  const [courseCategoryId, setCourseCategoryId] = useState<string | null>(null);
  const [myCourses, setMyCourses] = useState<BrowseCourse[]>([]);
  const [teacherQuery, setTeacherQuery] = useState('');
  // «المعلمون والمقررات» searches two ways: by teacher, or by course.
  const [teacherSearchMode, setTeacherSearchMode] = useState<'teacher' | 'course'>('teacher');
  const [fileCount, setFileCount] = useState(0);
  const [fileDates, setFileDates] = useState<string[]>([]);
  const [loadingData, setLoadingData] = useState(true);

  // ─── New summary modal ───
  const [newSummaryOpen, setNewSummaryOpen] = useState(false);
  const [summaryTitle, setSummaryTitle] = useState('');
  const [summaryInputMode, setSummaryInputMode] = useState<'text' | 'file' | 'transcribe' | 'existing'>('text');
  const [summaryText, setSummaryText] = useState('');
  const [summaryFile, setSummaryFile] = useState<File | null>(null);
  const [summaryFileBuffer, setSummaryFileBuffer] = useState<ArrayBuffer | null>(null);
  const [summaryFileName, setSummaryFileName] = useState<string>('');
  const [creatingSummary, setCreatingSummary] = useState(false);
  const [summaryStep, setSummaryStep] = useState<'input' | 'processing'>('input');
  // v134t: opt-in Arabic translation for summaries (default OFF — keep source language)
  const fileInputRef = useRef<HTMLInputElement>(null);

  // ─── Mobile detection ───
  const isMobile = useIsMobile();

  // ─── File input handler: pre-read file into ArrayBuffer immediately ───
  // On mobile browsers, File objects can become invalid when the <input>
  // element is unmounted (e.g. modal closes) or when the user switches tabs.
  // By reading the ArrayBuffer immediately in the onChange handler, we
  // ensure the file data is captured in memory regardless of what happens
  // to the File reference later.
  const handleSummaryFileChange = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) {
      setSummaryFile(null);
      setSummaryFileBuffer(null);
      setSummaryFileName('');
      return;
    }
    setSummaryFile(file);
    setSummaryFileName(file.name);
    // Enforce file size limit (10MB) immediately
    const MAX_FILE_SIZE = 10 * 1024 * 1024;
    if (file.size > MAX_FILE_SIZE) {
      toast.error(t('common.unexpectedError'));
      setSummaryFile(null);
      setSummaryFileBuffer(null);
      setSummaryFileName('');
      return;
    }
    try {
      const buffer = await file.arrayBuffer();
      setSummaryFileBuffer(buffer);
      console.log('[Summary] Pre-read file data in onChange, size:', buffer.byteLength, 'bytes');
    } catch (err) {
      console.error('[Summary] Failed to pre-read file in onChange:', err);
      // Don't block — the file object is still available as fallback
      setSummaryFileBuffer(null);
    }
  }, []);

  // ─── Existing files state (for 'existing' mode) ───
  const [existingFiles, setExistingFiles] = useState<UserFile[]>([]);
  const [selectedExistingFile, setSelectedExistingFile] = useState<UserFile | null>(null);
  const [loadingExistingFiles, setLoadingExistingFiles] = useState(false);
  const [existingFileTranscribe, setExistingFileTranscribe] = useState(false); // true = transcribe only, false = summarize

  // ─── Link teacher modal ───
  const [linkTeacherOpen, setLinkTeacherOpen] = useState(false);
  const [teacherCode, setTeacherCode] = useState('');
  const [linkingTeacher, setLinkingTeacher] = useState(false);
  const [teacherPreview, setTeacherPreview] = useState<UserProfile | null>(null);
  // v257: a teacher search returns the teacher AND their published courses,
  // read-only. Nothing is linked until the student subscribes to a course.
  const [teacherCourses, setTeacherCourses] = useState<Array<{ id: string; name: string; price: number; currency: string }>>([]);
  const [subscribingCourseId, setSubscribingCourseId] = useState<string | null>(null);
  const [resumingPaymentId, setResumingPaymentId] = useState<string | null>(null);
  const [paymentSummaryOpen, setPaymentSummaryOpen] = useState(false);
  const [paymentSummaryOrder, setPaymentSummaryOrder] = useState<PaymentSummaryOrder | null>(null);
  // The tap that closes the payment sheet also lands on whatever sits under it
  // (the course chips in the teacher dialog). Without a short lock that tap
  // re-runs the subscribe handler, which re-opens the summary and fires another
  // /pay for the same order — the flow that looped on 11 Dec.
  const lastPaymentCloseRef = useRef<number>(0);
  const [searchingTeacher, setSearchingTeacher] = useState(false);

  // ─── Deleting summary state ───
  const [deletingSummaryId, setDeletingSummaryId] = useState<string | null>(null);
  const [confirmDeleteSummaryId, setConfirmDeleteSummaryId] = useState<string | null>(null);

  // ─── Renaming summary state ───
  const [renameSummaryId, setRenameSummaryId] = useState<string | null>(null);
  const [renameTitleValue, setRenameTitleValue] = useState('');
  const [renaming, setRenaming] = useState(false);

  // ─── Background summary processing state ───
  const [pendingSummaries, setPendingSummaries] = useState<PendingSummary[]>([]);

  // ─── Auto-cleanup for stale pending summaries (Bug Fix #3) ───
  // If a pending summary has been in progress for more than 10 minutes,
  // something went wrong — abort it and show an error.
  useEffect(() => {
    if (pendingSummaries.length === 0) return;
    const staleThreshold = 10 * 60 * 1000; // 10 minutes (generous for slow mobile + AI)
    const interval = setInterval(() => {
      setPendingSummaries(prev => {
        const now = Date.now();
        const stillValid = prev.filter(ps => {
          const isStale = now - ps.startedAt > staleThreshold;
          if (isStale && ps.status !== 'cancelled') {
            console.warn('[Summary] Auto-cleanup: removing stale pending summary:', ps.title);
            // Abort the fetch if still in progress
            try { ps.abortController.abort(); } catch { /* ignore */ }
            toast.error(t('student.staleSummaryTimeout', { title: ps.title }), { duration: 8000, id: `stale-${ps.id}` });
            return false;
          }
          return ps.status !== 'cancelled';
        });
        return stillValid;
      });
    }, 15000); // Check every 15 seconds
    return () => clearInterval(interval);
  }, [pendingSummaries.length]);

  // ─── Deleting teacher link ───
  const [deletingLinkId, setDeletingLinkId] = useState<string | null>(null);

  // ─── Pending/rejected teacher link requests ───
  const [pendingLinkTeachers, setPendingLinkTeachers] = useState<UserProfile[]>([]);
  const [rejectedLinkTeachers, setRejectedLinkTeachers] = useState<UserProfile[]>([]);

  // ─── Cancel pending link request ───
  const [cancelingRequestId, setCancelingRequestId] = useState<string | null>(null);

  // ─── Incoming teacher link requests (from notifications) ───
  const [incomingLinkRequests, setIncomingLinkRequests] = useState<{ teacher: UserProfile; notificationId: string }[]>([]);
  const [processingIncomingId, setProcessingIncomingId] = useState<string | null>(null);
  const [processingIncomingBulk, setProcessingIncomingBulk] = useState(false);
  const [confirmIncomingAcceptAllOpen, setConfirmIncomingAcceptAllOpen] = useState(false);
  const [confirmIncomingRejectAllOpen, setConfirmIncomingRejectAllOpen] = useState(false);
  const [incomingPanelOpen, setIncomingPanelOpen] = useState(false);

  // ─── Quiz config modal ───
  const [quizConfigOpen, setQuizConfigOpen] = useState(false);
  const [quizConfigSummaryId, setQuizConfigSummaryId] = useState<string | null>(null);
  const [quizConfigSummaryTitle, setQuizConfigSummaryTitle] = useState('');
  const [quizConfigTypes, setQuizConfigTypes] = useState({ mcq: 2, boolean: 2, completion: 2, matching: 2 });
  // v136: difficulty strategy (level / teacher-controlled mix / content scope)
  const [quizDifficulty, setQuizDifficulty] = useState<DifficultyMode>('mixed');
  const [quizMixCounts, setQuizMixCounts] = useState<DifficultyMixCounts>(DEFAULT_MIX_COUNTS);
  const [quizContentScope, setQuizContentScope] = useState<ContentScope>('file_only');
  // v135e: single toggle replaces the two-button 'after/during' selector
  const [quizShowResults, setQuizShowResults] = useState(true);
  const [quizAllowRetake, setQuizAllowRetake] = useState(true);
  const [quizShuffleQuestions, setQuizShuffleQuestions] = useState(true);
  const [creatingQuizFromSummary, setCreatingQuizFromSummary] = useState(false);

  // ─── Teacher detail modal ───
  const [selectedTeacher, setSelectedTeacher] = useState<UserProfile | null>(null);
  const [teacherSubjects, setTeacherSubjects] = useState<Subject[]>([]);
  const [teacherSubjectState, setTeacherSubjectState] = useState<Record<string, 'enrolled' | 'pending'>>({});
  // Seats whose period has run out: the dialog offers a renewal, like the card.
  const [teacherExpiredIds, setTeacherExpiredIds] = useState<Set<string>>(new Set());
  const [loadingTeacherSubjects, setLoadingTeacherSubjects] = useState(false);
  const [unlinkConfirmOpen, setUnlinkConfirmOpen] = useState(false);

  // Keep summariesRef in sync with summaries state
  useEffect(() => {
    summariesRef.current = summaries;
  }, [summaries]);

  /**
   * FIX #2: Safe setter with generation-aware empty list acceptance.
   *
   * Previous version NEVER allowed empty data to replace existing data.
   * This caused a bug: when a user legitimately deletes all their summaries,
   * a stale fetch result (non-empty, from before the delete) could arrive
   * AFTER the legitimate empty result, re-adding the deleted summaries.
   *
   * New approach: Use a fetch generation counter. Each fetch increments the
   * generation. safeSetSummaries only accepts results from the CURRENT
   * generation (or higher). This means:
   *   - Stale results from older fetches are always rejected
   *   - A newer empty list CAN replace older non-empty data (legitimate delete-all)
   *   - A stale non-empty list CANNOT replace a newer empty list
   *
   * The `force` parameter bypasses generation checks for user-initiated actions.
   */
  const safeSetSummaries = useCallback((newSummaries: Summary[], generation: number, force: boolean = false) => {
    if (!force) {
      // Reject stale results from older fetch generations
      if (generation < fetchGenerationRef.current) {
        console.warn('[safeSetSummaries] REJECTED stale result (gen', generation, '< current', fetchGenerationRef.current, ') — keeping existing data');
        return;
      }
      // Accept newer results (even empty) since they come from a more recent fetch
      // This fixes the case where a user deletes all summaries and the empty
      // result should be accepted, but also prevents old fetches from overwriting
      console.log('[safeSetSummaries] Accepting result from gen', generation, '(current:', fetchGenerationRef.current, '), count:', newSummaries.length);
    }
    // Update the generation ref to the latest accepted generation
    if (generation > fetchGenerationRef.current) {
      fetchGenerationRef.current = generation;
    }

    // Filter out recently deleted IDs before setting state
    let filtered = newSummaries.filter(s => !recentlyDeletedSummaryIdsRef.current.has(s.id));

    // ─── Protect recently added summaries from being overwritten by stale fetches ───
    // When we do an optimistic update after creating a summary, the next fetchSummaries()
    // may return data that doesn't include the new summary yet (DB propagation delay).
    // We preserve recently added summaries by merging them into the fetched result.
    //
    // FIX: Increased from 15s to 60s to cover the full poll interval and prevent
    // summaries from disappearing when a concurrent fetch returns stale data after
    // the Realtime INSERT clears the protection prematurely.
    const now = Date.now();
    const PROTECTION_DURATION_MS = 30000; // 30 seconds for real IDs
    const TEMP_ID_PROTECTION_MS = 86400000; // 24 hours for temp IDs (unsaved summaries)
    if (recentlyAddedSummaryIdsRef.current.size > 0) {
      const fetchedIds = new Set(filtered.map(s => s.id));
      const currentSummaries = summariesRef.current;
      for (const [id, addedAt] of recentlyAddedSummaryIdsRef.current) {
        const isTempId = id.startsWith('temp-');
        const protectionMs = isTempId ? TEMP_ID_PROTECTION_MS : PROTECTION_DURATION_MS;
        // For temp IDs, addedAt might be set to now + 86400000 as a marker
        // In that case, check if the marker timestamp hasn't passed
        const isProtected = isTempId ? (addedAt > now - TEMP_ID_PROTECTION_MS) : (now - addedAt < protectionMs);
        
        if (isProtected && !fetchedIds.has(id)) {
          const existingInLocal = currentSummaries.find(s => s.id === id);
          if (existingInLocal) {
            // For temp IDs, also check if a real version exists in fetched data
            const hasRealVersion = fetchedIds.has(id) || filtered.some(s => 
              s.title === existingInLocal.title && 
              s.summary_content === existingInLocal.summary_content &&
              !s.id.startsWith('temp-')
            );
            if (!hasRealVersion) {
              console.log('[safeSetSummaries] Preserving', isTempId ? 'temp' : 'recently added', 'summary:', id);
              filtered = [existingInLocal, ...filtered];
            }
          }
        } else if (!isProtected) {
          // Expired — clean up
          recentlyAddedSummaryIdsRef.current.delete(id);
        }
      }
    }

    // ─── FIX: Update cache AFTER filtering and protection, not before ───
    // Previously, the cache was updated with raw newSummaries BEFORE applying
    // recently-deleted filtering and recently-added protection. This caused
    // cache-state inconsistency: the cache could be cleared when newSummaries
    // was empty, even though the protection mechanism added summaries to filtered.
    if (filtered.length > 0) {
      try {
        localStorage.setItem(`summaries_${profile.id}`, JSON.stringify(filtered));
        localStorage.setItem(`summaries_${profile.id}_ts`, String(Date.now()));
      } catch { /* localStorage might be unavailable */ }
    } else {
      // Clear cache only when the FINAL filtered list is empty
      // (legitimate delete-all or confirmed empty result)
      try {
        localStorage.removeItem(`summaries_${profile.id}`);
        localStorage.removeItem(`summaries_${profile.id}_ts`);
      } catch { /* ignore */ }
    }

    setSummaries(filtered);
  }, [profile.id]);

  // -------------------------------------------------------
  // Data fetching
  // -------------------------------------------------------
  /**
   * Wait for a valid Supabase auth session with exponential backoff.
   * On mobile, session hydration from localStorage can be slow (1-5s),
   * so we need multiple retries before giving up.
   * Uses the shared utility from @/lib/client-auth for consistency across all components.
   */
  const waitForSession = useCallback(async (maxWaitMs = 8000): Promise<string> => {
    return waitForSessionShared(maxWaitMs);
  }, []);

  /**
   * Load summaries from localStorage cache as a fallback.
   * Cache is considered valid for up to 1 hour.
   * NOTE: Since we now use lazy initialization in useState, this is only
   * needed as a fallback for error paths, not for initial mount.
   */
  const loadSummariesFromCache = useCallback(() => {
    try {
      const cached = localStorage.getItem(`summaries_${profile.id}`);
      const cacheTs = localStorage.getItem(`summaries_${profile.id}_ts`);
      if (cached) {
        const age = cacheTs ? Date.now() - parseInt(cacheTs) : Infinity;
        if (age < 3600000) { // less than 1 hour old
          const parsed = JSON.parse(cached) as Summary[];
          if (parsed.length > 0) {
            console.log('[loadSummariesFromCache] Loaded', parsed.length, 'summaries from cache (age:', Math.round(age / 1000), 's)');
            safeSetSummaries(parsed, 0, true); // force=true for cache load (generation=0, bypasses stale check)
            return;
          }
        }
      }
      console.warn('[loadSummariesFromCache] No valid cache found');
    } catch {
      // localStorage unavailable or corrupted
    }
  }, [profile.id, safeSetSummaries]);

  const fetchSummaries = useCallback(async () => {
    // ─── FIX #1: Fetch queue instead of simple mutex ───
    // On page refresh, fetchSummaries can be called simultaneously from:
    //   1. fetchAllData() useEffect
    //   2. Auth INITIAL_SESSION event listener
    // With a simple mutex, the second call was just skipped (data lost).
    // Now we QUEUE it: after the current fetch finishes, if a re-fetch was
    // requested, we run it again to pick up the latest data.
    if (fetchInProgressRef.current) {
      // A fetch that started a moment ago already returns fresh data: no second request needed.
      if (Date.now() - fetchStartedAtRef.current < 2000) return;
      fetchQueuedRef.current = true;
      return;
    }
    fetchInProgressRef.current = true;
    fetchStartedAtRef.current = Date.now();

    // ─── FIX #2: Assign a generation to this fetch ───
    const thisGeneration = ++fetchGenerationRef.current;

    try {
      // Wait for auth session with progressive backoff (critical on mobile)
      const token = await waitForSession(8000);

      const res = await dedupedGet('/api/summaries', token ? { 'Authorization': `Bearer ${token}` } : {});

      if (res.ok) {
        const { data } = await res.json();
        const fetched = (data as Summary[]) || [];
        // safeSetSummaries checks generation before accepting
        safeSetSummaries(fetched, thisGeneration);
      } else {
        // API error (401, 500, etc.) — try direct Supabase query as fallback
        console.warn('[fetchSummaries] API returned', res.status, '— trying direct query...');
        try {
          const { data, error } = await supabase
            .from('summaries')
            .select('*')
            .eq('user_id', profile.id)
            .order('created_at', { ascending: false });
          if (!error && data) {
            const fetched = (data as Summary[]) || [];
            safeSetSummaries(fetched, thisGeneration);
          } else {
            loadSummariesFromCache();
          }
        } catch {
          loadSummariesFromCache();
        }
      }
    } catch (err) {
      console.error('[fetchSummaries] Error:', err);
      // Last resort: try direct Supabase query
      try {
        const { data, error } = await supabase
          .from('summaries')
          .select('*')
          .eq('user_id', profile.id)
          .order('created_at', { ascending: false });
        if (!error && data) {
          const fetched = (data as Summary[]) || [];
          safeSetSummaries(fetched, thisGeneration);
        } else {
          loadSummariesFromCache();
        }
      } catch {
        loadSummariesFromCache();
      }
    } finally {
      fetchInProgressRef.current = false;

      // ─── FIX #1: Process queued fetch ───
      // If another fetch was queued while we were running, execute it now.
      // Use setTimeout to avoid stack overflow and let the UI update first.
      if (fetchQueuedRef.current) {
        fetchQueuedRef.current = false;
        console.log('[fetchSummaries] Processing queued re-fetch');
        setTimeout(() => fetchSummaries(), 100);
      }
    }
  }, [profile.id, waitForSession, safeSetSummaries, loadSummariesFromCache]);

  // Quizzes and linked teachers both need the student's teacher links at the same moment:
  // share one in-flight request instead of sending the same query twice.
  const linksInFlightRef = useRef<Promise<{ data: { teacher_id: string; status: string }[] | null; error: unknown }> | null>(null);
  const fetchLinksShared = useCallback(() => {
    if (!linksInFlightRef.current) {
      const run = Promise.resolve(
        supabase.from('teacher_student_links').select('teacher_id, status').eq('student_id', profile.id)
      ).then((r) => r as { data: { teacher_id: string; status: string }[] | null; error: unknown });
      linksInFlightRef.current = run;
      const clear = () => { if (linksInFlightRef.current === run) linksInFlightRef.current = null; };
      run.then(clear, clear);
    }
    return linksInFlightRef.current;
  }, [profile.id]);

  const fetchQuizzes = useCallback(async () => {
    // Run own quizzes and teacher links queries in parallel
    const [ownResult, linksResult] = await Promise.all([
      supabase
        .from('quizzes')
        .select('*')
        .eq('user_id', profile.id)
        .order('created_at', { ascending: false }),
      fetchLinksShared(),
    ]);

    const ownQuizzes = ownResult.data as Quiz[] || [];
    if (ownResult.error) {
      console.error('Error fetching own quizzes:', ownResult.error);
    }

    let teacherIds: string[] = [];
    if (linksResult.data && linksResult.data.length > 0) {
      const hasStatus = 'status' in linksResult.data[0];
      if (hasStatus) {
        teacherIds = linksResult.data.filter((l) => l.status === 'approved').map((l) => l.teacher_id);
      } else {
        teacherIds = linksResult.data.map((l) => l.teacher_id);
      }
    }

    let teacherQuizzes: Quiz[] = [];
    if (teacherIds.length > 0) {
      const { data: tQuizzes, error: tError } = await supabase
        .from('quizzes_safe')
        .select('*')
        .in('user_id', teacherIds)
        .order('created_at', { ascending: false });

      if (tError) {
        console.error('Error fetching teacher quizzes:', tError);
      } else {
        teacherQuizzes = (tQuizzes as Quiz[]) || [];
      }
    }

    // Merge and deduplicate
    const allQuizzes = [...ownQuizzes, ...teacherQuizzes];
    const uniqueMap = new Map<string, Quiz>();
    allQuizzes.forEach((q) => uniqueMap.set(q.id, q));
    setQuizzes(Array.from(uniqueMap.values()));
  }, [profile.id, fetchLinksShared]);

  const fetchScores = useCallback(async () => {
    const { data, error } = await supabase
      .from('scores')
      .select('*')
      .eq('student_id', profile.id)
      .order('completed_at', { ascending: false });

    if (error) {
      console.error('Error fetching scores:', error);
    } else {
      setScores((data as Score[]) || []);
    }
  }, [profile.id]);

  const fetchLinkedTeachers = useCallback(async () => {
    // v258: with the platform switch ON a student browses every published
    // teacher. OFF keeps the linked-only list below. Neither path writes a link.
    // The switch only adds a list; it never replaces the student's own links.
    try {
      const visToken = await waitForSession(5000);
      const visRes = await fetch('/api/student/teachers/visible', {
        headers: visToken ? { Authorization: `Bearer ${visToken}` } : {},
      });
      if (visRes.ok) {
        const vis = await visRes.json();
        const on = Boolean(vis?.show_all_published_teachers);
        setShowAllTeachers(on);
        setAllTeachers(on ? ((vis.teachers ?? []) as UserProfile[]) : []);
        // «مشترك فيها فقط» does not depend on the platform's teacher switch:
        // a student's own seats are theirs either way.
        setMyCourses(((vis?.my_courses ?? []) as BrowseCourse[]));
        if (!on) setTeacherTab('linked');
      }
    } catch {
      setShowAllTeachers(false);
      setAllTeachers([]);
    }

    // Try fetching with status filter (new schema)
    const { data: approvedLinks, error: approvedError } = await fetchLinksShared();

    if (approvedError) {
      console.error('Error fetching teacher links:', approvedError);
      return;
    }

    // Check if status column exists in the results
    const hasStatusColumn = approvedLinks && approvedLinks.length > 0 && 'status' in approvedLinks[0];

    if (hasStatusColumn) {
      // New schema: filter by status
      const approvedIds = approvedLinks.filter((l) => l.status === 'approved').map((l) => l.teacher_id);
      const pendingIds = approvedLinks.filter((l) => l.status === 'pending').map((l) => l.teacher_id);
      const rejectedIds = approvedLinks.filter((l) => l.status === 'rejected').map((l) => l.teacher_id);

      // Fetch all teacher profiles through server-side API (bypasses RLS)
      const allIds = [...approvedIds, ...pendingIds, ...rejectedIds];
      if (allIds.length > 0) {
        try {
          const batchToken = await waitForSession(5000);
          const res = await fetch('/api/users/batch', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(batchToken ? { 'Authorization': `Bearer ${batchToken}` } : {}),
            },
            body: JSON.stringify({ userIds: allIds }),
          });
          if (res.ok) {
            const { users } = await res.json();
            const userMap = new Map((users as UserProfile[]).map(u => [u.id, u]));
            setLinkedTeachers(approvedIds.map(id => userMap.get(id)).filter(Boolean) as UserProfile[]);
            setPendingLinkTeachers(pendingIds.map(id => userMap.get(id)).filter(Boolean) as UserProfile[]);
            setRejectedLinkTeachers(rejectedIds.map(id => userMap.get(id)).filter(Boolean) as UserProfile[]);
          }
        } catch {
          // Fallback: empty results
          setLinkedTeachers([]);
          setPendingLinkTeachers([]);
          setRejectedLinkTeachers([]);
        }
      } else {
        setLinkedTeachers([]);
        setPendingLinkTeachers([]);
        setRejectedLinkTeachers([]);
      }
    } else {
      // Old schema: no status column, treat all as approved
      if (approvedLinks && approvedLinks.length > 0) {
        const teacherIds = approvedLinks.map((l) => l.teacher_id);
        try {
          const batchToken2 = await waitForSession(5000);
          const res = await fetch('/api/users/batch', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(batchToken2 ? { 'Authorization': `Bearer ${batchToken2}` } : {}),
            },
            body: JSON.stringify({ userIds: teacherIds }),
          });
          if (res.ok) {
            const { users } = await res.json();
            setLinkedTeachers((users as UserProfile[]) || []);
          }
        } catch {
          setLinkedTeachers([]);
        }
      } else {
        setLinkedTeachers([]);
      }
      setPendingLinkTeachers([]);
      setRejectedLinkTeachers([]);
    }
  }, [profile.id]);

  const fetchIncomingLinkRequests = useCallback(async () => {
    // Fetch unread link_request notifications
    const { data: notifs, error } = await supabase
      .from('notifications')
      .select('id, link, created_at')
      .eq('user_id', profile.id)
      .eq('type', 'link_request')
      .eq('read', false)
      .order('created_at', { ascending: false });

    if (error || !notifs || notifs.length === 0) {
      setIncomingLinkRequests([]);
      return;
    }

    // Extract teacher IDs from link field (format: "link_request:TEACHER_ID")
    const teacherEntries: { tid: string; nid: string }[] = [];
    for (const n of notifs) {
      const tid = n.link?.replace('link_request:', '');
      if (tid) teacherEntries.push({ tid, nid: n.id });
    }

    if (teacherEntries.length === 0) {
      setIncomingLinkRequests([]);
      return;
    }

    // Fetch teacher profiles
    const teacherIds = teacherEntries.map((e) => e.tid);
    const { data: teachers, error: teachersError } = await supabase
      .from('users_public')
      .select('*')
      .in('id', teacherIds);

    if (teachersError || !teachers) {
      setIncomingLinkRequests([]);
      return;
    }

    const requests = teacherEntries.map((entry) => ({
      teacher: (teachers as UserProfile[]).find((t) => t.id === entry.tid)!,
      notificationId: entry.nid,
    })).filter((r) => r.teacher);

    setIncomingLinkRequests(requests);
  }, [profile.id]);

  // Refresh teachers data when navigating to teachers section
  // This ensures pending/rejected link requests are always up-to-date
  useEffect(() => {
    if (activeSection === 'teachers') {
      fetchLinkedTeachers();
      fetchIncomingLinkRequests();
    }
  }, [activeSection, fetchLinkedTeachers, fetchIncomingLinkRequests]);

  const fetchFileCount = useCallback(async () => {
    // Count and creation dates in one pass: the card draws its line from the same rows it counts.
    const { data, error } = await supabase
      .from('user_files')
      .select('created_at')
      .eq('user_id', profile.id)
      .order('created_at', { ascending: false })
      .limit(20000);
    if (!error && data) {
      setFileCount(data.length);
      setFileDates(data.map((r: { created_at: string }) => r.created_at).filter(Boolean));
    }
  }, [profile.id]);

  // Fetch graded submissions and their assignments for performance calculation
  const fetchSubmissionsAndAssignments = useCallback(async () => {
    try {
      let gotFull = false;
      // One pass: the full lists (below) already contain the graded subset, so derive it
      // from them and only fall back to the graded-only queries when the full load fails.
      // Performance tracking needs every assignment of the student's courses (with due dates)
      // and all of the student's submissions, not only the graded ones.
      const { data: enr, error: enrError } = await supabase
        .from('subject_students')
        .select('subject_id')
        .eq('student_id', profile.id)
        .eq('status', 'approved');
      const subIds = (enr ?? []).map((e: { subject_id: string }) => e.subject_id);
      if (subIds.length > 0) {
        const loadPerf = () => Promise.all([
          supabase.from('assignments').select('id, subject_id, teacher_id, title, max_score, show_grade, due_date').in('subject_id', subIds),
          supabase.from('submissions').select('id, assignment_id, student_id, score, status, submitted_at, graded_at').eq('student_id', profile.id),
        ]);
        let [pa, ps] = await loadPerf();
        if (pa.error || ps.error) {
          // one retry after a short pause (flaky mobile network)
          await new Promise((r) => setTimeout(r, 1500));
          [pa, ps] = await loadPerf();
        }
        if (!pa.error && !ps.error && pa.data && ps.data) {
          const allAssignments = pa.data as Assignment[];
          const hidden = new Set(allAssignments.filter((a) => a.show_grade === false).map((a) => a.id));
          setPerfAssignments(allAssignments);
          const gradedSubs = (ps.data as Submission[]).filter((x) => x.status === 'graded');
          setSubmissions(gradedSubs);
          const needed = new Set(gradedSubs.map((x) => x.assignment_id));
          const have = allAssignments.filter((x) => needed.has(x.id));
          const missing = [...needed].filter((id) => !have.some((x) => x.id === id));
          if (missing.length > 0) {
            const { data: extra } = await supabase.from('assignments').select('id, subject_id, teacher_id, title, max_score, show_grade').in('id', missing);
            setAssignments([...have, ...((extra ?? []) as Assignment[])]);
          } else {
            setAssignments(have);
          }
          gotFull = true;
          // A grade the teacher keeps hidden must not leak into the performance numbers
          setPerfSubmissions((ps.data as Submission[]).map((s) => (hidden.has(s.assignment_id) ? { ...s, score: undefined, status: 'submitted' as const } : s)));
        }
      } else if (!enrError) {
        // No approved courses left: clear stale performance data
        setPerfAssignments([]);
        setPerfSubmissions([]);
      }
      if (!gotFull) {
      // Fallback: graded-only queries
      const { data: subData, error: subError } = await supabase
        .from('submissions')
        .select('id, assignment_id, student_id, score, status, submitted_at, graded_at')
        .eq('student_id', profile.id)
        .eq('status', 'graded');
      if (!subError && subData) {
        setSubmissions(subData as Submission[]);
        // Get unique assignment IDs
        const assignmentIds = [...new Set(subData.map((s: Submission) => s.assignment_id))];
        if (assignmentIds.length > 0) {
          const { data: assignData, error: assignError } = await supabase
            .from('assignments')
            .select('id, subject_id, teacher_id, title, max_score, show_grade')
            .in('id', assignmentIds);
          if (!assignError && assignData) {
            setAssignments(assignData as Assignment[]);
          }
        }
      }
      }
    } catch (err) {
      console.warn('[fetchSubmissionsAndAssignments] Error:', err);
    }
  }, [profile.id]);

  // Fetch attendance data for performance calculation
  const fetchAttendance = useCallback(async () => {
    try {
      // Get all attendance sessions for subjects the student is enrolled in
      const { data: enrollments } = await supabase
        .from('subject_students')
        .select('subject_id')
        .eq('student_id', profile.id);
      if (enrollments && enrollments.length > 0) {
        const subjectIds = enrollments.map(e => e.subject_id);
        const { data: sessions, error: sessError } = await supabase
          .from('attendance_sessions')
          .select('id, subject_id, status')
          .in('subject_id', subjectIds);
        if (!sessError && sessions) {
          setAttendanceSessions(sessions);
          // Get student's attendance records
          if (sessions.length > 0) {
            const sessionIds = sessions.map(s => s.id);
            const { data: records, error: recError } = await supabase
              .from('attendance_records')
              .select('id, session_id, student_id, checked_in_at, attendance_status')
              .eq('student_id', profile.id)
              .in('session_id', sessionIds);
            if (!recError && records) {
              setAttendanceRecords(records);
            }
          }
        }
      }
    } catch (err) {
      console.warn('[fetchAttendance] Error:', err);
    }
  }, [profile.id]);

  // Load all data — PROGRESSIVE: show content as each fetch completes
  // Instead of blocking the entire UI on all 8 parallel requests,
  // we set loading false after a short delay (3s) or when critical data is ready.
  const fetchAllData = useCallback(async (silent = false) => {
    if (!silent) setLoadingData(true);

    // v134: fetch locked sections status in parallel.
    useLockedSectionsStore.getState().fetchLockedSections();

    // Start all fetches in parallel but don't await them all before showing UI
    const fetchPromises = [
      fetchSummaries(),
      fetchQuizzes(),
      fetchScores(),
      fetchLinkedTeachers(),
      fetchIncomingLinkRequests(),
      fetchFileCount(),
      fetchSubmissionsAndAssignments(),
      fetchAttendance(),
    ];

    // Show the dashboard after 3 seconds max, even if some fetches are still running
    const loadingTimeout = new Promise<void>((resolve) =>
      setTimeout(() => {
        console.warn('[StudentDashboard] Progressive loading timeout (3s) — showing available data');
        resolve();
      }, 3000)
    );

    // Wait for either all fetches OR the 3-second timeout
    await Promise.race([
      Promise.allSettled(fetchPromises),
      loadingTimeout,
    ]);

    if (!silent) setLoadingData(false);

    // Continue any still-pending fetches in the background
    // (they will update state when they complete)
    Promise.allSettled(fetchPromises).catch(() => {});
  }, [fetchSummaries, fetchQuizzes, fetchScores, fetchLinkedTeachers, fetchIncomingLinkRequests, fetchFileCount, fetchSubmissionsAndAssignments, fetchAttendance]);

  // RADICAL FIX: Removed the separate loadSummariesFromCache useEffect.
  // Cache is now loaded SYNCHRONOUSLY in useState initializer — no more flicker.
  // The fetchAllData useEffect handles server-side validation.

  useEffect(() => {
    fetchAllData();
  }, [fetchAllData]);

  // ─── Refresh data when navigating back to the dashboard section ───
  // The initial fetchAllData only runs on mount. When the user navigates
  // away (e.g., to "Subjects") and comes back to "dashboard", the data
  // is stale. This effect triggers a lightweight refresh on section change.
  // The first load is already done by fetchAllData above, so this refresh only runs when the
  // section really changes (it used to run a second time on mount, doubling every request at login).
  const lastRefreshedSectionRef = useRef<string | null>(null);
  useEffect(() => {
    if (lastRefreshedSectionRef.current === null) {
      lastRefreshedSectionRef.current = activeSection;
      return;
    }
    if (lastRefreshedSectionRef.current === activeSection) return;
    lastRefreshedSectionRef.current = activeSection;
    if (activeSection === 'tracking') {
      // Tracking must not depend on the first load: refetch its inputs on entry
      fetchSubmissionsAndAssignments();
      fetchAttendance();
      fetchScores();
    }
    if (activeSection === 'dashboard') {
      fetchSummaries();
      fetchQuizzes();
      fetchScores();
      fetchSubmissionsAndAssignments();
      fetchAttendance();
      fetchFileCount();
    }
  }, [activeSection, fetchSummaries, fetchQuizzes, fetchScores, fetchSubmissionsAndAssignments, fetchAttendance, fetchFileCount]);

  // ─── Recover pending summaries from sessionStorage (mobile refresh recovery) ───
  // On mobile, when the user refreshes the page while a summary is being created,
  // the in-memory pending state is lost. This effect checks sessionStorage for
  // any pending summaries that were being processed and shows a notification.
  // The actual summary creation continues on the server side — we just need to
  // poll for the result.
  useEffect(() => {
    try {
      const stored = JSON.parse(sessionStorage.getItem('pendingSummaries') || '[]');
      if (Array.isArray(stored) && stored.length > 0) {
        const now = Date.now();
        const maxAge = 5 * 60 * 1000; // 5 minutes
        const recent = stored.filter((p: { id: string; title: string; startedAt: number }) => 
          now - p.startedAt < maxAge
        );
        if (recent.length > 0) {
          toast.info(t('student.verifyingPendingSummaries', { count: recent.length }), { duration: 5000 });
          // Clear the stored pending summaries since we've acknowledged them
          sessionStorage.removeItem('pendingSummaries');
          // Re-fetch summaries to check if they've been created on the server
          setTimeout(() => fetchSummaries(), 3000);
        }
      }
    } catch { /* ignore corrupted sessionStorage */ }
  }, [fetchSummaries]);

  // ─── Recover unsaved summaries from sessionStorage (DB save failure recovery) ───
  // When the DB save fails and the client-side retry also fails, the summary
  // data is stored in sessionStorage (see handleCreateSummary). This effect
  // checks for any unsaved summaries on mount and retries saving them.
  useEffect(() => {
    try {
      const unsaved = JSON.parse(sessionStorage.getItem('unsavedSummaries') || '[]');
      if (Array.isArray(unsaved) && unsaved.length > 0) {
        const now = Date.now();
        const maxAge = 30 * 60 * 1000; // 30 minutes
        const recent = unsaved.filter((u: { createdAt: number }) => now - u.createdAt < maxAge);
        if (recent.length > 0) {
          console.log('[Recovery] Found', recent.length, 'unsaved summaries — retrying save...');
          toast.info(t('student.recoveringUnsavedSummaries', { count: recent.length }), { duration: 5000 });
          // Clear the stored unsaved summaries to avoid duplicate retries
          sessionStorage.removeItem('unsavedSummaries');
          // Retry saving each unsaved summary
          (async () => {
            const token = await waitForSession(15000);
            for (const summary of recent) {
              try {
                const res = await fetch('/api/summaries', {
                  method: 'POST',
                  headers: {
                    'Content-Type': 'application/json',
                    ...(token ? { 'Authorization': `Bearer ${token}` } : {}),
                  },
                  body: JSON.stringify({
                    title: summary.title,
                    original_content: summary.original_content,
                    summary_content: summary.summary_content,
                    subject_id: summary.subject_id || null,
                    source_file_type: summary.source_file_type || null,
                  }),
                });
                const data = await res.json();
                if (res.ok && data.success) {
                  console.log('[Recovery] Saved unsaved summary:', summary.title);
                } else {
                  console.warn('[Recovery] Failed to save unsaved summary:', summary.title, data.error);
                }
              } catch (err) {
                console.warn('[Recovery] Error saving unsaved summary:', err);
              }
            }
            // Re-fetch summaries to pick up the recovered ones
            setTimeout(() => fetchSummaries(), 2000);
          })();
        }
      }
    } catch { /* ignore corrupted sessionStorage */ }
  }, [fetchSummaries, waitForSession]);

  // ─── Recover unsaved summaries from localStorage (save failure recovery) ───
  useEffect(() => {
    const recoverUnsaved = async () => {
      try {
        const unsavedKey = `unsaved_summaries_${profile.id}`;
        const stored = JSON.parse(localStorage.getItem(unsavedKey) || '[]');
        if (!Array.isArray(stored) || stored.length === 0) return;
        
        console.log('[Recovery] Found', stored.length, 'unsaved summaries in localStorage');
        const token = await waitForSession(10000);
        if (!token) return;
        
        const stillUnsaved: typeof stored = [];
        
        for (const unsaved of stored) {
          try {
            const res = await fetch('/api/summaries', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${token}`,
              },
              body: JSON.stringify({
                title: unsaved.title,
                original_content: unsaved.original_content,
                summary_content: unsaved.summary_content,
                subject_id: unsaved.subject_id,
                source_file_type: unsaved.source_file_type,
                source_file_url: unsaved.source_file_url,
                transcribe_only: unsaved.transcribe_only,
              }),
            });
            const data = await res.json();
            if (res.ok && data.success && data.data?.id) {
              console.log('[Recovery] Successfully saved unsaved summary:', unsaved.title, '→ id:', data.data.id);
              // Replace temp ID with real ID in local state
              setSummaries(prev => prev.map(s => 
                s.id === unsaved.tempId ? { ...s, id: data.data.id, ...data.data } : s
              ));
              // Remove from recentlyAdded protection
              recentlyAddedSummaryIdsRef.current.delete(unsaved.tempId);
            } else {
              stillUnsaved.push(unsaved);
            }
          } catch {
            stillUnsaved.push(unsaved);
          }
        }
        
        // Update localStorage with remaining unsaved items
        if (stillUnsaved.length === 0) {
          localStorage.removeItem(unsavedKey);
        } else {
          localStorage.setItem(unsavedKey, JSON.stringify(stillUnsaved));
        }
        
        // Refresh from server to get the saved data
        if (stillUnsaved.length < stored.length) {
          fetchSummaries();
        }
      } catch { /* localStorage unavailable */ }
    };
    
    // Delay recovery to avoid conflicting with initial load
    const timer = setTimeout(recoverUnsaved, 5000);
    return () => clearTimeout(timer);
     
  }, [profile.id]);

  // ─── Loading timeout safety net ───
  // If loading takes too long (slow session hydration on mobile/PWA),
  // fall back to cached data and stop showing infinite loading spinner.
  // Reduced from 15s to 8s — the progressive loading in fetchAllData already
  // shows content after 3s, so this is just a hard safety limit.
  useEffect(() => {
    if (!loadingData) return;
    const timeout = setTimeout(() => {
      console.warn('[StudentDashboard] Loading timeout (8s) — falling back to cache');
      loadSummariesFromCache();
      setLoadingData(false);
    }, 8000);
    return () => clearTimeout(timeout);
  }, [loadingData, loadSummariesFromCache]);

  // ─── Re-fetch summaries when auth session becomes available ───
  // On mobile, session hydration can be slow, so we listen for auth state changes
  // and retry fetching if we didn't have a token on the first attempt.
  // CRITICAL: INITIAL_SESSION fires on page refresh when session is re-hydrated.
  // Without handling it, summaries disappear after refresh on mobile.
  useEffect(() => {
    let cancelled = false;
    const { data: authListener } = supabase.auth.onAuthStateChange(async (event, session) => {
      if (cancelled) return;
      // INITIAL_SESSION: fires on page refresh when persisted session is loaded
      // SIGNED_IN: fires after explicit sign-in
      // TOKEN_REFRESHED: fires when the JWT is refreshed
      if ((event === 'INITIAL_SESSION' || event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED') && session?.access_token) {
        console.log('[Auth] Event:', event, '— re-fetching summaries...');
        fetchSummaries();
      }
    });
    return () => {
      cancelled = true;
      authListener?.subscription?.unsubscribe();
    };
  }, [fetchSummaries]);

  // ─── Exam/Task time notification system ───
  // Checks all scheduled quizzes and assignments every 30 seconds.
  // When a quiz/assignment start time arrives (within 1 minute window),
  // triggers: browser notification + sound + toast + store notification entry.
  useEffect(() => {
    if (!profile?.id) return;

    const notifiedIds = new Set<string>();

    // NOTE: Do NOT auto-request Notification.permission here.
    // On Android, auto-requesting can trigger a system error dialog
    // "This site can't ask for your permission" when overlays/bubbles
    // from other apps are present. Instead, permission is requested
    // only when the user explicitly clicks the notification bell button
    // (notification-permission.tsx) or the settings toggle.

    const checkTimes = () => {
      const now = new Date();

      // Quiz start / reminder notifications are created on the server (pg_cron notify_quiz_schedule, v147).

      // Check assignments
      for (const assignment of assignments) {
        if (!assignment.due_date) continue;
        // Parse assignment due date — assignments use ISO string or datetime
        const dueDate = new Date(assignment.due_date);
        if (isNaN(dueDate.getTime())) continue;

        const diffMs = dueDate.getTime() - now.getTime();
        // Notify if the assignment due time arrives within 1 minute
        if (diffMs <= 60000 && diffMs >= -60000 && !notifiedIds.has(`assignment-${assignment.id}`)) {
          notifiedIds.add(`assignment-${assignment.id}`);

          const title = assignment.title || t('nav.assignments');
          const notifTitle = t('student.assignmentDueNow');
          const notifDesc = t('student.assignmentDueNowDesc', { title });

          // 1. Play notification sound
          playNotificationFeedback();

          // 2. Show toast
          toast.info(notifTitle, { description: notifDesc, duration: 8000 });

          // 3. Browser notification
          try {
            if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
              new Notification(notifTitle, { body: notifDesc, icon: '/icon-192x192.png' });
            }
          } catch { /* Notification API not supported */ }

          // 4. Add to notification store (so it appears in the bell)
          try {
            const store = useNotificationStore.getState();
            store.createNotification({
              userId: profile.id,
              type: 'assignment',
              title: notifTitle,
              message: notifDesc,
              link: undefined,
            });
          } catch { /* store not available */ }
        }
      }
    };

    // Check immediately on mount
    checkTimes();
    // Then check every 30 seconds
    const timer = setInterval(checkTimes, 30000);
    return () => clearInterval(timer);
  }, [profile.id, quizzes, assignments, t]);

  // -------------------------------------------------------
  // Realtime subscriptions
  // -------------------------------------------------------
  useEffect(() => {
    // ─── FIX #6: Local upsert instead of full refetch on Realtime ───
    // Previously, every Realtime event triggered a full `fetchSummaries()`.
    // This caused unnecessary network requests and potential race conditions.
    // Now we update local state directly based on the event payload,
    // and only do a full refetch if we detect a gap (missing data).
    const summariesChannel = supabase
      .channel('summaries-changes')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'summaries', filter: `user_id=eq.${profile.id}` },
        (payload) => {
          const eventType = payload.eventType as 'INSERT' | 'UPDATE' | 'DELETE';
          const newRecord = payload.new as Summary | null;
          const oldRecord = payload.old as { id: string } | null;

          if (eventType === 'INSERT' && newRecord) {
            // Add the new summary to local state (avoid duplicates)
            setSummaries(prev => {
              const exists = prev.some(s => s.id === newRecord.id);
              if (exists) return prev;
              const updated = [newRecord as Summary, ...prev];
              // Cache the updated list
              try {
                localStorage.setItem(`summaries_${profile.id}`, JSON.stringify(updated));
                localStorage.setItem(`summaries_${profile.id}_ts`, String(Date.now()));
              } catch { /* ignore */ }
              return updated;
            });
            // ─── FIX: Do NOT clear the protection here ───
            // Previously, we deleted the summary from recentlyAddedSummaryIdsRef
            // as soon as the Realtime INSERT arrived. However, this caused a race
            // condition: a concurrent fetchSummaries() (already in-flight) could
            // return stale data (before the DB insert) and overwrite the state,
            // since the protection was already cleared by the Realtime handler.
            // Now we let the protection expire naturally after 60s (PROTECTION_DURATION_MS).
            // The Realtime INSERT already adds the summary to state above, so
            // duplicates are prevented by the `exists` check. The protection
            // simply ensures that a stale fetch can't remove the summary.
            // recentlyAddedSummaryIdsRef.current.delete(newRecord.id); // REMOVED
          } else if (eventType === 'UPDATE' && newRecord) {
            // Update the existing summary in local state
            setSummaries(prev => {
              const updated = prev.map(s => s.id === newRecord.id ? (newRecord as Summary) : s);
              try {
                localStorage.setItem(`summaries_${profile.id}`, JSON.stringify(updated));
                localStorage.setItem(`summaries_${profile.id}_ts`, String(Date.now()));
              } catch { /* ignore */ }
              return updated;
            });
          } else if (eventType === 'DELETE' && oldRecord) {
            // Remove the summary from local state
            setSummaries(prev => {
              const updated = prev.filter(s => s.id !== oldRecord.id);
              try {
                if (updated.length > 0) {
                  localStorage.setItem(`summaries_${profile.id}`, JSON.stringify(updated));
                  localStorage.setItem(`summaries_${profile.id}_ts`, String(Date.now()));
                } else {
                  localStorage.removeItem(`summaries_${profile.id}`);
                  localStorage.removeItem(`summaries_${profile.id}_ts`);
                }
              } catch { /* ignore */ }
              return updated;
            });
          } else {
            // Unknown event type — fall back to full refetch
            console.warn('[Realtime] Unknown summaries event, falling back to full refetch');
            fetchSummaries();
          }
        }
      )
      .subscribe();

    const quizzesChannel = supabase
      .channel('quizzes-changes')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'quizzes', filter: `user_id=eq.${profile.id}` },
        () => { fetchQuizzes(); }
      )
      .subscribe();

    const scoresChannel = supabase
      .channel('scores-changes')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'scores', filter: `student_id=eq.${profile.id}` },
        () => { fetchScores(); }
      )
      .subscribe();

    const linksChannel = supabase
      .channel('student-links-changes')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'teacher_student_links', filter: `student_id=eq.${profile.id}` },
        () => { fetchLinkedTeachers(); }
      )
      .subscribe();

    // ─── Realtime: assignments & submissions for instant CRUD updates ───
    const assignmentsChannel = supabase
      .channel('student-assignments-changes')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'assignments' },
        () => { fetchSubmissionsAndAssignments(); }
      )
      .subscribe();

    const submissionsChannel = supabase
      .channel('student-submissions-changes')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'submissions', filter: `student_id=eq.${profile.id}` },
        () => { fetchSubmissionsAndAssignments(); }
      )
      .subscribe();

    // ─── Realtime: attendance sessions for live attendance updates ───
    const attendanceChannel = supabase
      .channel('student-attendance-changes')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'attendance_sessions' },
        () => { fetchAttendance(); }
      )
      .subscribe();

    // ─── Realtime: own files count card ───
    const filesChannel = supabase
      .channel('student-files-changes')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'user_files', filter: `user_id=eq.${profile.id}` },
        () => { fetchFileCount(); }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(summariesChannel);
      supabase.removeChannel(quizzesChannel);
      supabase.removeChannel(scoresChannel);
      supabase.removeChannel(linksChannel);
      supabase.removeChannel(assignmentsChannel);
      supabase.removeChannel(submissionsChannel);
      supabase.removeChannel(attendanceChannel);
      supabase.removeChannel(filesChannel);
    };
  }, [profile.id, fetchSummaries, fetchQuizzes, fetchScores, fetchLinkedTeachers, fetchSubmissionsAndAssignments, fetchAttendance, fetchFileCount]);

  // ─── FIX #8: Fallback polling for auto-update ───
  // Supabase Realtime can silently disconnect (network issues, WebSocket drops).
  // This polling mechanism ensures summaries stay up-to-date even if Realtime fails.
  // We poll every POLL_INTERVAL_MS (60s) only when the dashboard is visible.
  // Note: Visibility change handler removed — Realtime subscriptions now handle
  // instant state updates automatically. No need to refresh all data when returning to the tab.
  useEffect(() => {
    let pollTimer: ReturnType<typeof setInterval> | null = null;

    const doPoll = () => {
      // Only poll if the page is visible (don't waste resources in background tabs)
      if (document.visibilityState === 'visible') {
        console.log('[Poll] Fallback polling: refreshing summaries');
        fetchSummaries();
      }
    };

    // Start polling after initial data load completes
    if (!loadingData) {
      pollTimer = setInterval(doPoll, POLL_INTERVAL_MS);
    }

    return () => {
      if (pollTimer) clearInterval(pollTimer);
    };
  }, [fetchSummaries, loadingData]);

  // -------------------------------------------------------
  // Section change handler
  // -------------------------------------------------------
  const handleSectionChange = (section: string) => {
    // v134: if the section is locked, show the locked view instead.
    const lockedSectionsStore = useLockedSectionsStore.getState();
    if (lockedSectionsStore.isLocked(section)) {
      setLockedSectionView(section);
      return;
    }
    // Clear any locked view when switching to a normal section.
    setLockedSectionView(null);

    // If viewing a summary and user navigates via sidebar,
    // clear the summary view so the new section is shown.
    // This also applies when clicking "summaries" — the user wants the list, not the detail.
    if (viewingSummaryId) {
      setViewingSummaryId(null);
    }
    setActiveSection(section as StudentSection);
    storeSetStudentSection(section as StudentSection);
  };

  // -------------------------------------------------------
  // Remove pending summary from tracker
  // -------------------------------------------------------
  const removePendingSummary = (id: string) => {
    setPendingSummaries(prev => prev.filter(s => s.id !== id));
  };

  // -------------------------------------------------------
  // Cancel a pending summary (abort fetch + remove tracker)
  // -------------------------------------------------------
  const cancelPendingSummary = (id: string) => {
    setPendingSummaries(prev => prev.map(s => {
      if (s.id === id) {
        s.abortController.abort();
        return { ...s, status: 'cancelled' as const };
      }
      return s;
    }));
    // Remove after a brief delay so the user sees the "cancelled" state
    setTimeout(() => removePendingSummary(id), 800);
  };

  // -------------------------------------------------------
  // Create summary handler — runs in background
  // The user can close the modal and navigate freely.
  // A small banner shows progress at the top of the summaries section.
  // -------------------------------------------------------
  const handleCreateSummary = async () => {
    // v134: check usage limit before allowing summary creation.
    const usageCheck = await checkSectionUsage('summaries');
    if (!usageCheck.canUse) {
      toast.error(
        usageCheck.limit !== null
          ? t('student.usageLimitSummaries', { limit: usageCheck.limit })
          : t('student.usageLimitSummariesNoCount')
      );
      return;
    }

    const title = summaryTitle.trim();
    if (!title) {
      toast.error(t('student.enterTitle'));
      return;
    }

    // For text mode, validate content upfront
    if (summaryInputMode === 'text') {
      if (!summaryText.trim()) {
        toast.error(t('student.enterContent'));
        return;
      }
    } else if (summaryInputMode === 'file' || summaryInputMode === 'transcribe') {
      if (!summaryFile) {
        toast.error(t('student.chooseFile'));
        return;
      }
    } else if (summaryInputMode === 'existing') {
      if (!selectedExistingFile) {
        toast.error(t('student.chooseFileFromMy'));
        return;
      }
    }

    // ───────────────────────────────────────────────────────
    // CRITICAL: Snapshot state values into local constants BEFORE
    // resetting form state. The processInBackground function runs
    // asynchronously after setState calls. While React batching
    // preserves values in the current render's closure, snapshotting
    // makes the code robust against future React changes and makes
    // the intent explicit.
    // ───────────────────────────────────────────────────────
    const inputMode = summaryInputMode;
    const capturedFile = summaryFile;
    const capturedText = summaryText.trim();
    const capturedFileBuffer = summaryFileBuffer;
    const capturedFileName = summaryFileName || capturedFile?.name || '';

    // ───────────────────────────────────────────────────────
    // MOBILE FIX: Use pre-read ArrayBuffer from onChange handler.
    // The file data was already read into memory when the user
    // selected the file (in handleSummaryFileChange). This avoids
    // the issue where File objects become invalid on mobile when
    // the <input> element is unmounted from the DOM (modal closes).
    //
    // If the buffer wasn't pre-read (unlikely), fall back to
    // reading from the File object now, before the modal closes.
    // ───────────────────────────────────────────────────────
    let preReadFileData: ArrayBuffer | null = capturedFileBuffer;
    if ((inputMode === 'file' || inputMode === 'transcribe') && capturedFile && !preReadFileData) {
      // Fallback: try to read now if we didn't get the buffer earlier
      const MAX_FILE_SIZE = 10 * 1024 * 1024;
      if (capturedFile.size > MAX_FILE_SIZE) {
        toast.error(t('common.unexpectedError'));
        return;
      }
      try {
        preReadFileData = await capturedFile.arrayBuffer();
        console.log('[Summary] Fallback pre-read file data, size:', preReadFileData.byteLength, 'bytes');
      } catch (readErr) {
        console.error('[Summary] Failed to pre-read file data:', readErr);
        toast.error(t('student.fileReadError'));
        return;
      }
    }

    // ─── For 'existing' mode, capture the selected file info ───
    const capturedExistingFile = inputMode === 'existing' ? selectedExistingFile : null;
    const capturedExistingFileTranscribe = existingFileTranscribe;

    // Create a pending summary tracker with AbortController for cancellation
    const pendingId = `pending-${Date.now()}`;
    const abortController = new AbortController();
    const pending: PendingSummary = {
      id: pendingId,
      title,
      mode: inputMode,
      status: 'extracting',
      startedAt: Date.now(),
      abortController,
    };
    setPendingSummaries(prev => [...prev, pending]);

    // Persist to sessionStorage so we can recover on mobile page refresh
    try {
      const pendingMeta = { id: pendingId, title, mode: inputMode, startedAt: Date.now() };
      const existing = JSON.parse(sessionStorage.getItem('pendingSummaries') || '[]');
      existing.push(pendingMeta);
      sessionStorage.setItem('pendingSummaries', JSON.stringify(existing));
    } catch { /* ignore */ }

    // Reset form & close modal immediately
    // Safe to close now — file data is already in memory (preReadFileData)
    setSummaryTitle('');
    setSummaryText('');
    setSummaryFile(null);
    setSummaryFileBuffer(null);
    setSummaryFileName('');
    setSummaryInputMode('text');
    setNewSummaryOpen(false);
    setSummaryStep('input');
    setCreatingSummary(false);
    setSelectedExistingFile(null);
    setExistingFileTranscribe(false);

    toast.info(inputMode === 'transcribe'
      ? t('student.extractingInBackground')
      : inputMode === 'existing'
        ? (capturedExistingFileTranscribe
          ? t('student.extractingSelectedBackground')
          : t('student.extractAndSummarizeSelected'))
        : inputMode === 'file'
          ? t('student.extractingAndSummarizing')
          : t('student.generatingInBackground')
    );

    // Run the rest in the background (no await — fire and track)
    const processInBackground = async () => {
      // ─── Client-side timeout for the entire process ───
      // REMOVED aggressive client-side timeout — the server handles its own
      // timeout chain (provider-manager → Gemini). Aborting early on the client
      // kills the connection while the AI is still streaming a response.
      // We keep a VERY long safety net (5 minutes) only to prevent truly stuck states.
      const clientTimeoutMs = 300000; // 5 minutes — safety net only, NOT a real timeout
      const clientTimeoutId = setTimeout(() => {
        if (!abortController.signal.aborted) {
          console.warn(`[Summary] Client-side safety timeout (${clientTimeoutMs}ms) — aborting...`);
          abortController.abort();
        }
      }, clientTimeoutMs);

      try {
        // Get auth token with robust retry (mobile session hydration can be slow)
        // Increased timeout for mobile: 15s instead of 10s
        const token = await waitForSession(isMobile ? 15000 : 10000);

        if (!token) {
          throw new Error(t('student.sessionExpiredError'));
        }

        let originalContent = '';
        let summaryContent = '';
        let savedSummaryId = '';
        let sourceFileType: 'pdf' | 'docx' | 'pptx' | 'txt' | null = null;
        let sourceFileUrl: string | null = null;

        // Step 1: Get content (text or extract from PDF/DOCX)
        if ((inputMode === 'file' || inputMode === 'transcribe') && (preReadFileData || capturedFile)) {
          setPendingSummaries(prev => prev.map(s => s.id === pendingId ? { ...s, status: 'extracting' } : s));

          // ─── PDF/DOCX EXTRACTION STRATEGY (FIXED) ───
          // On MOBILE: Client-side extraction FIRST using preReadFileData.
          // The file data is already in memory as an ArrayBuffer, so client-side
          // extraction is fast and reliable. Worker is disabled on mobile.
          // Server-side extraction is the FALLBACK (not primary) because:
          //   1. FormData with file data may fail on mobile PWA
          //   2. Vercel serverless cold starts add latency
          //   3. pdfjs-dist may fail to load on Vercel
          //
          // On DESKTOP: Same — client-side first, server-side as fallback.
          let extractionSucceeded = false;

          // ─── PRIMARY: Client-side extraction using pre-read data ───
          // This is the MOST RELIABLE method because:
          //   - File data is already in memory (preReadFileData)
          //   - No network request needed
          //   - No FormData construction
          //   - Worker is disabled on mobile (fake worker mode)
          {
            const pdfSource = preReadFileData || capturedFile!;
            console.log('[Summary] Trying CLIENT-SIDE extraction first', isMobile ? '(mobile mode)' : '(desktop mode)', 'file:', capturedFileName);

            // Race the extraction against a 30-second timeout to prevent indefinite hangs
            const extractionTimeoutMs = 30000;
            const extractionPromise = extractTextFromFile(pdfSource, capturedFileName, createSummaryImageUploader());
            const timeoutPromise = new Promise<never>((_, reject) =>
              setTimeout(() => reject(new Error('EXTRACTION_TIMEOUT')), extractionTimeoutMs)
            );

            try {
              const pdfResult = await Promise.race([extractionPromise, timeoutPromise]);
              originalContent = pdfResult.text;
              sourceFileType = pdfResult.sourceFileType || null;
              console.log('[Summary] Client-side extraction succeeded, length:', originalContent.length, 'pages:', pdfResult.pages, 'type:', sourceFileType, 'images:', pdfResult.images || 0);
              extractionSucceeded = true;
            } catch (pdfErr) {
              const errMsg = pdfErr instanceof Error ? pdfErr.message : String(pdfErr);
              console.warn('[Summary] Client-side extraction failed:', errMsg, '— trying server-side fallback');
            }
          }

          // ─── FALLBACK: Server-side extraction ───
          // Only used if client-side extraction fails.
          // Sends the pre-read ArrayBuffer as a Blob via FormData.
          // NOTE: Vercel caps request bodies at 4.5MB — a larger FormData POST
          // is rejected with HTTP 413 before our code even runs, so skip the
          // doomed round-trip and go straight to the OCR fallback instead.
          const VERCEL_BODY_LIMIT_BYTES = 4 * 1024 * 1024;
          const serverFallbackBuffer = preReadFileData || (capturedFile ? await capturedFile.arrayBuffer().catch(() => null) : null);
          if (!extractionSucceeded && serverFallbackBuffer && serverFallbackBuffer.byteLength <= VERCEL_BODY_LIMIT_BYTES) {
            try {
              const sourceBuffer = preReadFileData || (capturedFile ? await capturedFile.arrayBuffer() : null);
              // Note: capturedFile.arrayBuffer() may fail on mobile if File ref is invalid,
              // but preReadFileData should always be available from the onChange pre-read.
              if (!sourceBuffer) {
                throw new Error(t('student.fileDataNotFound'));
              }

              console.log('[Summary] Trying SERVER-SIDE extraction as fallback');

              // Detect file type from filename for sourceFileType tracking
              if (!sourceFileType && capturedFileName) {
                sourceFileType = /\.(docx|doc)$/i.test(capturedFileName) ? 'docx' : /\.pptx$/i.test(capturedFileName) ? 'pptx' : /\.(txt|md|csv)$/i.test(capturedFileName) ? 'txt' : 'pdf';
              }

              // Send with correct MIME type so the server can handle both PDF and DOCX
              try {
                const isDocx = sourceFileType === 'docx';
                const mimeType = isDocx
                  ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
                  : 'application/pdf';
                const fileName = isDocx ? 'document.docx' : 'document.pdf';
                const fileBlob = new Blob([sourceBuffer], { type: mimeType });
                const extractFormData = new FormData();
                extractFormData.append('file', fileBlob, fileName);

                const extractController = new AbortController();
                const extractTimeoutId = setTimeout(() => extractController.abort(), 30000);

                const extractRes = await fetch('/api/files/extract-pdf', {
                  method: 'POST',
                  headers: {
                    'Authorization': `Bearer ${token}`,
                  },
                  body: extractFormData,
                  signal: extractController.signal,
                });

                clearTimeout(extractTimeoutId);

                const extractData = await extractRes.json();
                console.log('[Summary] Server extract-pdf response:', extractRes.status, extractData.success ? 'success' : extractData.error);

                if (extractRes.ok && extractData.success && extractData.data?.text) {
                  originalContent = extractData.data.text;
                  sourceFileType = extractData.data.sourceFileType || sourceFileType;
                  console.log('[Summary] Server extraction succeeded, length:', originalContent.length, 'type:', sourceFileType, 'pages:', extractData.data.pages);
                  extractionSucceeded = true;
                } else {
                  console.warn('[Summary] Server extraction failed:', extractData.error);
                }
              } catch (directErr) {
                console.warn('[Summary] Server extraction error:', directErr instanceof Error ? directErr.message : directErr);
              }
            } catch (serverErr) {
              const errMsg = serverErr instanceof Error ? serverErr.message : String(serverErr);
              console.warn('[Summary] Server extraction fallback error:', errMsg);
            }
          }

          // Fallback: OCR-based extraction for scanned/image-heavy/garbled PDFs
          // Uses the storage URL when available; otherwise inlines the bytes
          // (≤ 3MB) or splits into page chunks client-side (pdf-lib) for bigger
          // files — students never upload the source file, so this client-side
          // chunking is what finally makes large scanned PDFs work for them.
          {
            // Detect the type from the filename when every earlier extraction
            // path threw before assigning it (e.g. a >4MB scanned PDF skips the
            // server fallback entirely — the type must not stay null or the
            // OCR gate below would reject the file).
            if (!sourceFileType && capturedFileName) {
              sourceFileType = /\.(docx|doc)$/i.test(capturedFileName) ? 'docx' : /\.pptx$/i.test(capturedFileName) ? 'pptx' : /\.(txt|md|csv)$/i.test(capturedFileName) ? 'txt' : 'pdf';
            }

            const needsOcr = !extractionSucceeded
              || originalContent.trim().length < 50
              || looksGarbled(originalContent);

            const ocrSourceBuffer = (preReadFileData || (capturedFile ? await capturedFile.arrayBuffer().catch(() => null) : null));
            const canOcr = sourceFileType === 'pdf' && !!(sourceFileUrl || ocrSourceBuffer);

            if (needsOcr && canOcr) {
              try {
                console.log('[Summary] Trying OCR fallback for image-heavy PDF, current text length:', originalContent.trim().length);
                const ocrText = await runOcrExtraction({
                  url: sourceFileUrl,
                  buffer: ocrSourceBuffer,
                  fileName: capturedFileName,
                  token,
                  signal: abortController.signal,
                });

                if (ocrText && ocrText.trim()) {
                  originalContent = ocrText;
                  sourceFileType = 'pdf';
                  extractionSucceeded = true;
                  console.log('[Summary] OCR extraction succeeded, text length:', originalContent.length);
                }
              } catch (vlmErr) {
                console.warn('[Summary] OCR extraction also failed:', vlmErr instanceof Error ? vlmErr.message : vlmErr);
              }
            }
          }

          if (!extractionSucceeded) {
            throw new Error(t('student.extractTextFailed'));
          }

          if (!originalContent.trim()) {
            throw new Error(t('student.noTextInFile'));
          }

          if (inputMode === 'transcribe') {
            // ─── Transcribe mode: Save extracted text directly WITHOUT summarization ───
            // The summary_content is the same as original_content (just the extracted text)
            summaryContent = originalContent;
            setPendingSummaries(prev => prev.map(s => s.id === pendingId ? { ...s, status: 'saving' } : s));

            // Save directly to database (no AI call needed)
            // Use waitForSession to ensure valid token on mobile PWA
            const saveToken = token || await waitForSession(15000);
            const saveRes = await fetch('/api/summaries', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                ...(saveToken ? { 'Authorization': `Bearer ${saveToken}` } : {}),
              },
              body: JSON.stringify({
                title,
                original_content: originalContent,
                summary_content: originalContent,
                subject_id: selectedSubjectId || null,
                transcribe_only: true,
                source_file_type: sourceFileType,
              }),
              signal: abortController.signal,
            });

            const saveData = await saveRes.json();
            if (saveRes.ok && saveData.success && saveData.data?.id) {
              savedSummaryId = saveData.data.id;
              console.log('[Transcribe] Saved directly, id:', savedSummaryId);
            } else {
              console.warn('[Transcribe] Direct save failed, will use local state:', saveData.error);
            }
          } else {
            // ─── File mode: Extract text then summarize with AI ───
            setPendingSummaries(prev => prev.map(s => s.id === pendingId ? { ...s, status: 'summarizing' } : s));

            console.log('[Summary] Sending extracted text to API, length:', originalContent.length);
            const summaryRes = await fetch('/api/gemini/summary', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${token}`,
              },
              body: JSON.stringify({ content: originalContent, title, subject_id: selectedSubjectId || null, source_file_type: sourceFileType }),
              signal: abortController.signal,
            });

            const summaryData = await summaryRes.json();
            console.log('[Summary] API response:', summaryRes.status, summaryData.success ? 'success' : summaryData.error, 'saved:', summaryData.data?.saved);

            if (!summaryRes.ok || !summaryData.success) {
              const coinsShort = readInsufficientCoins(summaryRes.status, summaryData);
              if (coinsShort) throw new InsufficientCoinsError(coinsShort);
              throw new Error(summaryData.error || t('common.errorServer'));
            }

            summaryContent = summaryData.data?.summary || '';
            savedSummaryId = summaryData.data?.summaryId || '';

            if (!summaryData.data?.saved || !summaryData.data?.summaryId) {
              console.warn('[Summary] Server did not save summary immediately (background save in progress). Waiting for Realtime/polling to pick it up.');
            }
          }
        } else if (inputMode === 'existing' && capturedExistingFile) {
          // ─── Existing file mode: Extract text from a file already in the user's account ───
          //
          // EXTRACTION STRATEGY (FIXED):
          // PRIMARY: Server-side extraction via /api/files/extract-pdf-url
          //   - Downloads from Supabase Storage server-to-server (no CORS issues)
          //   - Uses service role key (no auth header issues)
          //   - Supports both PDF and DOCX
          //   - Most reliable on mobile
          //
          // FALLBACK: Client-side extraction (fetch + pdfjs/mammoth)
          //   - Only used if server-side fails
          //   - May fail on mobile due to CORS, worker issues, etc.
          setPendingSummaries(prev => prev.map(s => s.id === pendingId ? { ...s, status: 'extracting' } : s));

          // Detect file type for sourceFileType tracking
          if (!sourceFileType && capturedExistingFile.file_name) {
            sourceFileType = /\.(docx|doc)$/i.test(capturedExistingFile.file_name) ? 'docx' : /\.pptx$/i.test(capturedExistingFile.file_name) ? 'pptx' : /\.(txt|md|csv)$/i.test(capturedExistingFile.file_name) ? 'txt' : 'pdf';
          }

          let extractionSucceeded = false;
          // When the AI reader itself is unavailable (quota, out of time, not a PDF) the
          // server says so in Arabic. Keep that message instead of replacing it with the
          // generic «فشل استخراج النص», which tells the student nothing.
          let ocrUnavailableMessage = '';

          // ─── PRIMARY: Server-side extraction via /api/files/extract-pdf-url ───
          // This is the most reliable method for existing files because:
          //   1. Server downloads from Supabase Storage using service role key
          //   2. No CORS issues (server-to-server)
          //   3. No client-side worker issues on mobile
          //   4. Supports both PDF and DOCX
          try {
            console.log('[Summary] Trying SERVER-SIDE extraction for existing file (primary method)');

            const extractController = new AbortController();
            const extractTimeoutId = setTimeout(() => extractController.abort(), 45000);

            const extractRes = await fetch('/api/files/extract-pdf-url', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${token}`,
              },
              body: JSON.stringify({
                url: capturedExistingFile.file_url,
                fileName: capturedExistingFile.file_name,
              }),
              signal: extractController.signal,
            });

            clearTimeout(extractTimeoutId);

            const extractData = await extractRes.json();
            console.log('[Summary] Server extract-pdf-url response:', extractRes.status, extractData.success ? 'success' : extractData.error);

            if (extractRes.ok && extractData.success && extractData.data?.text) {
              originalContent = extractData.data.text;
              sourceFileType = extractData.data.sourceFileType || sourceFileType;
              console.log('[Summary] Server-side extraction succeeded, length:', originalContent.length, 'type:', sourceFileType);
              extractionSucceeded = true;
            } else {
              console.warn('[Summary] Server extraction failed:', extractData.error);
            }
          } catch (serverErr) {
            const errMsg = serverErr instanceof Error ? serverErr.message : String(serverErr);
            console.warn('[Summary] Server-side extraction error:', errMsg, '— trying client-side fallback');
          }

          // ─── FALLBACK: Client-side extraction ───
          // Only used if server-side extraction fails.
          // Fetches the file from its storage URL and extracts text in the browser.
          if (!extractionSucceeded) {
            try {
              console.log('[Summary] Trying CLIENT-SIDE extraction as fallback');

              const fileRes = await fetch(capturedExistingFile.file_url, { signal: abortController.signal });
              if (!fileRes.ok) {
                throw new Error(t('student.fileDownloadFailed'));
              }
              const arrayBuffer = await fileRes.arrayBuffer();
              console.log('[Summary] Fetched existing file (client-side), size:', arrayBuffer.byteLength, 'bytes, name:', capturedExistingFile.file_name);

              const extractionTimeoutMs = 30000;
              const extractionPromise = extractTextFromFile(arrayBuffer, capturedExistingFile.file_name, createSummaryImageUploader());
              const timeoutPromise = new Promise<never>((_, reject) =>
                setTimeout(() => reject(new Error('EXTRACTION_TIMEOUT')), extractionTimeoutMs)
              );

              const result = await Promise.race([extractionPromise, timeoutPromise]);
              originalContent = result.text;
              sourceFileType = result.sourceFileType || sourceFileType;
              console.log('[Summary] Client-side extraction succeeded, length:', originalContent.length, 'type:', sourceFileType, 'images:', result.images || 0);
              extractionSucceeded = true;
            } catch (err) {
              const errMsg = err instanceof Error ? err.message : String(err);
              console.error('[Summary] Client-side extraction also failed:', errMsg);
            }
          }

          // Fallback: OCR-based extraction for scanned/image-heavy/garbled PDFs (existing file)
          if ((!extractionSucceeded || originalContent.trim().length < 50 || looksGarbled(originalContent)) && sourceFileType === 'pdf' && capturedExistingFile.file_url) {
            try {
              console.log('[Summary] Trying OCR fallback for existing file, current text length:', originalContent.trim().length);
              const vlmController = new AbortController();
              // 70s: the server parallel-chunks long scans and may use its full
              // 52s internal budget — 55s here would cut it off prematurely.
              const vlmTimeoutId = setTimeout(() => vlmController.abort(), 70000);

              const vlmRes = await fetch('/api/files/extract-pdf-vlm', {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  'Authorization': `Bearer ${token}`,
                },
                body: JSON.stringify({
                  url: capturedExistingFile.file_url,
                  fileName: capturedExistingFile.file_name,
                  ...(capturedExistingFile.storage_path ? { storagePath: capturedExistingFile.storage_path } : {}),
                }),
                signal: vlmController.signal,
              });

              clearTimeout(vlmTimeoutId);
              const vlmData = await vlmRes.json();

              // A refused balance is not a broken file: open the coins dialog instead of letting the
              // flow fall through to "فشل استخراج النص".
              const ocrCoinsShort = readInsufficientCoins(vlmRes.status, vlmData);
              if (ocrCoinsShort) throw new InsufficientCoinsError(ocrCoinsShort);

              if (vlmRes.ok && vlmData.success && vlmData.data?.text) {
                originalContent = vlmData.data.text;
                sourceFileType = vlmData.data.sourceFileType || sourceFileType;
                extractionSucceeded = true;
                console.log('[Summary] OCR extraction succeeded for existing file (engine:', vlmData.data.engine || 'vlm', '), text length:', originalContent.length);
              } else if (vlmRes.status >= 500 && typeof vlmData?.error === 'string' && vlmData.error.trim()) {
                ocrUnavailableMessage = vlmData.error;
                console.warn('[Summary] AI reader unavailable:', vlmRes.status, vlmData.error);
              }
            } catch (vlmErr) {
              if (vlmErr instanceof InsufficientCoinsError) throw vlmErr;
              console.warn('[Summary] OCR extraction failed for existing file:', vlmErr instanceof Error ? vlmErr.message : vlmErr);
            }
          }

          if (!extractionSucceeded) {
            throw new Error(ocrUnavailableMessage || t('student.extractTextFailed'));
          }

          if (!originalContent.trim()) {
            throw new Error(t('student.noTextInFile'));
          }

          // ─── Decide: transcribe-only or AI summarize? ───
          if (capturedExistingFileTranscribe) {
            // Transcribe mode: Save extracted text directly WITHOUT summarization
            summaryContent = originalContent;
            setPendingSummaries(prev => prev.map(s => s.id === pendingId ? { ...s, status: 'saving' } : s));

            const saveToken = token || await waitForSession(15000);
            const saveRes = await fetch('/api/summaries', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                ...(saveToken ? { 'Authorization': `Bearer ${saveToken}` } : {}),
              },
              body: JSON.stringify({
                title,
                original_content: originalContent,
                summary_content: originalContent,
                subject_id: selectedSubjectId || null,
                transcribe_only: true,
                source_file_type: sourceFileType,
              }),
              signal: abortController.signal,
            });

            const saveData = await saveRes.json();
            if (saveRes.ok && saveData.success && saveData.data?.id) {
              savedSummaryId = saveData.data.id;
              console.log('[Transcribe Existing] Saved directly, id:', savedSummaryId);
            } else {
              console.warn('[Transcribe Existing] Direct save failed, will use local state:', saveData.error);
            }
          } else {
            // Summarize mode: Send extracted text to AI for summarization
            setPendingSummaries(prev => prev.map(s => s.id === pendingId ? { ...s, status: 'summarizing' } : s));

            console.log('[Summary] Sending existing file text to API, length:', originalContent.length);
            const summaryRes = await fetch('/api/gemini/summary', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${token}`,
              },
              body: JSON.stringify({ content: originalContent, title, subject_id: selectedSubjectId || null, source_file_type: sourceFileType }),
              signal: abortController.signal,
            });

            const summaryData = await summaryRes.json();

            if (!summaryRes.ok || !summaryData.success) {
              const coinsShort = readInsufficientCoins(summaryRes.status, summaryData);
              if (coinsShort) throw new InsufficientCoinsError(coinsShort);
              throw new Error(summaryData.error || t('common.errorServer'));
            }

            summaryContent = summaryData.data?.summary || '';
            savedSummaryId = summaryData.data?.summaryId || '';

            if (!summaryData.data?.saved || !summaryData.data?.summaryId) {
              console.warn('[Summary] Server did not save summary immediately (background save in progress).');
            }
          }
        } else {
          // Text mode
          originalContent = capturedText;

          setPendingSummaries(prev => prev.map(s => s.id === pendingId ? { ...s, status: 'summarizing' } : s));

          console.log('[Summary] Sending text to API, length:', originalContent.length);
          const summaryRes = await fetch('/api/gemini/summary', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${token}`,
            },
            body: JSON.stringify({ content: originalContent, title, subject_id: selectedSubjectId || null }),
            signal: abortController.signal,
          });

          const summaryData = await summaryRes.json();
          console.log('[Summary] API response:', summaryRes.status, summaryData.success ? 'success' : summaryData.error, 'saved:', summaryData.data?.saved);

          if (!summaryRes.ok || !summaryData.success) {
            const coinsShort = readInsufficientCoins(summaryRes.status, summaryData);
            if (coinsShort) throw new InsufficientCoinsError(coinsShort);
            throw new Error(summaryData.error || t('common.errorServer'));
          }

          summaryContent = summaryData.data?.summary || '';
          savedSummaryId = summaryData.data?.summaryId || '';

          if (!summaryData.data?.saved || !summaryData.data?.summaryId) {
            console.warn('[Summary] Server did not save summary immediately (background save in progress). Waiting for Realtime/polling to pick it up.');
          }
        }

        if (!summaryContent) {
          throw new Error(inputMode === 'transcribe'
            ? t('student.noTextExtracted')
            : t('student.noSummaryContent'));
        }

        if (savedSummaryId) {
          console.log('[Summary] Saved successfully, id:', savedSummaryId);
        } else {
          // ─── CLIENT-SIDE RETRY: Save via /api/summaries POST with multi-retry ───
          // The server may not have saved (DB timeout, Vercel termination, etc.)
          // We retry saving via the /api/summaries endpoint which is simpler
          // and more likely to succeed since it doesn't involve AI processing.
          console.warn('[Summary] No summaryId from server — attempting client-side save via /api/summaries');
          
          const maxRetries = 5;
          const baseDelayMs = 2000;
          
          for (let attempt = 1; attempt <= maxRetries; attempt++) {
            try {
              const retryToken = await waitForSession(15000);
              const retryRes = await fetch('/api/summaries', {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  ...(retryToken ? { 'Authorization': `Bearer ${retryToken}` } : {}),
                },
                body: JSON.stringify({
                  title,
                  original_content: originalContent,
                  summary_content: summaryContent,
                  subject_id: selectedSubjectId || null,
                  source_file_type: sourceFileType,
                  source_file_url: sourceFileUrl || undefined,
                  transcribe_only: inputMode === 'transcribe',
                }),
              });
              const retryData = await retryRes.json();
              if (retryRes.ok && retryData.success && retryData.data?.id) {
                savedSummaryId = retryData.data.id;
                console.log('[Summary] Client-side save succeeded on attempt', attempt, ', id:', savedSummaryId);
                break;
              } else {
                console.warn('[Summary] Client-side save attempt', attempt, 'failed:', retryData.error);
              }
            } catch (retryErr) {
              console.warn('[Summary] Client-side save attempt', attempt, 'error:', retryErr instanceof Error ? retryErr.message : retryErr);
            }
            
            if (attempt < maxRetries) {
              const delay = baseDelayMs * Math.pow(2, attempt - 1);
              console.log('[Summary] Retrying in', delay, 'ms...');
              await new Promise(resolve => setTimeout(resolve, delay));
            }
          }
        }

        // Add summary to local state IMMEDIATELY so it shows even before Realtime/polling
        const newSummary: Summary = {
          id: savedSummaryId || `temp-${Date.now()}`,
          user_id: profile.id,
          title,
          original_content: originalContent,
          summary_content: summaryContent,
          subject_id: selectedSubjectId || null,
          source_file_type: sourceFileType,
          created_at: new Date().toISOString(),
        };
        // Use safeSetSummaries with force=true for optimistic local update
        const updatedSummaries = [newSummary, ...summariesRef.current.filter(s => s.id !== savedSummaryId && !s.id.startsWith('temp-'))];
        safeSetSummaries(updatedSummaries, 0, true);

        // Protect this optimistic update from being overwritten by a stale fetchSummaries result
        const optimisticId = newSummary.id;
        // For temp IDs (unsaved summaries), use a VERY LONG protection window (24 hours)
        // so they don't disappear before the background save retry succeeds
        if (optimisticId.startsWith('temp-')) {
          recentlyAddedSummaryIdsRef.current.set(optimisticId, Date.now() + 86400000); // 24h marker
        } else {
          recentlyAddedSummaryIdsRef.current.set(optimisticId, Date.now());
        }

        // ─── Save unsaved summaries to localStorage for recovery ───
        if (!savedSummaryId) {
          try {
            const unsavedKey = `unsaved_summaries_${profile.id}`;
            const existing = JSON.parse(localStorage.getItem(unsavedKey) || '[]');
            existing.push({
              tempId: newSummary.id,
              title,
              original_content: originalContent,
              summary_content: summaryContent,
              subject_id: selectedSubjectId || null,
              source_file_type: sourceFileType,
              source_file_url: sourceFileUrl || null,
              transcribe_only: inputMode === 'transcribe',
              created_at: newSummary.created_at,
            });
            localStorage.setItem(unsavedKey, JSON.stringify(existing));
            console.log('[Summary] Saved unsaved summary to localStorage for recovery');
          } catch { /* localStorage might be unavailable */ }
        }

        // Generate quiz in background (non-blocking) — delay 5s to let things settle
        // Skip quiz generation for transcribe-only mode (no AI summarization = no quiz)
        if (savedSummaryId && inputMode !== 'transcribe') {
          setTimeout(() => {
            generateQuizInBackground(token, originalContent, title, savedSummaryId, pendingId);
          }, 5000);
        }


        if (savedSummaryId) {
          toast.success(inputMode === 'transcribe'
            ? t('student.transcribeSuccess', { title })
            : t('student.summaryCreateSuccess', { title })
          );
        } else {
          toast.warning(inputMode === 'transcribe'
            ? t('student.transcribePartialSuccess', { title }) || `${t('student.transcribeSuccess', { title })} (${t('common.saveFailed') })`
            : t('student.summaryCreatePartialSuccess', { title }) || `${t('student.summaryCreateSuccess', { title })} (${t('common.saveFailed') })`
          , { duration: 8000 });
        }
        // Delay fetchSummaries to avoid race condition with optimistic update
        // The optimistic update above uses generation=0, but fetchSummaries
        // increments the generation counter. If we call fetchSummaries immediately,
        // the server data (which may not include the new summary yet) overwrites
        // the optimistic update. Waiting 5s gives the DB time to propagate.
        // The recentlyAddedSummaryIdsRef also protects the new summary during this window.
        setTimeout(() => fetchSummaries(), 5000);
      } catch (err) {
        console.error('[Summary] Background error:', err);

        if (err instanceof InsufficientCoinsError) {
          setInsufficientCoins(err.info);
        } else if (err instanceof DOMException && err.name === 'AbortError') {
          // Client timeout fired — show timeout error message
          // (Manual cancellation doesn't show a toast — the cancel handler
          // already shows "cancelled" state before removing the pending item)
          toast.error(t('student.summaryTimeout'), { duration: 8000, id: 'summary-error' });
        } else if (err instanceof Error) {
          toast.error(err.message, { duration: 8000, id: 'summary-error' });
        } else {
          toast.error(t('student.summaryCreateFailedWithTitle', { title }), { duration: 8000, id: 'summary-error' });
        }
      } finally {
        clearTimeout(clientTimeoutId);
        removePendingSummary(pendingId);
        // Clean up sessionStorage
        try {
          const existing = JSON.parse(sessionStorage.getItem('pendingSummaries') || '[]');
          const updated = existing.filter((p: { id: string }) => p.id !== pendingId);
          sessionStorage.setItem('pendingSummaries', JSON.stringify(updated));
        } catch { /* ignore */ }
      }
    };

    // Fire and forget — runs in background
    // CRITICAL: Add .catch() safety net so unhandled rejections never leave
    // the pending summary stuck in the UI forever (Bug Fix #1)
    processInBackground().catch((err) => {
      console.error('[Summary] UNHANDLED processInBackground error:', err);
      removePendingSummary(pendingId);
      toast.error(t('student.summaryUnexpectedError', { title }), { duration: 8000, id: 'summary-error' });
    });
  };

  // -------------------------------------------------------
  // Generate quiz in background (completely non-blocking)
  // -------------------------------------------------------
  const generateQuizInBackground = async (token: string, content: string, title: string, summaryId: string, pendingId: string) => {
    try {
      const quizRes = await fetch('/api/gemini/quiz', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`,
        },
        body: JSON.stringify({ content }),
      });

      const quizData = await quizRes.json();
      const quizCoinsShort = readInsufficientCoins(quizRes.status, quizData);
      if (quizCoinsShort) {
        setInsufficientCoins(quizCoinsShort);
        return;
      }
      if (quizData.success && quizData.data?.questions) {
        // Use server-side API to save quiz (bypasses RLS)
        const saveRes = await fetch('/api/quizzes', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${token}`,
          },
          body: JSON.stringify({
            title: t('summary.quizTitle', { title }),
            questions: quizData.data.questions,
            summaryId,
          }),
        });
        if (saveRes.ok) {
          fetchQuizzes();
          toast.success(t('student.quizCreatedForSummary', { title }));
        } else {
          // Fallback: try client-side insert
          console.warn('[Quiz] Server save failed, trying client-side...');
          const { error } = await supabase.from('quizzes').insert({
            user_id: profile.id,
            title: t('summary.quizTitle', { title }),
            questions: quizData.data.questions,
            summary_id: summaryId,
          });
          if (!error) {
            fetchQuizzes();
            toast.success(t('student.quizCreatedForSummary', { title }));
          }
        }
      }
    } catch (quizErr) {
      console.warn('Quiz generation failed (non-critical):', quizErr);
    }
  };

  // -------------------------------------------------------
  // Delete summary handler
  // -------------------------------------------------------
  const handleDeleteSummary = async (summaryId: string) => {
    setDeletingSummaryId(summaryId);
    try {
      // Use server-side API to delete (bypasses RLS issues)
      const deleteToken = await waitForSession(15000);
      const res = await fetch('/api/summaries', {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
          ...(deleteToken ? { 'Authorization': `Bearer ${deleteToken}` } : {}),
        },
        body: JSON.stringify({ summaryId }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        toast.success(t('common.success'));
        // Add to recently deleted set to prevent stale re-fetch from re-adding it
        recentlyDeletedSummaryIdsRef.current.add(summaryId);
        setTimeout(() => recentlyDeletedSummaryIdsRef.current.delete(summaryId), 10000);
        // RADICAL FIX: Update local state directly instead of re-fetching.
        // Re-fetching after delete can cause race conditions where the API
        // returns stale data (before the delete is committed), re-adding
        // the deleted summary to the UI temporarily.
        const remaining = summaries.filter(s => s.id !== summaryId);
        safeSetSummaries(remaining, 0, true); // force=true — always force on delete to bypass generation check
      } else {
        // Fallback to direct Supabase delete
        const { error } = await supabase.from('summaries').delete().eq('id', summaryId);
        if (error) {
          toast.error(data.error || t('common.unexpectedError'));
        } else {
          toast.success(t('common.success'));
          recentlyDeletedSummaryIdsRef.current.add(summaryId);
          setTimeout(() => recentlyDeletedSummaryIdsRef.current.delete(summaryId), 10000);
          const remaining = summaries.filter(s => s.id !== summaryId);
          safeSetSummaries(remaining, 0, true); // force=true
        }
      }
    } catch {
      // Fallback to direct Supabase delete
      try {
        const { error } = await supabase.from('summaries').delete().eq('id', summaryId);
        if (error) {
          toast.error(t('common.unexpectedError'));
        } else {
          toast.success(t('common.success'));
          recentlyDeletedSummaryIdsRef.current.add(summaryId);
          setTimeout(() => recentlyDeletedSummaryIdsRef.current.delete(summaryId), 10000);
          const remaining = summaries.filter(s => s.id !== summaryId);
          safeSetSummaries(remaining, 0, true); // force=true
        }
      } catch {
        toast.error(t('common.unexpectedError'));
      }
    } finally {
      setDeletingSummaryId(null);
    }
  };

  // -------------------------------------------------------
  // Rename summary
  // -------------------------------------------------------
  const handleRenameSummary = async () => {
    if (!renameSummaryId || !renameTitleValue.trim()) return;
    setRenaming(true);
    try {
      const token = await waitForSessionShared(15000);
      const res = await fetch('/api/summaries', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { 'Authorization': `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ summaryId: renameSummaryId, title: renameTitleValue.trim() }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        toast.success(t('summary.renameSuccess'));
        setSummaries(prev => prev.map(s => s.id === renameSummaryId ? { ...s, title: renameTitleValue.trim() } : s));
        setRenameSummaryId(null);
      } else {
        toast.error(data.error || t('summary.renameFailed'));
      }
    } catch {
      toast.error(t('summary.renameFailed'));
    } finally {
      setRenaming(false);
    }
  };

  // -------------------------------------------------------
  // Create quiz from summary (with config modal)
  // -------------------------------------------------------
  const handleCreateQuizFromSummary = async () => {
    if (!quizConfigSummaryId) return;

    // v134: check usage limit before allowing AI quiz creation.
    const usageCheck = await checkSectionUsage('summaries');
    if (!usageCheck.canUse) {
      toast.error(
        usageCheck.limit !== null
          ? t('student.usageLimitQuizzes', { limit: usageCheck.limit })
          : t('student.usageLimitQuizzesNoCount')
      );
      return;
    }

    const totalQ = quizDifficulty === 'mixed'
      ? mixTotal(quizMixCounts)
      : quizConfigTypes.mcq + quizConfigTypes.boolean + quizConfigTypes.completion + quizConfigTypes.matching;
    if (totalQ === 0) {
      toast.error(t('student.selectQuestionType'));
      return;
    }

    setCreatingQuizFromSummary(true);
    try {
      // 1. Get the summary content
      const quizToken = await waitForSession(15000);

      const summaryRes = await fetch('/api/summaries', {
        headers: quizToken ? { 'Authorization': `Bearer ${quizToken}` } : {},
      });
      let content = '';
      if (summaryRes.ok) {
        const { data } = await summaryRes.json();
        const found = (data as Summary[])?.find((s) => s.id === quizConfigSummaryId);
        if (found) {
          content = found.summary_content || found.original_content || '';
        }
      }

      if (!content) {
        // Fallback to local state
        const localSummary = summaries.find((s) => s.id === quizConfigSummaryId);
        content = localSummary?.summary_content || localSummary?.original_content || '';
      }

      if (!content) {
        toast.error(t('student.noSummaryContentForQuiz'));
        return;
      }

      // 2. Call quiz generation API with config
      const quizRes = await fetch('/api/gemini/quiz', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${quizToken}`,
        },
        body: JSON.stringify({
          content,
          questionTypes: quizConfigTypes,
          difficulty: quizDifficulty,
          contentScope: quizContentScope,
          ...(quizDifficulty === 'mixed' ? { mixCounts: quizMixCounts } : {}),
        }),
      });
      const quizData = await quizRes.json();

      if (!quizRes.ok || !quizData.success) {
        const quizCoinsShort = readInsufficientCoins(quizRes.status, quizData);
        if (quizCoinsShort) {
          setInsufficientCoins(quizCoinsShort);
          return;
        }
        toast.error(quizData.error || t('common.unexpectedError'));
        return;
      }

      // 3. Save the quiz
      const saveRes = await fetch('/api/quizzes', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${quizToken}`,
        },
        body: JSON.stringify({
          title: t('summary.quizTitle', { title: quizConfigSummaryTitle }),
          questions: quizData.data.questions,
          summaryId: quizConfigSummaryId,
          show_results: quizShowResults,
          allow_retake: quizAllowRetake,
          // v136: difficulty strategy metadata
          difficulty_mode: quizDifficulty,
          content_scope: quizContentScope,
          // NOTE: shuffle_questions is client-side only, not stored in DB
        }),
      });

      if (saveRes.ok) {
        toast.success(t('common.success'));
        fetchQuizzes();
        setQuizConfigOpen(false);
        setQuizConfigSummaryId(null);
      } else {
        // Fallback: try client-side insert
        const { error } = await supabase.from('quizzes').insert({
          user_id: profile.id,
          title: t('summary.quizTitle', { title: quizConfigSummaryTitle }),
          questions: quizData.data.questions,
          summary_id: quizConfigSummaryId,
          show_results: quizShowResults,
          allow_retake: quizAllowRetake,
          // NOTE: shuffle_questions is client-side only, not stored in DB
        });
        if (!error) {
          toast.success(t('common.success'));
          fetchQuizzes();
          setQuizConfigOpen(false);
          setQuizConfigSummaryId(null);
        } else {
          toast.error(t('common.unexpectedError'));
        }
      }
    } catch {
      toast.error(t('common.unexpectedError'));
    } finally {
      setCreatingQuizFromSummary(false);
    }
  };

  // -------------------------------------------------------
  // Link teacher handler (two-step: search then confirm)
  // -------------------------------------------------------
  // ─── Keep auth cache fresh ───
  useEffect(() => {
    initAuthCacheListener();
  }, []);

  const handleSearchTeacher = async (codeArg?: string) => {
    const code = (codeArg ?? teacherCode).trim().toUpperCase();
    if (!code) {
      toast.error(t('student.enterTeacherCode'));
      return;
    }

    setSearchingTeacher(true);
    setTeacherPreview(null);
    setTeacherCourses([]);

    try {
      // v257: read-only search — the teacher and their published courses.
      // No link is created here; the trigger does that on the first purchase.
      const response = await fetch(`/api/teachers/search?code=${encodeURIComponent(code)}`, {
        headers: await getCachedAuthHeaders(),
      });

      const data = await response.json();

      if (!response.ok || data.error) {
        toast.error(data.error || t('student.teacherNotFound'));
        return;
      }

      setTeacherPreview(data.teacher);
      setTeacherCourses((data.courses ?? []) as Array<{ id: string; name: string; price: number; currency: string }>);
    } catch (err) {
      console.error('[handleSearchTeacher] Unexpected error:', err);
      toast.error(t('common.unexpectedError'));
    } finally {
      setSearchingTeacher(false);
    }
  };

  const handleSubscribeCourse = async (course: { id: string; name: string; price: number; currency: string }, teacherCode?: string | null, planId?: string | null) => {
    // A tap that closes the payment sheet must not start a new purchase.
    if (Date.now() - lastPaymentCloseRef.current < 800) return;
    setSubscribingCourseId(course.id);
    try {
      // The order API only accepts a course whose teacher the student already
      // knows, so the buy tap writes that link first (a prospect row until the
      // purchase goes through).
      if (teacherCode) {
        try {
          await fetch('/api/student/activation/link-teacher', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...(await getCachedAuthHeaders()) },
            body: JSON.stringify({ teacherCode }),
          });
        } catch { /* the order call below reports the real failure */ }
      }
      const res = await fetch('/api/student/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(await getCachedAuthHeaders()) },
        body: JSON.stringify({ subjectIds: [course.id], ...(planId ? { planId } : {}) }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        toast.error(json.error || t('common.unexpectedError'));
        return;
      }
      // A brand-new order and an order the student already had pending arrive in
      // different buckets under different keys; both open the same dialog.
      const created = resolveCreatedOrder(json, course.id);
      if (!created) {
        const notAvailable = (json.not_available ?? []).find((n: { subject_id?: string }) => n.subject_id === course.id);
        toast.error(notAvailable?.reason || json.message || t('subjectsSection.orderCreateRetry'));
        return;
      }
      if (created.amount === 0) {
        toast.success(created.activated
          ? t('subjectsSection.freeActivated')
          : (json.message || t('subjectsSection.freeOrderCreated')));
        setLinkTeacherOpen(false);
        setActiveSection('subjects');
        setTimeout(() => { fetchLinkedTeachers(); }, 800);
        return;
      }
      setPaymentSummaryOrder({
        orderId: created.orderId,
        subjectName: course.name,
        amount: created.grandTotal ?? created.amount ?? course.price,
        currency: created.currency ?? course.currency ?? 'EGP',
        baseAmount: created.baseAmount ?? course.price,
        feesTotal: created.feesTotal ?? 0,
        grandTotal: created.grandTotal ?? course.price,
      });
      setPaymentSummaryOpen(true);
    } catch {
      toast.error(t('common.unexpectedError'));
    } finally {
      setSubscribingCourseId(null);
    }
  };

  // A pending order is not a subscription. The chip on a course the student
  // still owes money for resumes that order instead of creating another one.
  const handleResumePendingPayment = useCallback(async (course: { id: string; name: string; price: number; currency: string }) => {
    if (Date.now() - lastPaymentCloseRef.current < 800) return;
    setResumingPaymentId(course.id);
    try {
      const { data } = await supabase
        .from('orders')
        .select('id, amount, currency, base_amount, fees_total, grand_total')
        .eq('student_id', profile.id)
        .eq('subject_id', course.id)
        .eq('status', 'pending')
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      const o = data as {
        id?: string; amount?: number | string; currency?: string;
        base_amount?: number | string | null; fees_total?: number | string | null; grand_total?: number | string | null;
      } | null;
      if (!o?.id) {
        // No pending order after all (it was paid or cancelled meanwhile).
        toast.info(t('student.payment.completePaymentDesc'));
        return;
      }
      const grand = Number(o.grand_total ?? o.amount ?? course.price);
      setPaymentSummaryOrder({
        orderId: String(o.id),
        subjectName: course.name,
        amount: grand,
        currency: o.currency ?? course.currency ?? 'EGP',
        baseAmount: Number(o.base_amount ?? o.amount ?? course.price),
        feesTotal: Number(o.fees_total ?? 0),
        grandTotal: grand,
      });
      setPaymentSummaryOpen(true);
    } catch {
      toast.error(t('common.unexpectedError'));
    } finally {
      setResumingPaymentId(null);
    }
  }, [profile.id, t]);

  // -------------------------------------------------------
  // Unlink teacher handler (uses server-side API)
  // -------------------------------------------------------
  const handleUnlinkTeacher = async (teacherId: string) => {
    setDeletingLinkId(teacherId);
    try {
      const response = await fetch('/api/link-teacher-unlink', {
        method: 'POST',
        headers: await getCachedAuthHeaders(),
        body: JSON.stringify({ teacherId }),
      });

      const data = await response.json();

      if (!response.ok || data.error) {
        toast.error(data.error || t('common.unexpectedError'));
      } else {
        toast.success(t('common.success'));
        setSelectedTeacher(null);
        setUnlinkConfirmOpen(false);
        fetchLinkedTeachers();
        fetchQuizzes();
      }
    } catch {
      toast.error(t('common.unexpectedError'));
    } finally {
      setDeletingLinkId(null);
    }
  };

  // -------------------------------------------------------
  // Cancel pending link request handler (uses server-side API)
  // -------------------------------------------------------
  const handleCancelLinkRequest = async (teacherId: string) => {
    setCancelingRequestId(teacherId);
    try {
      const response = await fetch('/api/link-teacher-cancel', {
        method: 'POST',
        headers: await getCachedAuthHeaders(),
        body: JSON.stringify({ teacherId, action: 'cancel' }),
      });

      const data = await response.json();

      if (!response.ok || data.error) {
        toast.error(data.error || t('common.unexpectedError'));
      } else {
        toast.success(t('common.success'));
        fetchLinkedTeachers();
      }
    } catch {
      toast.error(t('common.unexpectedError'));
    } finally {
      setCancelingRequestId(null);
    }
  };

  // -------------------------------------------------------
  // Dismiss rejected link request handler (uses server-side API)
  // -------------------------------------------------------
  const handleDismissRejectedLink = async (teacherId: string) => {
    setCancelingRequestId(teacherId);
    try {
      const response = await fetch('/api/link-teacher-cancel', {
        method: 'POST',
        headers: await getCachedAuthHeaders(),
        body: JSON.stringify({ teacherId, action: 'dismiss' }),
      });

      const data = await response.json();

      if (!response.ok || data.error) {
        toast.error(data.error || t('common.unexpectedError'));
      } else {
        toast.success(t('common.success'));
        fetchLinkedTeachers();
      }
    } catch {
      toast.error(t('common.unexpectedError'));
    } finally {
      setCancelingRequestId(null);
    }
  };

  // -------------------------------------------------------
  // Accept incoming teacher link request
  // -------------------------------------------------------
  const handleAcceptIncomingRequest = async (teacherId: string, notificationId: string) => {
    setProcessingIncomingId(teacherId);
    try {
      const response = await fetch('/api/link-student-approve', {
        method: 'POST',
        headers: await getCachedAuthHeaders(),
        body: JSON.stringify({ action: 'approve', teacherId, notificationId }),
      });

      const data = await response.json();

      if (!response.ok || data.error) {
        toast.error(data.error || t('common.unexpectedError'));
      } else {
        toast.success(data.message || t('student.acceptSuccess'));
        fetchIncomingLinkRequests();
        fetchLinkedTeachers();
        fetchQuizzes();
      }
    } catch {
      toast.error(t('common.unexpectedError'));
    } finally {
      setProcessingIncomingId(null);
    }
  };

  // -------------------------------------------------------
  // Reject incoming teacher link request
  // -------------------------------------------------------
  const handleRejectIncomingRequest = async (teacherId: string, notificationId: string) => {
    setProcessingIncomingId(teacherId);
    try {
      const response = await fetch('/api/link-student-approve', {
        method: 'POST',
        headers: await getCachedAuthHeaders(),
        body: JSON.stringify({ action: 'reject', teacherId, notificationId }),
      });

      const data = await response.json();

      if (!response.ok || data.error) {
        toast.error(data.error || t('common.unexpectedError'));
      } else {
        toast.success(data.message || t('common.success'));
        fetchIncomingLinkRequests();
        fetchLinkedTeachers();
      }
    } catch {
      toast.error(t('common.unexpectedError'));
    } finally {
      setProcessingIncomingId(null);
    }
  };

  // -------------------------------------------------------
  // Accept ALL incoming teacher link requests
  // -------------------------------------------------------
  const handleAcceptAllIncoming = async () => {
    setProcessingIncomingBulk(true);
    try {
      const response = await fetch('/api/link-student-approve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'approveAll' }),
      });

      const data = await response.json();

      if (!response.ok || data.error) {
        toast.error(data.error || t('common.unexpectedError'));
      } else {
        toast.success(data.message || t('student.acceptAllSuccess'));
        setConfirmIncomingAcceptAllOpen(false);
        fetchIncomingLinkRequests();
        fetchLinkedTeachers();
        fetchQuizzes();
      }
    } catch {
      toast.error(t('common.unexpectedError'));
    } finally {
      setProcessingIncomingBulk(false);
    }
  };

  // -------------------------------------------------------
  // Reject ALL incoming teacher link requests
  // -------------------------------------------------------
  const handleRejectAllIncoming = async () => {
    setProcessingIncomingBulk(true);
    try {
      const response = await fetch('/api/link-student-approve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'rejectAll' }),
      });

      const data = await response.json();

      if (!response.ok || data.error) {
        toast.error(data.error || t('common.unexpectedError'));
      } else {
        toast.success(data.message || t('student.rejectAllSuccess'));
        setConfirmIncomingRejectAllOpen(false);
        fetchIncomingLinkRequests();
        fetchLinkedTeachers();
      }
    } catch {
      toast.error(t('common.unexpectedError'));
    } finally {
      setProcessingIncomingBulk(false);
    }
  };

  // -------------------------------------------------------
  // Teacher detail click handler
  // -------------------------------------------------------
  const handleTeacherClick = async (teacher: UserProfile) => {
    setSelectedTeacher(teacher);
    setLoadingTeacherSubjects(true);
    try {
      // ── Fetch the student's already-selected subject IDs ──
      // (subjects the student is enrolled in OR has a pending order for)
      // Used to tag each course in the teacher dialog (enrolled / pending).
      const [enrollmentsRes, pendingOrdersRes] = await Promise.all([
        supabase
          .from('subject_students')
          .select('subject_id')
          .eq('student_id', profile.id)
          .neq('status', 'rejected'), // a refunded (closed) course is not "enrolled"
        supabase
          .from('orders')
          .select('subject_id, amount')
          .eq('student_id', profile.id)
          .eq('status', 'pending'),
      ]);

      // Show ALL of this teacher's courses (owned + co-taught), each tagged with the student's status:
      // enrolled, pending payment, or not subscribed. (Previously enrolled courses were hidden, so a
      // student subscribed to every course saw "no courses".)
      const stateMap: Record<string, 'enrolled' | 'pending'> = {};
      if (enrollmentsRes.data) {
        for (const e of enrollmentsRes.data as Array<{ subject_id: string }>) stateMap[e.subject_id] = 'enrolled';
      }
      // Pending wins over enrolled: a course waiting for payment is not a
      // subscription yet, and showing «مشترك» for it tells the student they
      // already own something they have not paid for.
      if (pendingOrdersRes.data) {
        for (const o of pendingOrdersRes.data as Array<{ subject_id: string; amount?: number | string | null }>) {
          // A zero-amount order owes nothing, so there is no payment to complete:
          // it must never turn the course into «استكمال الدفع».
          if (Number(o.amount ?? 0) > 0) stateMap[o.subject_id] = 'pending';
        }
      }

      // The card already carries this teacher's published courses from the API,
      // so the dialog shows the very same list (the browser query below is
      // blocked by RLS for a teacher the student is not linked to yet).
      const carried = (teacher as UserProfile & {
        courses?: Array<{ id: string; name: string; price: number; currency: string; code?: string | null; owned?: boolean; expired?: boolean }>;
      }).courses;
      if (carried && carried.length > 0) {
        for (const course of carried) {
          if (course.owned && stateMap[course.id] !== 'pending') stateMap[course.id] = 'enrolled';
        }
        setTeacherSubjectState(stateMap);
        setTeacherExpiredIds(new Set(carried.filter((c) => c.expired).map((c) => c.id)));
        setTeacherSubjects(carried.map((course) => ({
          id: course.id,
          name: course.name,
          price: course.price,
          currency: course.currency,
          description: null,
        })) as unknown as Subject[]);
        setLoadingTeacherSubjects(false);
        return;
      }

      const { data: owned, error } = await supabase
        .from('subjects')
        .select('*')
        .eq('teacher_id', teacher.id);

      if (error) {
        console.error('Error fetching teacher subjects:', error);
        setTeacherSubjects([]);
      } else {
        let all = (owned || []) as Subject[];
        try {
          const { data: co } = await supabase.from('subject_teachers').select('subject_id').eq('teacher_id', teacher.id);
          const extraIds = (co || []).map((r: { subject_id: string }) => r.subject_id).filter((id: string) => !all.some((s) => s.id === id));
          if (extraIds.length > 0) {
            const { data: extra } = await supabase.from('subjects').select('*').in('id', extraIds);
            all = [...all, ...((extra || []) as Subject[])];
          }
        } catch { /* co-teaching lookup is best effort */ }
        setTeacherSubjectState(stateMap);
        setTeacherSubjects(all);
      }
    } catch {
      setTeacherSubjects([]);
    } finally {
      setLoadingTeacherSubjects(false);
    }
  };

  // -------------------------------------------------------
  // Settings handlers
  // -------------------------------------------------------
  const handleUpdateProfile = async (updates: Partial<UserProfile>) => {
    return authUpdateProfile(updates);
  };

  const handleDeleteAccount = async () => {
    // Get the current session token for authorization
    const deleteAccountToken = await waitForSession(15000);
    if (!deleteAccountToken) {
      throw new Error(t('common.noActiveSession'));
    }

    // Call the server-side API to delete the account from the database
    const res = await fetch('/api/auth/delete-account', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${deleteAccountToken}`,
      },
    });

    const data = await res.json();
    if (!res.ok || !data.success) {
      throw new Error(data.error || t('student.deleteAccountFailed'));
    }

    // Sign out after successful deletion
    await authSignOut();
  };

  // -------------------------------------------------------
  // Computed: check which quizzes are completed
  // -------------------------------------------------------
  const completedQuizIds = new Set(scores.map((s) => s.quiz_id));

  // -------------------------------------------------------
  // Computed: average performance
  // -------------------------------------------------------
  // Uses the centralized analytics engine with the new
  // weighted model: Exam 35%, Attendance 20%, Compliance 15%, Quality 30%
  // (replaces legacy 40/30/30 formula)
  const avgPerformance = useMemo(() => {
    const metrics = computeAllMetrics({
      scores: scores.map(s => ({
        score: s.score,
        total: s.total,
        completed_at: s.completed_at,
        student_id: s.student_id,
      })),
      attendanceSessions: attendanceSessions.map(s => ({ id: s.id })),
      attendanceRecords: attendanceRecords.map(r => ({
        session_id: r.session_id,
        student_id: r.student_id,
        attendance_status: r.attendance_status,
      })),
      submissions: perfSubmissions.map(s => ({
        assignment_id: s.assignment_id,
        student_id: s.student_id,
        score: s.score ?? null,
        status: s.status,
        submitted_at: s.submitted_at,
      })),
      assignments: perfAssignments.map(a => ({
        id: a.id,
        max_score: a.max_score,
        due_date: a.due_date,
      })),
      studentId: profile.id,
    });
    return Number(metrics.overallPerformance.toFixed(2));
  }, [scores, attendanceSessions, attendanceRecords, perfSubmissions, perfAssignments, profile.id]);

  // The performance figure is a weighted mix, so its line is the same mix measured at each
  // of the last twelve month-ends. Scores and submissions are cut at each month-end; attendance
  // keeps the current record because this shape carries no dates for it.
  const performanceSeries = useMemo(() => {
    const now = new Date();
    const cuts: string[] = [];
    for (let i = 11; i >= 0; i -= 1) {
      cuts.push(new Date(now.getFullYear(), now.getMonth() - i + 1, 1).toISOString());
    }
    return cuts.map((cut) => {
      const metrics = computeAllMetrics({
        scores: scores
          .filter((s) => !s.completed_at || s.completed_at < cut)
          .map((s) => ({ score: s.score, total: s.total, completed_at: s.completed_at, student_id: s.student_id })),
        attendanceSessions: attendanceSessions.map((s) => ({ id: s.id })),
        attendanceRecords: attendanceRecords.map((r) => ({
          session_id: r.session_id,
          student_id: r.student_id,
          attendance_status: r.attendance_status,
        })),
        submissions: perfSubmissions
          .filter((s) => !s.submitted_at || s.submitted_at < cut)
          .map((s) => ({
            assignment_id: s.assignment_id,
            student_id: s.student_id,
            score: s.score ?? null,
            status: s.status,
            submitted_at: s.submitted_at,
          })),
        assignments: perfAssignments.map((a) => ({ id: a.id, max_score: a.max_score, due_date: a.due_date })),
        studentId: profile.id,
      });
      return Number(metrics.overallPerformance.toFixed(2));
    });
  }, [scores, attendanceSessions, attendanceRecords, perfSubmissions, perfAssignments, profile.id]);

  // -------------------------------------------------------
  // Render: Dashboard Section
  // -------------------------------------------------------
  const renderDashboard = () => (
    <motion.div variants={containerVariants} initial="hidden" animate="visible" className="space-y-6">
      {/* Header */}
      <motion.div variants={itemVariants}>
        <h2 className="text-2xl font-bold text-foreground">{t('student.dashboardTitle')}</h2>
        <p className="mt-1 text-xs text-muted-foreground">{t('student.dashboardPeriod')}</p>
      </motion.div>

      {/* Stats row */}
      <motion.div variants={itemVariants} className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-4">
        <StatCard
          icon={<FileText className="h-5 w-5" />}
          label={t('student.statSummaries')}
          value={summaries.length}
          primary
          sparkline={<Sparkline values={cumulativeByMonth(summaries.map((x) => x.created_at))} tone="invert" />}
        />
        <StatCard
          icon={<Folder className="h-5 w-5" />}
          label={t('student.statFiles')}
          value={fileCount}
          color="teal"
          sparkline={<Sparkline values={cumulativeByMonth(fileDates)} />}
        />
        <StatCard
          icon={<TrendingUp className="h-5 w-5" />}
          label={t('student.statAvgPerformance')}
          value={`${avgPerformance}%`}
          color="amber"
          sparkline={<Sparkline values={performanceSeries} />}
        />
      </motion.div>

      {/* Two columns: recent summaries & recent scores */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        {/* Latest Summaries */}
        <motion.div variants={itemVariants}>
          <div className="rounded-xl border bg-card shadow-sm overflow-hidden">
            <div className="flex items-center justify-between border-b p-4">
              <h3 className="font-semibold text-foreground flex items-center gap-2">
                <BookOpen className="h-4 w-4 text-sky-700 dark:text-foreground" />
                {t('student.latestSummaries')}
              </h3>
              <button
                onClick={() => setActiveSection('summaries')}
                className="text-xs text-sky-700 dark:text-foreground hover:text-sky-800 font-medium flex items-center gap-1 dark:hover:text-foreground"
              >
                {t('common.viewAll')}
                <ChevronLeft className="h-3 w-3" />
              </button>
            </div>
            <div className="max-h-80 overflow-y-auto custom-scrollbar">
              {/* Pending summaries banner */}
              {pendingSummaries.length > 0 && (
                <div className="p-3 border-b bg-sky-50/50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm">
                  {pendingSummaries.map(ps => (
                    <div key={ps.id} className="flex items-center gap-2 text-xs text-sky-800 dark:text-foreground py-1">
                      {ps.status !== 'cancelled' ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <XCircle className="h-3.5 w-3.5 text-rose-400" />
                      )}
                      <span className="font-medium">{ps.title}</span>
                      <span className="text-sky-600/70 dark:text-foreground">
                        {ps.status === 'extracting' && (ps.mode === 'transcribe' ? t('student.extractingTextTranscribe') : t('student.extractingText'))}
                        {ps.status === 'summarizing' && t('student.generatingSummaryStatus')}
                        {ps.status === 'saving' && t('student.savingProgress')}
                        {ps.status === 'cancelled' && t('student.cancelledStatus')}
                      </span>
                      {ps.status !== 'cancelled' && ps.status !== 'saving' && (
                        <button
                          onClick={() => cancelPendingSummary(ps.id)}
                          className="ms-auto flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-rose-600 dark:text-rose-300 hover:bg-rose-50 transition-colors dark:hover:bg-rose-500/15"
                        >
                          <XCircle className="h-3 w-3" />
                          {t('common.cancel')}
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
              {summaries.length === 0 && pendingSummaries.length === 0 ? (
                <div className="p-6 text-center text-muted-foreground text-sm">
                  {t('student.noSummariesYet')}
                </div>
              ) : (
                <div className="divide-y">
                  {summaries.slice(0, 5).map((summary) => (
                    <motion.button
                      key={summary.id}
                      whileHover={{ backgroundColor: 'rgba(0,0,0,0.02)' }}
                      onClick={() => setViewingSummaryId(summary.id)}
                      className="flex w-full items-start gap-3 p-4 text-end transition-colors"
                    >
                      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-sky-100 dark:bg-white/15 dark:border dark:border-border">
                        <FileText className="h-4 w-4 text-sky-700 dark:text-foreground" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <p className="text-sm font-medium text-foreground truncate">{summary.title}</p>
                          {(() => {
                            const quizResult = getScoreForSummary(summary.id);
                            if (!quizResult) return null;
                            const colorClass = quizResult.percentage >= 80
                              ? 'bg-emerald-100 text-emerald-700 dark:bg-white/10 dark:text-foreground'
                              : quizResult.percentage >= 60
                                ? 'bg-amber-100 text-amber-700 dark:bg-white/10 dark:text-foreground'
                                : 'bg-rose-100 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300';
                            return (
                              <span className={`shrink-0 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold ${colorClass}`}>
                                <Award className="h-2.5 w-2.5" />
                                {quizResult.percentage}%
                              </span>
                            );
                          })()}
                        </div>
                        <p className="text-xs text-muted-foreground mt-1 line-clamp-1">
                          {summary.summary_content?.slice(0, 80) || summary.original_content?.slice(0, 80) || ''}...
                        </p>
                        <p className="text-xs text-muted-foreground/60 mt-1">{formatDate(summary.created_at, locale)}</p>
                      </div>
                    </motion.button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </motion.div>

        {/* Latest Results */}
        <motion.div variants={itemVariants}>
          <div className="rounded-xl border bg-card shadow-sm overflow-hidden">
            <div className="flex items-center justify-between border-b p-4">
              <h3 className="font-semibold text-foreground flex items-center gap-2">
                <Award className="h-4 w-4 text-amber-600 dark:text-foreground" />
                {t('student.latestResults')}
              </h3>
            </div>
            <div className="max-h-80 overflow-y-auto custom-scrollbar">
              {scores.length === 0 ? (
                <div className="p-6 text-center text-muted-foreground text-sm">
                  {t('student.noResultsYet')}
                </div>
              ) : (
                <div className="divide-y">
                  {scores.slice(0, 5).map((score) => {
                    const pct = scorePercentage(score.score, score.total);
                    const pctColor =
                      pct >= 80
                        ? 'text-teal-700 dark:text-foreground bg-teal-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm'
                        : pct >= 60
                          ? 'text-amber-700 dark:text-foreground bg-amber-100 dark:bg-white/10'
                          : 'text-rose-700 dark:text-rose-300 bg-rose-100 dark:bg-rose-500/15';
                    return (
                      <div key={score.id} className="flex items-center gap-3 p-4">
                        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-amber-50 dark:bg-white/15 dark:border dark:border-border">
                          <Award className="h-4 w-4 text-amber-600 dark:text-foreground" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-medium text-foreground truncate">{score.quiz_title}</p>
                          <p className="text-xs text-muted-foreground mt-1">
                            {score.score} / {score.total}
                          </p>
                        </div>
                        <span className={`shrink-0 rounded-full px-3 py-1 text-xs font-bold ${pctColor}`}>
                          {pct}%
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </motion.div>
      </div>
    </motion.div>
  );

  // -------------------------------------------------------
  // Render: Summaries Section
  // -------------------------------------------------------
  const renderSummaries = () => (
    <motion.div variants={containerVariants} initial="hidden" animate="visible" className="space-y-6">
      {/* Header */}
      <motion.div variants={itemVariants} className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-foreground">{t('student.summariesTitle')}</h2>
          <p className="text-muted-foreground mt-1">{t('student.summariesDesc')}</p>
        </div>
        <button
          onClick={() => setNewSummaryOpen(true)}
          className="flex items-center gap-2 rounded-lg bg-sky-700 px-4 py-2.5 text-sm font-medium text-white shadow-sm transition-colors hover:bg-sky-800 dark:bg-sky-700 dark:text-white"
        >
          <Plus className="h-4 w-4" />
          {t('student.newSummary')}
        </button>
      </motion.div>

      {/* Pending summaries progress */}
      {pendingSummaries.length > 0 && (
        <motion.div variants={itemVariants} className="rounded-xl border border-sky-200 dark:border-border bg-sky-50/50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm p-4">
          <div className="flex items-center gap-2 mb-2">
            <Loader2 className="h-4 w-4 animate-spin text-sky-700 dark:text-white" />
            <span className="text-sm font-medium text-sky-800 dark:text-white">
              {t('student.creatingCount', { count: pendingSummaries.length })}
            </span>
          </div>
          {pendingSummaries.map(ps => (
            <div key={ps.id} className="flex items-center gap-2 text-xs text-sky-800 dark:text-white py-1 ms-6">
              <span className="font-medium">{ps.title}</span>
              <span className="text-sky-600/70 dark:text-white">
                {ps.status === 'extracting' && (ps.mode === 'transcribe' ? t('student.extractingTextTranscribe') : t('student.extractingText'))}
                {ps.status === 'summarizing' && t('student.generatingSummaryStatus')}
                {ps.status === 'saving' && t('student.savingProgress')}
                {ps.status === 'cancelled' && t('student.cancelledStatus')}
              </span>
              {ps.status !== 'cancelled' && ps.status !== 'saving' && (
                <button
                  onClick={() => cancelPendingSummary(ps.id)}
                  className="ms-auto flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-rose-600 dark:text-rose-300 hover:bg-rose-50 transition-colors dark:hover:bg-rose-500/15"
                  title={t('common.cancel')}
                >
                  <XCircle className="h-3 w-3" />
                  {t('common.cancel')}
                </button>
              )}
            </div>
          ))}
        </motion.div>
      )}

      {/* Summaries grid */}
      {summaries.length === 0 && pendingSummaries.length === 0 ? (
        <motion.div
          variants={itemVariants}
          className="flex flex-col items-center justify-center rounded-xl border border-dashed border-sky-300 dark:border-border bg-sky-50/30 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm py-16"
        >
          <div className="flex h-16 w-16 items-center justify-center rounded-full bg-sky-100 dark:bg-white/15 mb-4">
            <FileText className="h-8 w-8 text-sky-700 dark:text-white" />
          </div>
          <p className="text-lg font-semibold text-foreground mb-1 text-center">{t('student.noSummaries')}</p>
          <p className="text-sm text-muted-foreground mb-4 text-center">{t('student.createFirstSummary')}</p>
          <button
            onClick={() => setNewSummaryOpen(true)}
            className="flex items-center gap-2 rounded-lg bg-sky-700 px-4 py-2 text-sm font-medium text-white shadow-sm hover:bg-sky-800 dark:bg-sky-700 dark:text-white"
          >
            <Plus className="h-4 w-4" />
            {t('student.createSummaryBtn')}
          </button>
        </motion.div>
      ) : (
        <motion.div variants={containerVariants} className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {summaries.map((summary) => (
            <motion.div key={summary.id} variants={itemVariants} {...cardHover}>
              <div className="group relative rounded-xl border bg-card p-5 shadow-sm hover:shadow-md transition-shadow">
                {/* Options dropdown — positioned at end (right in LTR, left in RTL) */}
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button
                      onClick={(e) => e.stopPropagation()}
                      disabled={deletingSummaryId === summary.id}
                      className="absolute top-3 end-3 flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
                    >
                      {deletingSummaryId === summary.id ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <MoreVertical className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align={direction === 'rtl' ? 'start' : 'end'}>
                    <DropdownMenuItem
                      onClick={(e) => {
                        e.stopPropagation();
                        setRenameSummaryId(summary.id);
                        setRenameTitleValue(summary.title);
                      }}
                    >
                      <Pencil className="h-4 w-4 me-2" />
                      {t('summary.renameSummary')}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onClick={(e) => {
                        e.stopPropagation();
                        setQuizConfigSummaryId(summary.id);
                        setQuizConfigSummaryTitle(summary.title);
                        setQuizConfigTypes({ mcq: 2, boolean: 2, completion: 2, matching: 2 });
                        setQuizShowResults(true);
                        setQuizConfigOpen(true);
                      }}
                    >
                      <ClipboardList className="h-4 w-4 me-2" />
                      {t('student.createQuiz')}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onClick={(e) => {
                        e.stopPropagation();
                        setConfirmDeleteSummaryId(summary.id);
                      }}
                      className="text-rose-600 focus:text-rose-600 focus:bg-rose-50 dark:focus:bg-rose-900/20 dark:text-rose-300 dark:focus:text-rose-300"
                    >
                      <Trash2 className="h-4 w-4 me-2" />
                      {t('common.delete')}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>

                <button
                  onClick={() => setViewingSummaryId(summary.id)}
                  className="w-full text-end"
                >
                  <div className="flex items-center gap-3 mb-3">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-sky-100 dark:bg-white/15 transition-transform group-hover:scale-110">
                      <FileText className="h-5 w-5 text-sky-700 dark:text-white" />
                    </div>
                    <h3 className="font-semibold text-foreground truncate">{summary.title}</h3>
                  </div>
                  <p className="text-sm text-muted-foreground line-clamp-2 mb-3">
                    {summary.summary_content?.slice(0, 120) || summary.original_content?.slice(0, 120) || ''}...
                  </p>
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-xs text-muted-foreground/70">
                      <Calendar className="h-3 w-3" />
                      {formatDate(summary.created_at, locale)}
                    </div>
                    {(() => {
                      const quizResult = getScoreForSummary(summary.id);
                      if (!quizResult) return null;
                      const colorClass = quizResult.percentage >= 80
                        ? 'bg-emerald-100 text-emerald-700 dark:bg-sky-700 dark:text-white'
                        : quizResult.percentage >= 60
                          ? 'bg-amber-100 text-amber-700 dark:bg-sky-700 dark:text-white'
                          : 'bg-rose-100 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300';
                      return (
                        <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-bold ${colorClass}`}>
                          <Award className="h-3 w-3" />
                          {quizResult.percentage}%
                        </span>
                      );
                    })()}
                  </div>
                </button>
              </div>
            </motion.div>
          ))}
        </motion.div>
      )}

      {/* Quiz Config Modal */}
      <AnimatePresence>
        {quizConfigOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, pointerEvents: 'none' as const }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4"
            onClick={() => { if (!creatingQuizFromSummary) setQuizConfigOpen(false); }}
          >
            <motion.div
              initial={{ scale: 0.95, opacity: 0, y: 10 }}
              animate={{ scale: 1, opacity: 1, y: 0 }}
              exit={{ scale: 0.95, opacity: 0, y: 10, pointerEvents: 'none' as const }}
              transition={{ type: 'spring', stiffness: 400, damping: 30 }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-md max-h-[90vh] rounded-2xl border bg-background shadow-xl overflow-y-auto"
              dir={direction}
            >
              {/* Modal header — sticky so close button stays visible while scrolling */}
              <div className="flex items-center justify-between border-b p-5 sticky top-0 bg-background z-10">
                <h3 className="text-lg font-bold text-foreground flex items-center gap-2">
                  <ClipboardList className="h-5 w-5 text-teal-600 dark:text-foreground" />
                  {t('student.createQuiz')}
                </h3>
                <button
                  onClick={() => { if (!creatingQuizFromSummary) setQuizConfigOpen(false); }}
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground transition-colors touch-manipulation"
                  aria-label={t('common.close')}
                  disabled={creatingQuizFromSummary}
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {/* Modal body */}
              <div className="p-5 space-y-5">
                {/* Summary title */}
                <div className="rounded-lg bg-teal-50/70 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm border border-teal-100 p-3 dark:border-border">
                  <p className="text-xs text-teal-600 dark:text-foreground mb-1">{t('student.summaryLabel')}</p>
                  <p className="text-sm font-medium text-teal-800 dark:text-foreground truncate">{quizConfigSummaryTitle}</p>
                </div>

                {/* v136: Difficulty strategy (level / mix / content scope) */}
                <DifficultySelector
                  difficulty={quizDifficulty}
                  onDifficultyChange={setQuizDifficulty}
                  mixCounts={quizMixCounts}
                  onMixCountsChange={setQuizMixCounts}
                  contentScope={quizContentScope}
                  onContentScopeChange={setQuizContentScope}
                  disabled={creatingQuizFromSummary}
                />

                {/* v136-fix: question types & counts stay visible in EVERY difficulty mode, including mixed (they define the quiz total) */}
                <div className="space-y-3">
                  <label className="text-sm font-medium text-foreground">{t('summary.questionTypesAndCount')}</label>
                  {([
                    { key: 'mcq' as const, label: t('summary.multipleChoice'), icon: <ListChecks className="h-4 w-4" /> },
                    { key: 'boolean' as const, label: t('summary.trueFalse'), icon: <CheckCircle2 className="h-4 w-4" /> },
                    { key: 'completion' as const, label: t('summary.fillBlank'), icon: <Type className="h-4 w-4" /> },
                    { key: 'matching' as const, label: t('summary.matching'), icon: <Link2 className="h-4 w-4" /> },
                  ]).map((qt) => (
                    <div key={qt.key} className="flex items-center justify-between gap-3 rounded-lg border bg-card p-3">
                      <div className="flex items-center gap-2 text-sm font-medium text-foreground">
                        {qt.icon}
                        {qt.label}
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          onClick={() => setQuizConfigTypes(prev => ({ ...prev, [qt.key]: Math.max(0, prev[qt.key] - 1) }))}
                          className="flex h-7 w-7 items-center justify-center rounded-md border text-muted-foreground hover:bg-muted transition-colors"
                        >
                          -
                        </button>
                        <span className="w-8 text-center text-sm font-bold text-foreground">{quizConfigTypes[qt.key]}</span>
                        <button
                          onClick={() => setQuizConfigTypes(prev => ({ ...prev, [qt.key]: Math.min(10, prev[qt.key] + 1) }))}
                          className="flex h-7 w-7 items-center justify-center rounded-md border text-muted-foreground hover:bg-muted transition-colors"
                        >
                          +
                        </button>
                      </div>
                    </div>
                  ))}
                </div>

                {/* v135e: Quiz settings — single toggle menu (show results / retake / shuffle) */}
                <div className="space-y-2">
                  <label className="text-sm font-medium text-foreground">{t('summary.additionalSettings')}</label>
                  <div className="flex items-center justify-between rounded-lg border bg-card p-3">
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
                  <div className="flex items-center justify-between rounded-lg border bg-card p-3">
                    <span className="text-sm font-medium text-foreground">{t('summary.allowRetake')}</span>
                    <Switch
                      checked={quizAllowRetake}
                      onCheckedChange={setQuizAllowRetake}
                      className="data-[state=checked]:bg-teal-600"
                    />
                  </div>
                  <div className="flex items-center justify-between rounded-lg border bg-card p-3">
                    <span className="text-sm font-medium text-foreground">{t('summary.shuffleQuestions')}</span>
                    <Switch
                      checked={quizShuffleQuestions}
                      onCheckedChange={setQuizShuffleQuestions}
                      className="data-[state=checked]:bg-teal-600"
                    />
                  </div>
                </div>

                {/* Create button */}
                <button
                  onClick={handleCreateQuizFromSummary}
                  disabled={creatingQuizFromSummary || (quizDifficulty === 'mixed'
                    ? mixTotal(quizMixCounts) === 0
                    : (quizConfigTypes.mcq + quizConfigTypes.boolean + quizConfigTypes.completion + quizConfigTypes.matching === 0))}
                  className="w-full flex items-center justify-center gap-2 rounded-lg bg-teal-600 px-4 py-2.5 text-sm font-medium text-white shadow-sm hover:bg-teal-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors dark:bg-teal-600 dark:text-white"
                >
                  {creatingQuizFromSummary ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      {t('common.creating')}...
                    </>
                  ) : (
                    <>
                      <ClipboardList className="h-4 w-4" />
                      {t('summary.createQuiz')}
                    </>
                  )}
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* New Summary Modal */}
      <AnimatePresence>
        {newSummaryOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, pointerEvents: 'none' as const }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4"
            onClick={() => setNewSummaryOpen(false)}
          >
            <motion.div
              initial={{ scale: 0.95, opacity: 0, y: 10 }}
              animate={{ scale: 1, opacity: 1, y: 0 }}
              exit={{ scale: 0.95, opacity: 0, y: 10, pointerEvents: 'none' as const }}
              transition={{ type: 'spring', stiffness: 400, damping: 30 }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-lg rounded-2xl border bg-background shadow-xl"
              dir={direction}
            >
              {/* Modal header */}
              <div className="flex items-center justify-between border-b p-5">
                <h3 className="text-lg font-bold text-foreground flex items-center gap-2">
                  <FileText className="h-5 w-5 text-sky-700 dark:text-foreground" />
                  {t('student.newSummary')}
                </h3>
                <button
                  onClick={() => setNewSummaryOpen(false)}
                  className="flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted transition-colors"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {/* Modal body */}
              <div className="p-5 space-y-4">
                {/* Title */}
                <div>
                  <label className="text-sm font-medium text-foreground mb-1.5 block">{t('student.summaryTitleLabel')}</label>
                  <input
                    type="text"
                    value={summaryTitle}
                    onChange={(e) => setSummaryTitle(e.target.value)}
                    placeholder={t('student.summaryTitlePlaceholder')}
                    className="w-full rounded-lg border bg-background px-3 py-2.5 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-sky-500/30 focus:border-sky-500 transition-colors"
                    dir={direction}
                  />
                </div>

                {/* Input mode toggle */}
                <div>
                  <label className="text-sm font-medium text-foreground mb-1.5 block">{t('student.inputMethod')}</label>
                  <div className="flex gap-2 flex-wrap">
                    <button
                      onClick={() => setSummaryInputMode('text')}

                      className={`flex items-center gap-2 rounded-lg border px-4 py-2.5 text-sm font-medium transition-all ${
                        summaryInputMode === 'text'
                          ? 'border-sky-500 bg-sky-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-sky-700 dark:text-foreground'
                          : 'border-border text-muted-foreground hover:bg-muted/50'
                      }`}
                    >
                      <Type className="h-4 w-4" />
                      {t('student.pasteText')}
                    </button>
                    {/* File upload mode - available on all devices */}
                    <button
                      onClick={() => setSummaryInputMode('file')}

                      className={`flex items-center gap-2 rounded-lg border px-4 py-2.5 text-sm font-medium transition-all ${
                        summaryInputMode === 'file'
                          ? 'border-sky-500 bg-sky-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-sky-700 dark:text-foreground'
                          : 'border-border text-muted-foreground hover:bg-muted/50'
                      }`}
                    >
                      <Upload className="h-4 w-4" />
                      {t('student.uploadFileSummarize')}
                    </button>
                    {/* Transcribe mode - now available on mobile too */}
                    <button
                      onClick={() => setSummaryInputMode('transcribe')}

                      className={`flex items-center gap-2 rounded-lg border px-4 py-2.5 text-sm font-medium transition-all ${
                        summaryInputMode === 'transcribe'
                          ? 'border-teal-500 bg-teal-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-teal-700 dark:text-foreground'
                          : 'border-border text-muted-foreground hover:bg-muted/50'
                      }`}
                    >
                      <BookOpen className="h-4 w-4" />
                      {t('student.transcribeOnly')}
                    </button>
                    {/* Existing files mode - now available on mobile too */}
                    <button
                      onClick={() => {
                        setSummaryInputMode('existing');
                        // Fetch user's document files
                        if (existingFiles.length === 0) {
                          setLoadingExistingFiles(true);
                          supabase
                            .from('user_files')
                            .select('*')
                            .eq('user_id', profile.id)
                            .order('created_at', { ascending: false })
                            .then(({ data, error }) => {
                              if (!error && data) {
                                // Filter to only supported document files (PDF, Word, PowerPoint, text)
                                const docFiles = (data as UserFile[]).filter(f =>
                                  /\.(pdf|docx?|pptx|txt|md|csv)$/i.test(f.file_name)
                                );
                                setExistingFiles(docFiles);
                              }
                              setLoadingExistingFiles(false);
                            });
                        }
                      }}

                      className={`flex items-center gap-2 rounded-lg border px-4 py-2.5 text-sm font-medium transition-all ${
                        summaryInputMode === 'existing'
                          ? 'border-sky-500 bg-sky-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-sky-700 dark:text-foreground'
                          : 'border-border text-muted-foreground hover:bg-muted/50'
                      }`}
                    >
                      <FolderOpen className="h-4 w-4" />
                      {t('student.myFiles')}
                    </button>
                  </div>
                  {summaryInputMode === 'transcribe' && (
                    <p className="text-xs text-teal-600/80 dark:text-foreground mt-2">
                      {t('student.transcribeOnlyDesc')}
                    </p>
                  )}
                  {summaryInputMode === 'existing' && (
                    <div className="mt-2 space-y-2">
                      <p className="text-xs text-sky-600/80 dark:text-foreground">
                        {t('student.chooseFromMyFiles')}
                      </p>
                      {/* Sub-toggle: Summarize vs Transcribe */}
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setExistingFileTranscribe(false)}
                          className={`flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium transition-all ${
                            !existingFileTranscribe
                              ? 'border-sky-500 bg-sky-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-sky-700 dark:text-foreground'
                              : 'border-border text-muted-foreground hover:bg-muted/50'
                          }`}
                        >
                          <CheckCircle2 className="h-3 w-3" />
                          {t('student.aiSummarize')}
                        </button>
                        <button
                          type="button"
                          onClick={() => setExistingFileTranscribe(true)}
                          className={`flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium transition-all ${
                            existingFileTranscribe
                              ? 'border-teal-500 bg-teal-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-teal-700 dark:text-foreground'
                              : 'border-border text-muted-foreground hover:bg-muted/50'
                          }`}
                        >
                          <BookOpen className="h-3 w-3" />
                          {t('student.transcribeTextOnly')}
                        </button>
                      </div>
                      {existingFileTranscribe && (
                        <p className="text-xs text-teal-600/70 dark:text-foreground">
                          {t('student.transcribeFileHint')}
                        </p>
                      )}
                    </div>
                  )}
                </div>

                {/* Text input */}
                {summaryInputMode === 'text' && (
                  <div>
                    <label className="text-sm font-medium text-foreground mb-1.5 block">
                      {t('student.contentLabel')}
                    </label>
                    <textarea
                      value={summaryText}
                      onChange={(e) => setSummaryText(e.target.value)}
                      placeholder={t('student.contentPlaceholder')}
                      rows={6}
                      className="w-full rounded-lg border bg-background px-3 py-2.5 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-sky-500/30 focus:border-sky-500 transition-colors resize-none"
  
                      dir={direction}
                    />
                  </div>
                )}

                {/* File upload - shown for both 'file' and 'transcribe' modes */}
                {(summaryInputMode === 'file' || summaryInputMode === 'transcribe') && (
                  <div>
                    <label className="text-sm font-medium text-foreground mb-1.5 block">
                      {t('student.pdfOrWordLabel')}
                    </label>
                    <p className="text-xs text-muted-foreground/70 mb-2">
                      {summaryInputMode === 'transcribe'
                        ? t('student.transcribeFileHint')
                        : t('student.extractAndSummarizeHint')
                      }
                    </p>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".pdf,.docx,.doc,.pptx,.txt,.md,.csv"
                      onChange={handleSummaryFileChange}
                      className="hidden"

                    />
                    <button
                      onClick={() => fileInputRef.current?.click()}

                      className={`flex w-full flex-col items-center gap-2 rounded-lg border-2 border-dashed p-6 transition-colors ${
                        summaryInputMode === 'transcribe'
                          ? 'border-teal-300 bg-teal-50/30 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm hover:border-teal-400 hover:bg-teal-50/50'
                          : 'border-sky-300 dark:border-border bg-sky-50/30 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm hover:border-sky-400 hover:bg-sky-50/50'
                      }`}
                    >
                      {summaryFile ? (
                        <>
                          <FileUp className={`h-8 w-8 ${summaryInputMode === 'transcribe' ? 'text-teal-600 dark:text-foreground' : 'text-sky-700 dark:text-foreground'}`} />
                          <span className={`text-sm font-medium ${summaryInputMode === 'transcribe' ? 'text-teal-700 dark:text-foreground' : 'text-sky-800 dark:text-foreground'}`}>{summaryFile.name}</span>
                          <span className="text-xs text-muted-foreground">
                            {(summaryFile.size / 1024 / 1024).toFixed(2)} MB
                          </span>
                        </>
                      ) : (
                        <>
                          <Upload className={`h-8 w-8 ${summaryInputMode === 'transcribe' ? 'text-teal-400' : 'text-sky-400'}`} />
                          <span className="text-sm text-muted-foreground">{t('student.clickToChooseFile')}</span>
                          <span className="text-xs text-muted-foreground/60">{t('student.maxFileSize', { size: '10 MB' })}</span>
                        </>
                      )}
                    </button>
                  </div>
                )}

                {/* Existing files selection - shown for 'existing' mode */}
                {summaryInputMode === 'existing' && (
                  <div>
                    <label className="text-sm font-medium text-foreground mb-1.5 block">
                      {t('student.chooseFileFromMy')}
                    </label>
                    {loadingExistingFiles ? (
                      <div className="flex items-center justify-center py-8 gap-2">
                        <Loader2 className="h-5 w-5 animate-spin text-sky-600 dark:text-foreground" />
                        <span className="text-sm text-muted-foreground">{t('student.loadingFiles')}</span>
                      </div>
                    ) : existingFiles.length === 0 ? (
                      <div className="flex flex-col items-center justify-center py-8 gap-2 rounded-lg border-2 border-dashed border-sky-300 dark:border-border bg-sky-50/30 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm">
                        <FolderOpen className="h-8 w-8 text-sky-400" />
                        <span className="text-sm text-muted-foreground">{t('student.noDocFiles')}</span>
                        <span className="text-xs text-muted-foreground/60">{t('student.uploadFromFiles')}</span>
                      </div>
                    ) : (
                      <div className="max-h-64 overflow-y-auto custom-scrollbar space-y-2">
                        {existingFiles.map((file) => {
                          const isPdf = /\.pdf$/i.test(file.file_name);
                          const isDocx = /\.docx?$/i.test(file.file_name);
                          return (
                            <button
                              key={file.id}
                              onClick={() => setSelectedExistingFile(file)}
                              className={`flex items-center gap-3 w-full rounded-lg border p-3 text-end transition-all ${
                                selectedExistingFile?.id === file.id
                                  ? 'border-sky-500 bg-sky-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm'
                                  : 'border-border hover:bg-muted/50'
                              }`}
                            >
                              <div className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${
                                isPdf ? 'bg-rose-100 dark:bg-rose-500/15' : 'bg-blue-100 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm'
                              }`}>
                                {isPdf ? (
                                  <FileText className="h-4 w-4 text-rose-600 dark:text-rose-300" />
                                ) : (
                                  <File className="h-4 w-4 text-blue-600 dark:text-foreground" />
                                )}
                              </div>
                              <div className="min-w-0 flex-1">
                                <p className="text-sm font-medium text-foreground truncate">{file.file_name}</p>
                                <div className="flex items-center gap-2 mt-0.5 text-xs text-muted-foreground">
                                  <span>{isPdf ? 'PDF' : isDocx ? 'Word' : t('student.document')}</span>
                                  <span className="text-muted-foreground/40">•</span>
                                  <span>{(file.file_size / 1024).toFixed(0)} KB</span>
                                  <span className="text-muted-foreground/40">•</span>
                                  <span>{formatDate(file.created_at, locale)}</span>
                                </div>
                              </div>
                              {selectedExistingFile?.id === file.id && (
                                <CheckCircle2 className="h-4 w-4 text-sky-600 dark:text-foreground shrink-0" />
                              )}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}

                {/* Processing indicator - removed, processing happens in background */}
              </div>


              {/* Modal footer */}
              <div className="flex items-center gap-3 border-t p-5">
                <button
                  onClick={handleCreateSummary}
                  disabled={creatingSummary || (summaryInputMode === 'existing' && !selectedExistingFile)}
                  className={`flex items-center gap-2 rounded-lg px-5 py-2.5 text-sm font-medium text-white shadow-sm transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
                    summaryInputMode === 'transcribe' ? 'bg-teal-600 hover:bg-teal-700 dark:bg-teal-600' :
                    summaryInputMode === 'existing' ? (existingFileTranscribe ? 'bg-teal-600 hover:bg-teal-700 dark:bg-teal-600' : 'bg-sky-600 hover:bg-sky-700 dark:bg-teal-600') :
                    'bg-sky-700 hover:bg-sky-800 dark:bg-teal-600'
                  }`}
                >
                  <>
                    {summaryInputMode === 'transcribe' ? <BookOpen className="h-4 w-4" /> :
                     summaryInputMode === 'existing' ? (existingFileTranscribe ? <BookOpen className="h-4 w-4" /> : <FolderOpen className="h-4 w-4" />) :
                     <CheckCircle2 className="h-4 w-4" />}
                    {summaryInputMode === 'transcribe' ? t('student.transcribeTextBtn') :
                     summaryInputMode === 'existing' ? (existingFileTranscribe ? t('student.transcribeTextBtn') : t('student.summarizeFileBtn')) :
                     t('student.createSummaryBtnLong')}
                  </>
                </button>
                <button
                  onClick={() => {
                    setNewSummaryOpen(false);
                  }}
                  className="rounded-lg border px-4 py-2.5 text-sm font-medium text-muted-foreground transition-colors hover:bg-muted"
                >
                  {t('common.cancel')}
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.div>
  );

  // -------------------------------------------------------
  // Render: Quizzes Section
  // -------------------------------------------------------
  const renderQuizzes = () => (
    <motion.div variants={containerVariants} initial="hidden" animate="visible" className="space-y-6">
      {/* Header */}
      <motion.div variants={itemVariants}>
        <h2 className="text-xl sm:text-2xl font-bold text-foreground">{t('student.quizzesTitle')}</h2>
        <p className="text-muted-foreground mt-1 text-sm sm:text-base">{t('student.quizzesDesc')}</p>
      </motion.div>

      {/* Quizzes grid */}
      {quizzes.length === 0 ? (
        <motion.div
          variants={itemVariants}
          className="flex flex-col items-center justify-center rounded-xl border border-dashed border-teal-300 bg-teal-50/30 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm py-16 dark:border-border"
        >
          <div className="flex h-16 w-16 items-center justify-center rounded-full bg-teal-100 dark:bg-white/15 dark:border dark:border-border mb-4">
            <ClipboardList className="h-8 w-8 text-teal-600 dark:text-foreground" />
          </div>
          <p className="text-lg font-semibold text-foreground mb-1">{t('student.noQuizzes')}</p>
          <p className="text-sm text-muted-foreground mb-4">
            {t('student.createSummaryForQuiz')}
          </p>
          <button
            onClick={() => setActiveSection('summaries')}
            className="flex items-center gap-2 rounded-lg bg-teal-600 px-4 py-2 text-sm font-medium text-white shadow-sm hover:bg-teal-700 dark:bg-teal-600 dark:text-white"
          >
            <FileText className="h-4 w-4" />
            {t('student.createSummaryBtn')}
          </button>
        </motion.div>
      ) : (
        (() => {
          // Separate quizzes: scheduled, active vs finished (time-based + completion-based)
          // - Scheduled: start time is in the future (hasn't started yet)
          // - Active: currently within the quiz time window and (not completed OR retakeable)
          // - Finished: end time has passed OR student completed it and retake not allowed
          const scheduledQuizzes = quizzes.filter(q => {
            if (isQuizTimeExpired(q)) return false;
            if (!q.scheduled_date) return false;
            const startTime = parseLocalDateTime(q.scheduled_date, q.scheduled_time || '00:00');
            return startTime !== null && startTime > new Date();
          });
          const activeQuizzes = quizzes.filter(q => {
            const timeExpired = isQuizTimeExpired(q);
            if (timeExpired) return false; // time expired → finished
            // If scheduled in the future → not active
            if (q.scheduled_date) {
              const startTime = parseLocalDateTime(q.scheduled_date, q.scheduled_time || '00:00');
              if (startTime !== null && startTime > new Date()) return false;
            }
            const completed = completedQuizIds.has(q.id);
            return !completed || q.allow_retake !== false;
          });
          const finishedQuizzes = quizzes.filter(q => {
            const timeExpired = isQuizTimeExpired(q);
            if (timeExpired) return true; // time expired → finished
            const completed = completedQuizIds.has(q.id);
            return completed && q.allow_retake === false;
          });

          return (
            <>
              {/* Active quizzes */}
              {activeQuizzes.length > 0 && (
                <motion.div variants={containerVariants} className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {activeQuizzes.map((quiz) => {
                    const isCompleted = completedQuizIds.has(quiz.id) || justCompletedQuizIds.has(quiz.id);
                    const score = scores.find((s) => s.quiz_id === quiz.id);
                    const pct = score ? scorePercentage(score.score, score.total) : null;

                    return (
                      <motion.div key={quiz.id} variants={itemVariants} {...cardHover}>
                        <div className="group rounded-xl border bg-card p-5 shadow-sm hover:shadow-md transition-shadow relative">
                          {/* Completed badge */}
                          {isCompleted && (
                            <span className="absolute top-3 start-3 flex items-center gap-1 rounded-full bg-teal-100 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm px-2 py-0.5 text-[10px] font-bold text-teal-700 dark:text-foreground">
                              <CheckCircle2 className="h-3 w-3" />
                              {t('common.completed')}
                            </span>
                          )}
                          <div className="flex items-start gap-3">
                            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-teal-100 dark:bg-white/15 dark:border dark:border-border transition-transform group-hover:scale-110">
                              <ClipboardList className="h-5 w-5 text-teal-600 dark:text-foreground" />
                            </div>
                            <div className="min-w-0 flex-1">
                              <h3 className="font-semibold text-foreground truncate">{quiz.title}</h3>
                              <div className="flex items-center gap-3 mt-2 text-xs text-muted-foreground">
                                <span className="flex items-center gap-1">
                                  <Hash className="h-3 w-3" />
                                  {quiz.questions?.length || 0} {t('common.questions')}
                                </span>
                                {quiz.duration && (
                                  <span className="flex items-center gap-1">
                                    <Calendar className="h-3 w-3" />
                                    {quiz.duration} {t('common.minutes')}
                                  </span>
                                )}
                              </div>
                            </div>

                            {/* Score badge */}
                            {isCompleted && pct !== null && (
                              <span
                                className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-bold ${
                                  pct >= 80
                                    ? 'text-teal-700 dark:text-foreground bg-teal-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm'
                                    : pct >= 60
                                      ? 'text-amber-700 dark:text-foreground bg-amber-100 dark:bg-white/10'
                                      : 'text-rose-700 dark:text-rose-300 bg-rose-100 dark:bg-rose-500/15'
                                }`}
                              >
                                {pct}%
                              </span>
                            )}
                          </div>

                          <div className="mt-4 flex items-center gap-2">
                            {isCompleted ? (
                              <>
                                {quiz.show_results !== false && (
                                  <button
                                    onClick={() => setViewingQuizId(quiz.id, true)}
                                    className="flex items-center gap-2 rounded-lg border border-sky-200 dark:border-border bg-sky-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm px-3 py-1.5 text-xs font-medium text-sky-800 dark:text-foreground transition-colors hover:bg-sky-100 dark:hover:bg-sky-500/15 dark:bg-white/10 dark:border dark:border-border"
                                  >
                                    <Eye className="h-3.5 w-3.5" />
                                    {t('student.viewResults')}
                                  </button>
                                )}
                                {quiz.allow_retake !== false && (
                                  <button
                                    onClick={() => { addJustCompletedQuiz(quiz.id); setViewingQuizId(quiz.id); }}
                                    className="flex items-center gap-2 rounded-lg bg-teal-600 px-3 py-1.5 text-xs font-medium text-white shadow-sm transition-colors hover:bg-teal-700 dark:bg-teal-600 dark:text-white"
                                  >
                                    <Play className="h-3.5 w-3.5" />
                                    {t('student.retakeQuiz')}
                                  </button>
                                )}
                              </>
                            ) : (
                              <button
                                onClick={() => { addJustCompletedQuiz(quiz.id); setViewingQuizId(quiz.id); }}
                                className="flex items-center gap-2 rounded-lg bg-teal-600 px-3 py-1.5 text-xs font-medium text-white shadow-sm transition-colors hover:bg-teal-700 dark:bg-teal-600 dark:text-white"
                              >
                                <Play className="h-3.5 w-3.5" />
                                {t('student.startQuiz')}
                              </button>
                            )}
                          </div>
                        </div>
                      </motion.div>
                    );
                  })}
                </motion.div>
              )}

              {/* Scheduled quizzes (upcoming, haven't started yet) */}
              {scheduledQuizzes.length > 0 && (
                <>
                  <motion.div variants={itemVariants} className="mt-8">
                    <h3 className="text-lg font-bold text-foreground flex items-center gap-2">
                      <Clock className="h-5 w-5 text-amber-500" />
                      {t('student.scheduledQuizzes')}
                    </h3>
                    <p className="text-sm text-muted-foreground mt-0.5">{t('student.scheduledQuizzesDesc')}</p>
                  </motion.div>
                  <motion.div variants={containerVariants} className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {scheduledQuizzes.map((quiz) => {
                      const startTime = parseLocalDateTime(quiz.scheduled_date!, quiz.scheduled_time || '00:00');

                      return (
                        <motion.div key={quiz.id} variants={itemVariants}>
                          <div className="group rounded-xl border border-amber-200 dark:border-border bg-amber-50/30 dark:bg-white/10 p-5 shadow-sm hover:shadow-md transition-shadow relative">
                            <span className="absolute top-3 start-3 flex items-center gap-1 rounded-full bg-amber-100 dark:bg-white/10 px-2 py-0.5 text-[10px] font-bold text-amber-700 dark:text-foreground">
                              <Clock className="h-3 w-3" />
                              {t('exams.scheduled')}
                            </span>
                            <div className="flex items-start gap-3 mt-5">
                              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-amber-100 dark:bg-white/15 dark:border dark:border-border">
                                <ClipboardList className="h-5 w-5 text-amber-600 dark:text-foreground" />
                              </div>
                              <div className="min-w-0 flex-1">
                                <h3 className="font-semibold text-foreground truncate">{quiz.title}</h3>
                                <div className="flex items-center gap-3 mt-2 text-xs text-muted-foreground">
                                  <span className="flex items-center gap-1">
                                    <Hash className="h-3 w-3" />
                                    {quiz.questions?.length || 0} {t('common.questions')}
                                  </span>
                                  {quiz.duration && (
                                    <span className="flex items-center gap-1">
                                      <Calendar className="h-3 w-3" />
                                      {quiz.duration} {t('common.minutes')}
                                    </span>
                                  )}
                                </div>
                              </div>
                            </div>
                            {/* Date & Time */}
                            {quiz.scheduled_date && (
                              <div className="flex items-center gap-1.5 text-xs text-muted-foreground mt-3">
                                <Calendar className="h-3 w-3" />
                                <span>{new Date(quiz.scheduled_date).toLocaleDateString(locale === 'en' ? 'en-US' : 'ar-SA', { year: 'numeric', month: 'short', day: 'numeric' })}</span>
                                {quiz.scheduled_time && <span className="font-medium">- {quiz.scheduled_time}</span>}
                              </div>
                            )}
                            {/* Countdown */}
                            {startTime && (
                              <StudentQuizCountdown targetDate={startTime} />
                            )}
                          </div>
                        </motion.div>
                      );
                    })}
                  </motion.div>
                </>
              )}

              {/* Finished / completed non-retakeable quizzes */}
              {finishedQuizzes.length > 0 && (
                <>
                  <motion.div variants={itemVariants} className="mt-8">
                    <h3 className="text-lg font-bold text-foreground flex items-center gap-2">
                      <CheckCircle2 className="h-5 w-5 text-muted-foreground" />
                      {t('student.expiredQuizzes')}
                    </h3>
                    <p className="text-sm text-muted-foreground mt-0.5">{t('student.completedNonRetakeable')}</p>
                  </motion.div>
                  <motion.div variants={containerVariants} className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {finishedQuizzes.map((quiz) => {
                      const score = scores.find((s) => s.quiz_id === quiz.id);
                      const pct = score ? scorePercentage(score.score, score.total) : null;

                      return (
                        <motion.div key={quiz.id} variants={itemVariants}>
                          <div className="group rounded-xl border border-muted bg-card/60 p-5 shadow-sm opacity-80 relative">
                            <span className="absolute top-3 start-3 flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[10px] font-bold text-muted-foreground">
                              <CheckCircle2 className="h-3 w-3" />
                              {t('common.completed')}
                            </span>
                            <div className="flex items-start gap-3">
                              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-muted/50">
                                <ClipboardList className="h-5 w-5 text-muted-foreground" />
                              </div>
                              <div className="min-w-0 flex-1">
                                <h3 className="font-semibold text-foreground truncate">{quiz.title}</h3>
                                <div className="flex items-center gap-3 mt-2 text-xs text-muted-foreground">
                                  <span className="flex items-center gap-1">
                                    <Hash className="h-3 w-3" />
                                    {quiz.questions?.length || 0} {t('common.questions')}
                                  </span>
                                  {quiz.duration && (
                                    <span className="flex items-center gap-1">
                                      <Calendar className="h-3 w-3" />
                                      {quiz.duration} {t('common.minutes')}
                                    </span>
                                  )}
                                </div>
                              </div>
                              {pct !== null && (
                                <span
                                  className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-bold ${
                                    pct >= 80
                                      ? 'text-teal-700 dark:text-foreground bg-teal-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm'
                                      : pct >= 60
                                        ? 'text-amber-700 dark:text-foreground bg-amber-100 dark:bg-white/10'
                                        : 'text-rose-700 dark:text-rose-300 bg-rose-100 dark:bg-rose-500/15'
                                  }`}
                                >
                                  {pct}%
                                </span>
                              )}
                            </div>
                            <div className="mt-4 flex items-center gap-2">
                              {quiz.show_results !== false && (
                                <button
                                  onClick={() => setViewingQuizId(quiz.id, true)}
                                  className="flex items-center gap-2 rounded-lg border border-sky-200 dark:border-border bg-sky-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm px-3 py-1.5 text-xs font-medium text-sky-800 dark:text-foreground transition-colors hover:bg-sky-100 dark:hover:bg-sky-500/15 dark:bg-white/10 dark:border dark:border-border"
                                >
                                  <Eye className="h-3.5 w-3.5" />
                                  {t('student.viewResults')}
                                </button>
                              )}
                            </div>
                          </div>
                        </motion.div>
                      );
                    })}
                  </motion.div>
                </>
              )}
            </>
          );
        })()
      )}
    </motion.div>
  );

  // -------------------------------------------------------
  // Render: Teachers Section
  // -------------------------------------------------------
  const renderTeachers = () => {
    const hasAnyTeachers = linkedTeachers.length > 0 || pendingLinkTeachers.length > 0 || rejectedLinkTeachers.length > 0;
    // «المعلمين المرتبطين» is the only list until the platform switch is on;
    // then «كل المعلمين» appears as a second tab and the search covers both.
    const activeTeachers = teacherTab === 'all' && showAllTeachers ? allTeachers : linkedTeachers;
    const query = teacherQuery.trim().toLowerCase();
    // The search covers the course names too: a student looking for a course can
    // find it without knowing which teacher publishes it.
    const shownTeachers = query
      ? activeTeachers.filter((teacher) => (teacher.name ?? '').toLowerCase().includes(query))
      : activeTeachers;
    // Every published course with the teacher who owns it, for the course search.
    // The course tab browses the platform, so it does not wait on the teacher
    // tab's switch: that switch is not even on screen here.
    type TeacherCourse = Omit<BrowseCourse, 'teacherName' | 'teacher'>;
    const browsingTeachers = courseBrowsingTeachers(allTeachers, linkedTeachers);
    const allCourses: BrowseCourse[] = browsingTeachers
      .flatMap((teacher) => (((teacher as UserProfile & { courses?: TeacherCourse[] }).courses) ?? [])
        .map((course) => ({ ...course, teacherName: teacher.name ?? '', teacher })));
    // Off: the seats this student already holds. On: the whole platform. The
    // platform switch is the only control, so there is no second toggle to fight it.
    const courseSource = showAllTeachers ? allCourses : myCourses;
    // Categories come from the courses themselves, so the chips are exactly
    // the categories teachers used here — never a fixed list.
    const courseCategories = [...new Map(
      courseSource
        .filter((course) => course.categoryId)
        .map((course) => [course.categoryId as string, course] as const),
    ).values()];
    const scopedCourses = courseCategoryId
      ? courseSource.filter((course) => course.categoryId === courseCategoryId)
      : courseSource;
    const shownCourses = query
      ? scopedCourses.filter((course) =>
          (course.name ?? '').toLowerCase().includes(query) || (course.code ?? '').toLowerCase().includes(query))
      : scopedCourses;
    const courseCategoryLabel = (course: BrowseCourse) =>
      (locale === 'en'
        ? course.categoryNameEn || course.categoryNameAr
        : course.categoryNameAr || course.categoryNameEn) ?? '';
    // One neutral chip for every fact on a course card: readable in light and
    // in the grey-glass dark theme.
    const courseChipClass = 'inline-flex items-center gap-1 rounded-md bg-muted/50 px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground';

    return (
    <motion.div variants={containerVariants} initial="hidden" animate="visible" className="space-y-6">
      {/* Header */}
      <motion.div variants={itemVariants} className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-foreground">{t('student.teachersTitle')}</h2>
          <p className="text-muted-foreground mt-1">{t('student.teachersDesc')}</p>
        </div>
        <div className="flex items-center gap-2">
          {/* The two ways to search, in the row the old buttons used */}
          {/* The courses tab exists whether or not the platform switch is on: off it
              shows the courses this student is enrolled in, on it shows the platform. */}
          {(
            <div className="inline-flex rounded-xl border bg-muted/40 p-1">
              {([
                { key: 'teacher' as const, label: t('student.searchModeTeacher') },
                { key: 'course' as const, label: t('student.searchModeCourse') },
              ]).map((mode) => (
                <button
                  key={mode.key}
                  type="button"
                  onClick={() => setTeacherSearchMode(mode.key)}
                  className={`rounded-lg px-3 py-1.5 text-sm font-semibold transition-colors ${
                    teacherSearchMode === mode.key ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {mode.label}
                </button>
              ))}
            </div>
          )}
        </div>
      </motion.div>

      {/* Empty state */}
      {!hasAnyTeachers && (
        <motion.div
          variants={itemVariants}
          className="flex flex-col items-center justify-center rounded-xl border border-dashed border-sky-300 dark:border-border bg-sky-50/30 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm py-16"
        >
          <div className="flex h-16 w-16 items-center justify-center rounded-full bg-sky-100 dark:bg-white/15 mb-4">
            <Users className="h-8 w-8 text-sky-700 dark:text-white" />
          </div>
          <p className="text-lg font-semibold text-foreground mb-1">{t('student.noTeachers')}</p>
          <p className="text-sm text-muted-foreground mb-4">
            {t('student.teachersLinkDesc')}
          </p>
          <button
            onClick={() => setLinkTeacherOpen(true)}
            className="flex items-center gap-2 rounded-lg bg-sky-700 px-4 py-2 text-sm font-medium text-white shadow-sm hover:bg-sky-800 dark:bg-sky-700 dark:text-white"
          >
            <Link2 className="h-4 w-4" />
            {t('student.linkNewTeacher')}
          </button>
        </motion.div>
      )}

      {/* ============================================================ */}
      {/* Centered Modal for Incoming Link Requests                     */}
      {/* ============================================================ */}
      <AnimatePresence>
        {incomingPanelOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, pointerEvents: 'none' as const }}
            transition={{ duration: 0.4, ease: [0.4, 0, 0.2, 1] }}
            className="fixed inset-0 z-40 flex items-center justify-center p-4"
          >
            {/* Soft warm overlay */}
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0, pointerEvents: 'none' as const }}
              transition={{ duration: 0.4 }}
              className="absolute inset-0 bg-black/15 backdrop-blur-[3px]"
              onClick={() => setIncomingPanelOpen(false)}
            />
            {/* Modal */}
            <motion.div
              initial={{ scale: 0.92, opacity: 0, y: 20 }}
              animate={{ scale: 1, opacity: 1, y: 0 }}
              exit={{ scale: 0.92, opacity: 0, y: 20, pointerEvents: 'none' as const }}
              transition={{ duration: 0.45, ease: [0.25, 0.46, 0.45, 0.94] }}
              className="relative w-full max-w-md max-h-[85vh] flex flex-col rounded-3xl border border-border/50 bg-background shadow-2xl shadow-black/8 overflow-hidden"
              dir={direction}
            >
              {/* Modal Header */}
              <div className="shrink-0 px-6 pt-6 pb-5 bg-card dark:bg-card/60">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3.5">
                    <div className="flex h-12 w-12 items-center justify-center rounded-lg bg-teal-50 dark:bg-card/60">
                      <UserPlus className="h-5 w-5 text-amber-600 dark:text-white" />
                    </div>
                    <div>
                      <h3 className="text-lg font-bold text-foreground">{t('student.incomingLinkRequests')}</h3>
                      <p className="text-xs text-muted-foreground mt-0.5">
                        {incomingLinkRequests.length > 0
                          ? t('student.pendingReviewCount', { count: incomingLinkRequests.length })
                          : t('student.noIncomingRequests')}
                      </p>
                    </div>
                  </div>
                  <button
                    onClick={() => setIncomingPanelOpen(false)}
                    className="flex h-9 w-9 items-center justify-center rounded-xl text-muted-foreground hover:bg-white/60 dark:hover:bg-muted/60 hover:text-foreground transition-all duration-200"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
                {/* Bulk actions */}
                {incomingLinkRequests.length > 1 && (
                  <motion.div
                    initial={{ opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.3, delay: 0.15 }}
                    className="flex items-center gap-2.5 mt-5"
                  >
                    <button
                      onClick={() => setConfirmIncomingAcceptAllOpen(true)}
                      disabled={processingIncomingBulk}
                      className="flex items-center gap-2 rounded-xl bg-sky-700/90 px-4 py-2.5 text-xs font-semibold text-white shadow-sm shadow-sky-200/50 hover:bg-sky-700 hover:shadow-md hover:shadow-sky-200/60 transition-all duration-200 disabled:opacity-50 disabled:shadow-none dark:shadow-md dark:shadow-black/20 dark:bg-sky-700 dark:text-white"
                    >
                      {processingIncomingBulk ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
                      {t('student.acceptAllCount', { count: incomingLinkRequests.length })}
                    </button>
                    <button
                      onClick={() => setConfirmIncomingRejectAllOpen(true)}
                      disabled={processingIncomingBulk}
                      className="flex items-center gap-2 rounded-xl border border-rose-200 dark:border-rose-500/30 bg-rose-50/80 dark:bg-rose-500/15 px-4 py-2.5 text-xs font-semibold text-rose-600 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-900/30 hover:border-rose-300 transition-all duration-200 disabled:opacity-50 dark:hover:border-rose-500/30"
                    >
                      {processingIncomingBulk ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <XCircle className="h-4 w-4" />}
                      {t('common.rejectAll')}
                    </button>
                  </motion.div>
                )}
              </div>
              {/* Incoming requests list */}
              <div className="flex-1 overflow-y-auto px-4 py-3 space-y-3">
                {incomingLinkRequests.length === 0 ? (
                  <div className="flex flex-col items-center justify-center py-12">
                    <div className="flex h-16 w-16 items-center justify-center rounded-full bg-amber-50 dark:bg-white/15 mb-4">
                      <UserPlus className="h-7 w-7 text-amber-300" />
                    </div>
                    <p className="text-sm font-medium text-muted-foreground">{t('student.noIncomingRequestsShort')}</p>
                    <p className="text-xs text-muted-foreground/70 mt-1">{t('student.whenTeacherSendsRequest')}</p>
                  </div>
                ) : (
                  incomingLinkRequests.map(({ teacher, notificationId }) => (
                    <motion.div
                      key={teacher.id}
                      initial={{ opacity: 0, y: 8 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ duration: 0.25 }}
                      className="flex items-center gap-3 rounded-2xl border border-border/40 bg-card/80 p-3.5 shadow-sm hover:shadow-md transition-all duration-200"
                    >
                      <UserLink
                        userId={teacher.id}
                        name={teacher.name}
                        avatarUrl={teacher.avatar_url}
                        role="teacher"
                        gender={teacher.gender}
                        titleId={teacher.title_id}
                        size="md"
                        showAvatar={true}
                        showUsername={false}
                        className="flex-1 min-w-0"
                      />
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          onClick={() => handleAcceptIncomingRequest(teacher.id, notificationId)}
                          disabled={processingIncomingId === teacher.id || processingIncomingBulk}
                          className="flex h-8 w-8 items-center justify-center rounded-lg bg-sky-700 text-white hover:bg-sky-800 disabled:opacity-50 transition-all duration-200 active:scale-90 dark:bg-white/15 dark:text-white"
                          title={t('common.accept')}
                        >
                          {processingIncomingId === teacher.id ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <CheckCircle2 className="h-4 w-4" />
                          )}
                        </button>
                        <button
                          onClick={() => handleRejectIncomingRequest(teacher.id, notificationId)}
                          disabled={processingIncomingId === teacher.id || processingIncomingBulk}
                          className="flex h-8 w-8 items-center justify-center rounded-lg border border-rose-200 dark:border-rose-500/30 bg-rose-50 dark:bg-white/15 text-rose-500 hover:bg-rose-100 hover:border-rose-300 disabled:opacity-50 transition-all duration-200 active:scale-90 dark:hover:bg-rose-500/15 dark:hover:border-rose-500/30"
                          title={t('common.reject')}
                        >
                          {processingIncomingId === teacher.id ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <XCircle className="h-4 w-4" />
                          )}
                        </button>
                      </div>
                    </motion.div>
                  ))
                )}
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Accept All Incoming Confirmation Dialog */}
      <AnimatePresence>
        {confirmIncomingAcceptAllOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, pointerEvents: 'none' as const }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm p-4"
          >
            <motion.div
              initial={{ scale: 0.9, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.9, opacity: 0, pointerEvents: 'none' as const }}
              transition={{ type: 'spring', duration: 0.4 }}
              className="relative w-full max-w-sm rounded-2xl border bg-background shadow-2xl p-6"
              dir={direction}
            >
              <div className="flex flex-col items-center text-center">
                <div className="flex h-14 w-14 items-center justify-center rounded-full bg-amber-100 dark:bg-white/15 mb-4">
                  <CheckCircle2 className="h-7 w-7 text-amber-600 dark:text-white" />
                </div>
                <h3 className="text-lg font-bold text-foreground mb-2">{t('student.confirmAcceptAllTitle')}</h3>
                <p className="text-sm text-muted-foreground mb-6">
                  {t('student.confirmAcceptAllDesc', { count: incomingLinkRequests.length })}
                </p>
                <div className="flex items-center gap-3 w-full">
                  <button
                    onClick={handleAcceptAllIncoming}
                    disabled={processingIncomingBulk}
                    className="flex-1 rounded-xl bg-sky-700 px-4 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-sky-800 disabled:opacity-60 transition-colors dark:bg-sky-700 dark:text-white"
                  >
                    {processingIncomingBulk ? <Loader2 className="h-4 w-4 animate-spin inline-block" /> : t('student.acceptAllCount', { count: incomingLinkRequests.length })}
                  </button>
                  <button
                    onClick={() => setConfirmIncomingAcceptAllOpen(false)}
                    disabled={processingIncomingBulk}
                    className="flex-1 rounded-xl border px-4 py-2.5 text-sm font-semibold text-muted-foreground hover:bg-muted disabled:opacity-60 transition-colors"
                  >
                    {t('common.cancel')}
                  </button>
                </div>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Reject All Incoming Confirmation Dialog */}
      <AnimatePresence>
        {confirmIncomingRejectAllOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, pointerEvents: 'none' as const }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm p-4"
          >
            <motion.div
              initial={{ scale: 0.9, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.9, opacity: 0, pointerEvents: 'none' as const }}
              transition={{ type: 'spring', duration: 0.4 }}
              className="relative w-full max-w-sm rounded-2xl border bg-background shadow-2xl p-6"
              dir={direction}
            >
              <div className="flex flex-col items-center text-center">
                <div className="flex h-14 w-14 items-center justify-center rounded-full bg-rose-100 dark:bg-white/15 mb-4">
                  <AlertTriangle className="h-7 w-7 text-rose-600 dark:text-rose-300" />
                </div>
                <h3 className="text-lg font-bold text-foreground mb-2">{t('student.confirmRejectAllTitle')}</h3>
                <p className="text-sm text-muted-foreground mb-6">
                  {t('student.confirmRejectAllDesc', { count: incomingLinkRequests.length })}
                </p>
                <div className="flex items-center gap-3 w-full">
                  <button
                    onClick={handleRejectAllIncoming}
                    disabled={processingIncomingBulk}
                    className="flex-1 rounded-xl bg-rose-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-rose-700 disabled:opacity-60 transition-colors dark:bg-rose-500/20 dark:backdrop-blur-md dark:border dark:border-rose-500/30 dark:text-rose-300"
                  >
                    {processingIncomingBulk ? <Loader2 className="h-4 w-4 animate-spin inline-block" /> : t('student.rejectAllCount', { count: incomingLinkRequests.length })}
                  </button>
                  <button
                    onClick={() => setConfirmIncomingRejectAllOpen(false)}
                    disabled={processingIncomingBulk}
                    className="flex-1 rounded-xl border px-4 py-2.5 text-sm font-semibold text-muted-foreground hover:bg-muted disabled:opacity-60 transition-colors"
                  >
                    {t('common.cancel')}
                  </button>
                </div>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Pending requests */}
      {pendingLinkTeachers.length > 0 && (
        <motion.div variants={itemVariants}>
          <div className="rounded-xl border border-amber-200 dark:border-border bg-amber-50/50 dark:bg-sky-700 shadow-sm overflow-hidden">
            <div className="flex items-center gap-2 border-b border-amber-200 dark:border-border p-4">
              <div className="flex h-7 w-7 items-center justify-center rounded-full bg-amber-100 dark:bg-white/15">
                <Loader2 className="h-4 w-4 text-amber-600 dark:text-white" />
              </div>
              <h3 className="font-semibold text-amber-800 dark:text-white">{t('student.pendingLinkRequests')}</h3>
              <span className="rounded-full bg-amber-200 px-2 py-0.5 text-xs font-bold text-amber-800 dark:text-white dark:bg-sky-700 dark:bg-sky-700">
                {pendingLinkTeachers.length}
              </span>
            </div>
            <div className="divide-y divide-amber-100">
              {pendingLinkTeachers.map((teacher) => {
                return (
                  <div key={teacher.id} className="flex items-center justify-between p-4">
                    <UserLink
                      userId={teacher.id}
                      name={teacher.name}
                      avatarUrl={teacher.avatar_url}
                      role="teacher"
                      gender={teacher.gender}
                      titleId={teacher.title_id}
                      size="sm"
                      showAvatar={true}
                      showUsername={false}
                    />
                    <button
                      onClick={() => handleCancelLinkRequest(teacher.id)}
                      disabled={cancelingRequestId === teacher.id}
                      className="flex items-center gap-1.5 rounded-lg border border-amber-300 dark:border-border bg-amber-50 dark:bg-sky-700 px-3 py-1.5 text-xs font-medium text-amber-700 dark:text-white hover:bg-amber-100 dark:hover:bg-amber-900/30 transition-colors disabled:opacity-60"
                    >
                      {cancelingRequestId === teacher.id ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <X className="h-3.5 w-3.5" />
                      )}
                      {t('student.cancelRequest')}
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        </motion.div>
      )}

      {/* Rejected requests */}
      {rejectedLinkTeachers.length > 0 && (
        <motion.div variants={itemVariants}>
          <div className="rounded-xl border border-rose-200 dark:border-rose-500/30 bg-rose-50/50 dark:bg-rose-500/15 shadow-sm overflow-hidden">
            <div className="flex items-center gap-2 border-b border-rose-200 dark:border-rose-500/30 p-4">
              <div className="flex h-7 w-7 items-center justify-center rounded-full bg-rose-100 dark:bg-white/15">
                <X className="h-4 w-4 text-rose-600 dark:text-rose-300" />
              </div>
              <h3 className="font-semibold text-rose-800 dark:text-rose-300">{t('student.rejectedLinkRequests')}</h3>
              <span className="rounded-full bg-rose-200 px-2 py-0.5 text-xs font-bold text-rose-800 dark:bg-rose-500/15 dark:text-rose-300">
                {rejectedLinkTeachers.length}
              </span>
            </div>
            <div className="divide-y divide-rose-100">
              {rejectedLinkTeachers.map((teacher) => {
                return (
                  <div key={teacher.id} className="flex items-center justify-between p-4">
                    <UserLink
                      userId={teacher.id}
                      name={teacher.name}
                      avatarUrl={teacher.avatar_url}
                      role="teacher"
                      gender={teacher.gender}
                      titleId={teacher.title_id}
                      size="sm"
                      showAvatar={true}
                      showUsername={false}
                    />
                    <button
                      onClick={() => handleDismissRejectedLink(teacher.id)}
                      disabled={cancelingRequestId === teacher.id}
                      className="flex items-center gap-1.5 rounded-lg border border-rose-300 dark:border-rose-500/30 bg-rose-50 dark:bg-rose-500/15 px-3 py-1.5 text-xs font-medium text-rose-600 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-900/30 transition-colors disabled:opacity-60"
                    >
                      {cancelingRequestId === teacher.id ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Trash2 className="h-3.5 w-3.5" />
                      )}
                      {t('common.remove')}
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        </motion.div>
      )}

      {/* Search + tabs: one tab unless the platform lists every published teacher. */}
      <motion.div variants={itemVariants} className="space-y-3">
        <div className="relative">
          <Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <input
            value={teacherQuery}
            onChange={(event) => setTeacherQuery(event.target.value)}
            onKeyDown={(event) => {
              // One box, two jobs: a teacher code opens that teacher's card with
              // their courses; anything else filters the list by name.
              const typed = teacherQuery.trim();
              if (event.key !== 'Enter' || !typed) return;
              if (/^[A-Za-z0-9-]{4,12}$/.test(typed) && !/\s/.test(typed)) {
                setTeacherCode(typed.toUpperCase());
                setLinkTeacherOpen(true);
                void handleSearchTeacher(typed);
              }
            }}
            placeholder={teacherSearchMode === 'course' ? t('student.searchCoursePlaceholder') : t('student.searchTeacherByName')}
            className="w-full rounded-xl border bg-card py-2.5 pe-3 ps-9 text-sm text-foreground placeholder:text-muted-foreground focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/25"
          />
        </div>
        {/* Each tab owns its switch: teachers pick linked vs every teacher,
            courses pick the student's own seats vs the whole platform. */}
        {teacherSearchMode === 'teacher' && showAllTeachers && (
          <button
            type="button"
            role="switch"
            aria-checked={teacherTab === 'all'}
            onClick={() => setTeacherTab(teacherTab === 'all' ? 'linked' : 'all')}
            className="inline-flex items-center gap-2 rounded-xl border bg-card px-3 py-1.5 text-sm font-semibold text-foreground"
          >
            <span className={`relative h-5 w-9 rounded-full transition-colors ${teacherTab === 'all' ? 'bg-teal-600' : 'bg-muted-foreground/30'}`}>
              <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all ${teacherTab === 'all' ? 'start-4.5' : 'start-0.5'}`} />
            </span>
            {t('student.showAllTeachersSwitch')}
          </button>
        )}
      </motion.div>

      {/* The active list: a course search result, or the teachers themselves. */}
      {teacherSearchMode === 'course' ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {/* Category chips: the categories these courses actually carry. */}
            {courseCategories.length > 0 && (
              <>
                <button
                  type="button"
                  onClick={() => setCourseCategoryId(null)}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold transition-colors ${
                    courseCategoryId === null
                      ? 'border-teal-600 bg-teal-600 text-white'
                      : 'bg-card text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {t('student.allCategories')}
                </button>
                {courseCategories.map((category) => {
                  const active = courseCategoryId === category.categoryId;
                  return (
                    <button
                      key={category.categoryId}
                      type="button"
                      onClick={() => setCourseCategoryId(active ? null : (category.categoryId as string))}
                      className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold transition-colors ${
                        active ? 'border-teal-600 bg-teal-600 text-white' : 'bg-card text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: active ? '#FFFFFF' : (category.categoryColor || '#0D9488') }}
                      />
                      {courseCategoryLabel(category)}
                    </button>
                  );
                })}
              </>
            )}
            {/* Cards per row: the student's own choice, kept on the device. */}
            <div
              role="group"
              aria-label={t('student.cardsPerRow')}
              className="ms-auto hidden items-center gap-0.5 rounded-full border bg-card p-0.5 sm:inline-flex"
            >
              {[2, 3, 4].map((count) => (
                <button
                  key={count}
                  type="button"
                  aria-pressed={courseGridCols === count}
                  onClick={() => {
                    setCourseGridCols(count);
                    try {
                      localStorage.setItem(COURSE_GRID_STORAGE_KEY, String(count));
                    } catch {
                      // A blocked storage keeps the choice for this visit only.
                    }
                  }}
                  className={`rounded-full px-2.5 py-1 text-xs font-semibold transition-colors ${
                    courseGridCols === count ? 'bg-teal-600 text-white' : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {count}
                </button>
              ))}
            </div>
          </div>
        <motion.div variants={containerVariants} className={COURSE_GRID_CLASSES[courseGridCols] ?? COURSE_GRID_CLASSES[4]}>
          {shownCourses.length === 0 ? (
            <p className="col-span-full rounded-xl border bg-card px-4 py-6 text-center text-sm text-muted-foreground">
              {showAllTeachers ? t('student.noCourseMatch') : t('student.noOwnedCourses')}
            </p>
          ) : (
            shownCourses.map((course) => {
              const accent = course.color || '#0D9488';
              const price = Number(course.price) || 0;
              const owned = !!course.owned && !course.expired;
              return (
                <motion.div key={course.id} variants={itemVariants} className="h-full">
                  {/* The whole card opens the course's details; the subscribe
                      button stays the one action that does not. */}
                  <div
                    role="button"
                    tabIndex={0}
                    onClick={() => setSelectedBrowseCourse(course)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        setSelectedBrowseCourse(course);
                      }
                    }}
                    className="group flex h-full cursor-pointer flex-col overflow-hidden rounded-xl border bg-card text-end shadow-sm transition-shadow hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500/40"
                  >
                    {/* Cover: the course's own image when it has one, else a calm tile with its initial */}
                    <div className="relative h-28 w-full shrink-0 overflow-hidden bg-muted/40">
                      {course.thumbnailUrl ? (
                        <img
                          src={fileServeUrl(course.thumbnailUrl)}
                          alt={course.name}
                          loading="lazy"
                          decoding="async"
                          className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-105"
                        />
                      ) : (
                        <div className="flex h-full w-full items-center justify-center">
                          <span className="select-none text-4xl font-bold opacity-25" style={{ color: accent }}>
                            {course.name.trim().charAt(0)}
                          </span>
                        </div>
                      )}
                      {(owned || course.expired) && (
                        <span className={`absolute top-2 start-2 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold text-white ${course.expired ? 'bg-rose-600' : 'bg-teal-700'}`}>
                          {course.expired ? t('student.courseExpired') : t('student.courseOwned')}
                        </span>
                      )}
                    </div>

                    <div className="flex flex-1 flex-col gap-2 p-3">
                      <div className="min-w-0">
                        <h3 className="line-clamp-2 text-sm font-bold leading-snug text-foreground">{course.name}</h3>
                        <p className="mt-0.5 truncate text-[11px] text-muted-foreground">{course.teacherName}</p>
                      </div>
                      {course.description && (
                        <p className="line-clamp-2 text-[11px] leading-relaxed text-muted-foreground">{course.description}</p>
                      )}
                      <div className="flex flex-wrap items-center gap-1.5">
                        {course.termLabel && <span className={courseChipClass}>{course.termLabel}</span>}
                        <span className={courseChipClass}>
                          <BookOpen className="h-3 w-3" />
                          {applyVocabulary(t('student.courseLessonsShort', { count: course.lessonsCount ?? 0 }), vocabularyForTitle(course.teacherTitleId ?? null))}
                        </span>
                        <span className={courseChipClass}>
                          <Users className="h-3 w-3" />
                          {t('student.courseStudentsShort', { count: course.studentsCount ?? 0 })}
                        </span>
                      </div>
                      {course.code && (
                        <span className="inline-flex items-center gap-1 self-start rounded-md bg-muted/60 px-1.5 py-0.5 font-mono text-[10px] tracking-wide text-muted-foreground">
                          <Hash className="h-2.5 w-2.5" />
                          {course.code}
                        </span>
                      )}
                      <div className="mt-auto flex items-center justify-between gap-2 pt-1">
                        <span className="text-sm font-bold text-foreground">
                          {price > 0 ? `${price.toFixed(2)} ${course.currency}` : t('subjectsSection.freeBadge')}
                        </span>
                        {owned ? (
                          <span className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-muted/60 px-2 py-1 text-[11px] font-medium text-muted-foreground">
                            <CheckCircle2 className="h-3 w-3" />
                            {t('student.courseOwned')}
                          </span>
                        ) : course.pending ? (
                          <button
                            type="button"
                            onClick={(event) => {
                              event.stopPropagation();
                              void handleResumePendingPayment(course);
                            }}
                            disabled={resumingPaymentId === course.id}
                            className="shrink-0 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1 text-[11px] font-bold text-amber-700 transition-colors hover:bg-amber-100 disabled:opacity-60 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-foreground"
                          >
                            {resumingPaymentId === course.id ? t('common.loading') : t('student.payment.completePayment')}
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={(event) => {
                              event.stopPropagation();
                              const coursePlans = course.plans ?? [];
                              if (coursePlans.length > 1) {
                                // More than one plan: pick one before paying.
                                setBrowsePlanId(null);
                                setSelectedBrowseCourse(course);
                                return;
                              }
                              void handleSubscribeCourse(course, (course.teacher as (UserProfile & { teacher_code?: string | null }) | undefined)?.teacher_code, coursePlans[0]?.id ?? null);
                            }}
                            disabled={subscribingCourseId === course.id}
                            className={`shrink-0 rounded-lg px-3 py-1.5 text-[11px] font-bold text-white transition-colors disabled:opacity-60 ${course.expired ? 'bg-rose-600 hover:bg-rose-700' : 'bg-teal-700 hover:bg-teal-800'}`}
                          >
                            {subscribingCourseId === course.id
                              ? t('common.loading')
                              : course.expired
                                ? t('student.renewChip')
                                : price > 0
                                  ? t('student.subscribeChip')
                                  : t('student.joinChip')}
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                </motion.div>
              );
            })
          )}
        </motion.div>
        </div>
      ) : shownTeachers.length === 0 ? (
        <p className="rounded-xl border bg-card px-4 py-6 text-center text-sm text-muted-foreground">
          {query ? t('student.noTeacherMatch') : t('student.noTeachersYet')}
        </p>
      ) : (
        <motion.div variants={containerVariants} className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
          {shownTeachers.map((teacher) => {
            // The «كل المعلمين» tab lists each teacher with the courses they
            // publish; the linked tab stays the plain contact list it was.
            const teacherCourses = teacherTab === 'all'
              ? ((teacher as UserProfile & { courses?: Array<{ id: string; name: string; price: number; currency: string; owned?: boolean; expired?: boolean }> }).courses ?? [])
              : [];
            return (
              <motion.div key={teacher.id} variants={itemVariants}>
                <div
                  className="group w-full flex flex-col gap-2 rounded-xl border bg-card p-3 shadow-sm hover:shadow-md transition-shadow text-end"
                >
                <div className="flex items-center gap-3">
                  <UserLink
                    userId={teacher.id}
                    name={teacher.name}
                    avatarUrl={teacher.avatar_url}
                    role="teacher"
                    gender={teacher.gender}
                    titleId={teacher.title_id}
                    size="sm"
                    showAvatar={true}
                    showUsername={false}
                    className="flex-1 min-w-0"
                  />
                  <button
                    onClick={() => handleTeacherClick(teacher)}
                    className="shrink-0 flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
                    title={t('student.teacherDetails')}
                  >
                    <ChevronLeft className="h-4 w-4" />
                  </button>
                </div>
                {teacherCourses.length > 0 && (
                  <ul className="flex flex-wrap gap-1.5">
                    {teacherCourses.map((course) => (
                      <li key={course.id} className="max-w-full">
                        {course.owned && !course.expired ? (
                          <span className="inline-flex max-w-full items-center gap-1 truncate rounded-lg bg-muted/60 px-2 py-1 text-[11px] font-medium text-muted-foreground">
                            <span className="truncate">{course.name}</span>
                            <CheckCircle2 className="h-3 w-3 shrink-0" />
                            {t('student.courseOwned')}
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => void handleSubscribeCourse(course, (teacher as UserProfile & { teacher_code?: string | null }).teacher_code)}
                            disabled={subscribingCourseId === course.id}
                            className={`inline-flex max-w-full items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] font-semibold transition-colors disabled:opacity-60 ${
                              course.expired
                                ? 'border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100 dark:border-border dark:bg-white/10 dark:text-foreground'
                                : 'border-teal-200 bg-teal-50 text-teal-800 hover:bg-teal-100 dark:border-border dark:bg-white/10 dark:text-foreground'
                            }`}
                            title={`${Number(course.price).toFixed(2)} ${course.currency}`}
                          >
                            <span className="truncate">{course.name}</span>
                            {subscribingCourseId === course.id ? (
                              <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
                            ) : (
                              <span className={`shrink-0 rounded px-1 py-0.5 text-[10px] font-bold text-white ${course.expired ? 'bg-rose-600' : 'bg-teal-700'}`}>
                                {course.expired
                                  ? t('student.renewChip')
                                  : Number(course.price) > 0
                                    ? t('student.subscribeChip')
                                    : t('student.joinChip')}
                              </span>
                            )}
                            {course.expired && (
                              <span className="shrink-0 text-[10px] font-medium text-rose-600">{t('student.courseExpired')}</span>
                            )}
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
                </div>
              </motion.div>
            );
          })}
        </motion.div>
      )}

      {/* Course details — what the card cannot hold. Header stays put, the
          body scrolls, and the one action sits at the bottom. */}
      <AnimatePresence>
        {selectedBrowseCourse && (() => {
          const course = selectedBrowseCourse;
          const price = Number(course.price) || 0;
          const owned = !!course.owned && !course.expired;
          const accent = course.color || '#0D9488';
          const plans = course.plans ?? [];
          const categoryLabel = (locale === 'en'
            ? course.categoryNameEn || course.categoryNameAr
            : course.categoryNameAr || course.categoryNameEn) ?? '';
          return (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0, pointerEvents: 'none' as const }}
              className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4"
              onClick={() => setSelectedBrowseCourse(null)}
            >
              <motion.div
                initial={{ scale: 0.96, opacity: 0, y: 10 }}
                animate={{ scale: 1, opacity: 1, y: 0 }}
                exit={{ scale: 0.96, opacity: 0 }}
                className="flex max-h-[85vh] w-full max-w-md flex-col overflow-hidden rounded-2xl border bg-card shadow-xl"
                onClick={(event) => event.stopPropagation()}
              >
                <div className="relative h-36 w-full shrink-0 overflow-hidden bg-muted/40">
                  {course.thumbnailUrl ? (
                    <img
                      src={fileServeUrl(course.thumbnailUrl)}
                      alt={course.name}
                      loading="lazy"
                      decoding="async"
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center" style={{ backgroundColor: `${accent}14` }}>
                      <span className="select-none text-5xl font-bold opacity-30" style={{ color: accent }}>
                        {course.name.trim().charAt(0)}
                      </span>
                    </div>
                  )}
                  {(owned || course.expired) && (
                    <span className={`absolute top-3 start-3 inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-bold text-white ${course.expired ? 'bg-rose-600' : 'bg-teal-700'}`}>
                      {course.expired ? t('student.courseExpired') : t('student.courseOwned')}
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => setSelectedBrowseCourse(null)}
                    className="absolute top-2.5 end-2.5 rounded-full bg-black/45 p-1.5 text-white transition-colors hover:bg-black/60"
                    aria-label={t('common.close')}
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>

                <div className="flex-1 overflow-y-auto p-4">
                  <h3 className="text-lg font-bold leading-snug text-foreground">{course.name}</h3>
                  <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                    <span className="font-medium text-foreground/80">{course.teacherName}</span>
                    {course.termLabel && <span>{course.termLabel}</span>}
                    {categoryLabel && (
                      <span
                        className="rounded-full px-2 py-0.5 text-[11px] font-semibold"
                        style={{ backgroundColor: `${course.categoryColor || accent}1A`, color: course.categoryColor || accent }}
                      >
                        {categoryLabel}
                      </span>
                    )}
                  </p>

                  {course.description && (
                    <p className="mt-3 text-sm leading-relaxed text-muted-foreground">{course.description}</p>
                  )}

                  <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-muted-foreground">
                    <span className="inline-flex items-center gap-1.5">
                      <BookOpen className="h-3.5 w-3.5" />
                      {course.lessonsCount ?? 0} {t('student.courseMetaLessons')}
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <Users className="h-3.5 w-3.5" />
                      {course.studentsCount ?? 0} {t('student.courseMetaStudents')}
                    </span>
                    {course.code && (
                      <span className="inline-flex items-center gap-1.5">
                        <Hash className="h-3.5 w-3.5" />
                        {course.code}
                      </span>
                    )}
                  </div>

                  <div className="mt-4 flex items-center justify-between gap-3 rounded-xl border bg-muted/30 px-3.5 py-3">
                    <div>
                      <p className="text-[11px] text-muted-foreground">{t('student.courseMetaPrice')}</p>
                      <p className="mt-0.5 text-base font-bold text-foreground">
                        {price > 0 ? `${price.toFixed(2)} ${course.currency}` : t('subjectsSection.freeBadge')}
                      </p>
                    </div>
                    {plans.length > 1 && (
                      <span className="rounded-full border bg-card px-2.5 py-0.5 text-[11px] font-semibold text-muted-foreground">
                        {plans.length} {t('student.plansCountLabel')}
                      </span>
                    )}
                  </div>

                  {!owned && plans.length > 0 && (
                    <div className="mt-3">
                      <p className="mb-1.5 text-xs font-semibold text-foreground">{t('student.availablePlans')}</p>
                      <ul className="divide-y overflow-hidden rounded-xl border">
                        {plans.map((plan) => {
                          const planPrice = Number(plan.price) || 0;
                          return (
                            <li key={plan.id}>
                              <button
                                type="button"
                                onClick={() => setBrowsePlanId(plan.id)}
                                aria-pressed={(browsePlanId ?? plans[0]?.id) === plan.id}
                                className={`flex w-full items-center justify-between gap-2 px-3.5 py-2 text-xs transition-colors ${
                                  (browsePlanId ?? plans[0]?.id) === plan.id
                                    ? 'bg-teal-50 font-semibold text-teal-900 dark:bg-teal-900/30 dark:text-teal-100'
                                    : 'bg-card text-foreground hover:bg-muted/60'
                                }`}
                              >
                                <span className="text-muted-foreground">
                                  {plan.durationLabel || plan.label || (plan.durationDays ? `${plan.durationDays} ${t('student.planDaysUnit')}` : plan.periodType || '')}
                                </span>
                                <span className="font-bold text-foreground">
                                  {planPrice > 0 ? `${planPrice.toFixed(2)} ${plan.currency}` : t('subjectsSection.freeBadge')}
                                </span>
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  )}
                </div>

                <div className="border-t p-4">
                  {owned ? (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedBrowseCourse(null);
                        setSelectedSubjectId(course.id);
                        handleSectionChange('subjects');
                      }}
                      className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-teal-700 px-3 py-2.5 text-sm font-bold text-white transition-colors hover:bg-teal-800"
                    >
                      <ChevronLeft className="h-4 w-4" />
                      {t('student.goToCourse')}
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        const target = selectedBrowseCourse;
                        const chosen = browsePlanId ?? (target.plans ?? [])[0]?.id ?? null;
                        setSelectedBrowseCourse(null);
                        setBrowsePlanId(null);
                        void handleSubscribeCourse(target, (target.teacher as (UserProfile & { teacher_code?: string | null }) | undefined)?.teacher_code, chosen)
                          .then(() => { if (selectedTeacher) void handleTeacherClick(selectedTeacher); });
                      }}
                      disabled={subscribingCourseId === course.id}
                      className={`w-full rounded-lg px-3 py-2.5 text-sm font-bold text-white transition-colors disabled:opacity-60 ${course.expired ? 'bg-rose-600 hover:bg-rose-700' : 'bg-teal-700 hover:bg-teal-800'}`}
                    >
                      {subscribingCourseId === course.id
                        ? t('common.loading')
                        : course.expired
                          ? t('student.renewChip')
                          : price > 0
                            ? t('student.subscribeChip')
                            : t('student.joinChip')}
                    </button>
                  )}
                </div>
              </motion.div>
            </motion.div>
          );
        })()}
      </AnimatePresence>

      {/* Teacher Detail Modal */}
      <AnimatePresence>
        {selectedTeacher && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, pointerEvents: 'none' as const }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4"
            onClick={() => {
              if (deletingLinkId !== selectedTeacher.id) {
                setSelectedTeacher(null);
                setUnlinkConfirmOpen(false);
              }
            }}
          >
            <motion.div
              initial={{ scale: 0.95, opacity: 0, y: 10 }}
              animate={{ scale: 1, opacity: 1, y: 0 }}
              exit={{ scale: 0.95, opacity: 0, y: 10, pointerEvents: 'none' as const }}
              transition={{ type: 'spring', stiffness: 400, damping: 30 }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-md rounded-2xl border bg-background shadow-xl"
              dir={direction}
            >
              {/* Modal header */}
              <div className="flex items-center justify-between border-b p-5">
                <h3 className="text-lg font-bold text-foreground flex items-center gap-2">
                  <Users className="h-5 w-5 text-sky-700 dark:text-foreground" />
                  {t('student.teacherDetails')}
                </h3>
                <button
                  onClick={() => {
                    setSelectedTeacher(null);
                    setUnlinkConfirmOpen(false);
                  }}
                  className="flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted transition-colors"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {/* Modal body */}
              <div className="p-5 space-y-5">
                {/* Teacher info */}
                <UserLink
                  userId={selectedTeacher.id}
                  name={selectedTeacher.name}
                  avatarUrl={selectedTeacher.avatar_url}
                  role="teacher"
                  gender={selectedTeacher.gender}
                  titleId={selectedTeacher.title_id}
                  size="lg"
                  showAvatar={true}
                  showUsername={false}
                />

                {/* Teacher's subjects */}
                <div className="space-y-3">
                  <h4 className="text-sm font-semibold text-foreground flex items-center gap-2">
                    <BookMarked className="h-4 w-4 text-sky-700 dark:text-foreground" />
                    {t('student.subjectsLabel')}
                  </h4>
                  {loadingTeacherSubjects ? (
                    <div className="flex items-center justify-center py-6">
                      <MascotLoader kind="ai" size={72} />
                    </div>
                  ) : teacherSubjects.length === 0 ? (
                    <div className="rounded-lg border border-dashed border-sky-200 dark:border-border bg-sky-50/30 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm p-4 text-center">
                      <p className="text-sm text-muted-foreground">{t('student.noSubjectsForTeacher')}</p>
                    </div>
                  ) : (
                    <div className="space-y-2 max-h-48 overflow-y-auto custom-scrollbar">
                      {teacherSubjects.map((subject) => (
                        <div
                          key={subject.id}
                          className="flex items-center gap-3 rounded-lg border bg-card p-3"
                        >
                          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-sky-100 dark:bg-white/15 dark:border dark:border-border">
                            <BookOpen className="h-4 w-4 text-sky-700 dark:text-foreground" />
                          </div>
                          <div className="min-w-0 flex-1">
                            <p className="text-sm font-medium text-foreground truncate">{subject.name}</p>
                            {subject.description && (
                              <p className="text-xs text-muted-foreground line-clamp-1">{subject.description}</p>
                            )}
                          </div>
                          {teacherSubjectState[subject.id] === 'pending' ? (
                            <button
                              type="button"
                              onClick={() => void handleResumePendingPayment({
                                id: subject.id,
                                name: subject.name,
                                price: Number((subject as Subject & { price?: number }).price ?? 0),
                                currency: (subject as Subject & { currency?: string }).currency ?? 'EGP',
                              }).then(() => { if (selectedTeacher) void handleTeacherClick(selectedTeacher); })}
                              disabled={resumingPaymentId === subject.id}
                              className="shrink-0 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1 text-[11px] font-bold text-amber-700 transition-colors hover:bg-amber-100 disabled:opacity-60 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-foreground"
                            >
                              {resumingPaymentId === subject.id
                                ? t('common.loading')
                                : t('student.payment.completePayment')}
                            </button>
                          ) : teacherSubjectState[subject.id] === 'enrolled' && !teacherExpiredIds.has(subject.id) ? (
                            <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 dark:bg-white/10 dark:text-foreground">
                              <CheckCircle2 className="h-3 w-3" />
                              {t('student.courseOwned')}
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => void handleSubscribeCourse(
                                {
                                  id: subject.id,
                                  name: subject.name,
                                  price: Number((subject as Subject & { price?: number }).price ?? 0),
                                  currency: (subject as Subject & { currency?: string }).currency ?? 'EGP',
                                },
                                (selectedTeacher as UserProfile & { teacher_code?: string | null }).teacher_code,
                              )}
                              disabled={subscribingCourseId === subject.id}
                              className={`shrink-0 rounded-lg px-2.5 py-1 text-[11px] font-bold text-white transition-colors disabled:opacity-60 ${teacherExpiredIds.has(subject.id) ? 'bg-rose-600 hover:bg-rose-700' : 'bg-teal-700 hover:bg-teal-800'}`}
                            >
                              {subscribingCourseId === subject.id
                                ? t('common.loading')
                                : teacherExpiredIds.has(subject.id)
                                  ? t('student.renewChip')
                                  : t('student.subscribeChip')}
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Unlink section: only a teacher the student is actually linked to */}
                {linkedTeachers.some((linked) => linked.id === selectedTeacher.id) && (
                <div className="rounded-lg border border-rose-100 bg-rose-50/30 dark:bg-rose-500/15 p-3 space-y-2 dark:border-rose-500/30">
                  {!unlinkConfirmOpen ? (
                    <button
                      onClick={() => setUnlinkConfirmOpen(true)}
                      className="flex items-center gap-1.5 rounded-md border border-rose-200 dark:border-rose-500/30 bg-rose-50 dark:bg-rose-500/15 px-2.5 py-1.5 text-xs font-medium text-rose-500 hover:bg-rose-100 hover:border-rose-300 transition-colors dark:hover:bg-rose-500/15 dark:hover:border-rose-500/30"
                    >
                      <Unlink className="h-3 w-3" />
                      {t('student.unlink')}
                    </button>
                  ) : (
                    <div className="space-y-2">
                      <p className="text-xs text-rose-600 dark:text-rose-300 font-medium">
                        {t('student.unlinkConfirm')}
                      </p>
                      <div className="flex items-center gap-2">
                        <button
                          onClick={() => handleUnlinkTeacher(selectedTeacher.id)}
                          disabled={deletingLinkId === selectedTeacher.id}
                          className="flex items-center gap-1.5 rounded-md bg-rose-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-rose-700 disabled:opacity-60 transition-colors dark:bg-rose-500/20 dark:backdrop-blur-md dark:border dark:border-rose-500/30 dark:text-rose-300"
                        >
                          {deletingLinkId === selectedTeacher.id ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <>
                              <Unlink className="h-3 w-3" />
                              {t('common.confirm')}
                            </>
                          )}
                        </button>
                        <button
                          onClick={() => setUnlinkConfirmOpen(false)}
                          disabled={deletingLinkId === selectedTeacher.id}
                          className="rounded-md border px-3 py-1.5 text-xs font-medium text-muted-foreground hover:bg-muted disabled:opacity-60 transition-colors"
                        >
                          {t('common.goBack')}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
                )}
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Link Teacher Modal */}
      <AnimatePresence>
        {linkTeacherOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, pointerEvents: 'none' as const }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4"
            onClick={() => {
              if (!linkingTeacher && !searchingTeacher) {
                setLinkTeacherOpen(false);
                setTeacherPreview(null);
              }
            }}
          >
            <motion.div
              initial={{ scale: 0.95, opacity: 0, y: 10 }}
              animate={{ scale: 1, opacity: 1, y: 0 }}
              exit={{ scale: 0.95, opacity: 0, y: 10, pointerEvents: 'none' as const }}
              transition={{ type: 'spring', stiffness: 400, damping: 30 }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-md rounded-2xl border bg-background shadow-xl"
              dir={direction}
            >
              {/* Modal header */}
              <div className="flex items-center justify-between border-b p-5">
                <h3 className="text-lg font-bold text-foreground flex items-center gap-2">
                  <UserPlus className="h-5 w-5 text-sky-700 dark:text-foreground" />
                  {t('student.linkNewTeacherTitle')}
                </h3>
                <button
                  onClick={() => {
                    if (!linkingTeacher && !searchingTeacher) {
                      setLinkTeacherOpen(false);
                      setTeacherPreview(null);
                    }
                  }}
                  className="flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted transition-colors"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {/* Modal body */}
              <div className="p-5 space-y-4">
                {/* Step 1: Enter teacher code */}
                {!teacherPreview && (
                  <>
                    <div className="flex flex-col items-center gap-3 py-4">
                      <div className="flex h-14 w-14 items-center justify-center rounded-full bg-sky-100 dark:bg-white/15 dark:border dark:border-border">
                        <Search className="h-7 w-7 text-sky-700 dark:text-foreground" />
                      </div>
                      <p className="text-sm text-muted-foreground text-center">
                        {t('student.enterCodeToSearch')}
                      </p>
                    </div>
                    <div>
                      <label className="text-sm font-medium text-foreground mb-1.5 block">{t('student.teacherCodeLabel')}</label>
                      <input
                        type="text"
                        value={teacherCode}
                        onChange={(e) => {
                          setTeacherCode(e.target.value.toUpperCase());
                          setTeacherPreview(null);
                        }}
                        placeholder={t('student.teacherCodePlaceholderShort')}
                        className="w-full rounded-lg border bg-background px-3 py-2.5 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-sky-500/30 focus:border-sky-500 transition-colors text-center tracking-widest font-mono"
                        disabled={searchingTeacher}
                        dir="ltr"
                        maxLength={10}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !searchingTeacher && teacherCode.trim()) handleSearchTeacher();
                        }}
                      />
                    </div>
                  </>
                )}

                {/* Step 2: Teacher preview card */}
                {teacherPreview && (
                  <div className="rounded-xl border border-sky-200 dark:border-border bg-sky-50/40 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm p-4 space-y-3">
                    <UserLink
                      userId={teacherPreview.id}
                      name={teacherPreview.name || t('roles.teacher')}
                      avatarUrl={teacherPreview.avatar_url}
                      role="teacher"
                      gender={teacherPreview.gender}
                      titleId={teacherPreview.title_id}
                      size="md"
                      showAvatar={true}
                      showUsername={false}
                    />
                    <div className="flex items-center gap-2 rounded-lg bg-sky-100/60 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm px-3 py-2">
                      <CheckCircle2 className="h-4 w-4 text-sky-700 dark:text-foreground shrink-0" />
                      <span className="text-xs text-sky-800 dark:text-foreground font-medium">{t('student.teacherFound')}</span>
                    </div>
                    <button
                      onClick={() => {
                        setTeacherPreview(null);
                        setTeacherCode('');
                      }}
                      disabled={linkingTeacher}
                      className="text-xs text-muted-foreground hover:text-foreground transition-colors underline-offset-2 hover:underline"
                    >
                      {t('student.changeCode')}
                    </button>
                  </div>
                )}
              </div>

              {teacherPreview && teacherCourses.length > 0 && (
                <div className="space-y-2 border-t px-5 py-4">
                  <p className="text-xs font-semibold text-muted-foreground">{t('student.teacherCourses')}</p>
                  {teacherCourses.map((course) => (
                    <div key={course.id} className="flex items-center justify-between gap-2 rounded-lg border px-3 py-2">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-foreground">{course.name}</p>
                        <p className="text-xs text-muted-foreground">
                          {Number(course.price).toFixed(2)} {course.currency}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleSubscribeCourse(course)}
                        disabled={subscribingCourseId === course.id}
                        className="shrink-0 rounded-lg bg-sky-700 px-3 py-1.5 text-xs font-bold text-white transition-colors hover:bg-sky-800 disabled:opacity-50"
                      >
                        {Number(course.price) > 0 ? t('subjectsSection.subscribeAndPay') : t('student.joinChip')}
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {/* Modal footer */}
              <div className="flex items-center gap-3 border-t p-5">
                {!teacherPreview ? (
                  <>
                    <button
                      onClick={() => void handleSearchTeacher()}
                      disabled={searchingTeacher || !teacherCode.trim()}
                      className="flex items-center gap-2 rounded-lg bg-sky-700 px-5 py-2.5 text-sm font-medium text-white shadow-sm transition-colors hover:bg-sky-800 disabled:opacity-60 disabled:cursor-not-allowed dark:bg-sky-700 dark:text-white"
                    >
                      {searchingTeacher ? (
                        <>
                          <Loader2 className="h-4 w-4 animate-spin" />
                          {t('student.searching')}...
                        </>
                      ) : (
                        <>
                          <Search className="h-4 w-4" />
                          {t('student.searchBtn')}
                        </>
                      )}
                    </button>
                  </>
                ) : (
                  <span className="text-xs text-muted-foreground">{t('student.pickCourseToSubscribe')}</span>
                )}
                <button
                  onClick={() => {
                    if (!linkingTeacher && !searchingTeacher) {
                      setLinkTeacherOpen(false);
                      setTeacherPreview(null);
                    }
                  }}
                  disabled={linkingTeacher || searchingTeacher}
                  className="rounded-lg border px-4 py-2.5 text-sm font-medium text-muted-foreground transition-colors hover:bg-muted disabled:opacity-60"
                >
                  {t('common.cancel')}
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.div>
    );
  };

  // -------------------------------------------------------
  // Render: Section content
  // -------------------------------------------------------
  const renderSection = () => {
    // v134: if the user clicked a locked section, show the locked view.
    if (lockedSectionView) {
      const sectionInfo = useLockedSectionsStore.getState().getSection(lockedSectionView);
      if (sectionInfo) {
        return (
          <SectionLockedView
            sectionKey={lockedSectionView}
            sectionLabel={sectionInfo.config.section_label}
            config={sectionInfo.config}
            userRole="student"
            onRequestSubmitted={() => {
              // Refresh locked status after a request is submitted.
              useLockedSectionsStore.setState({ loaded: false });
              useLockedSectionsStore.getState().fetchLockedSections();
            }}
          />
        );
      }
    }

    // If viewing a summary, render SummaryView inside the dashboard layout
    // This keeps the sidebar and header visible on mobile
    if (viewingSummaryId) {
      return (
        <SummaryView
          summaryId={viewingSummaryId}
          onBack={() => setViewingSummaryId(null)}
          onViewQuiz={(quizId, reviewMode) => setViewingQuizId(quizId, reviewMode)}
        />
      );
    }

    if (loadingData) {
      return (
        <SectionSkeleton />
      );
    }

    switch (activeSection) {
      case 'dashboard':
        return renderDashboard();
      case 'subjects':
        return selectedSubjectId
          ? <SectionErrorBoundary name="Course"><CoursePage profile={profile} role="student" /></SectionErrorBoundary>
          : <SectionErrorBoundary name="Subjects"><SubjectsSection profile={profile} role="student" /></SectionErrorBoundary>;
      case 'summaries':
        return (
          <div className="space-y-2">
            <UsageCounter sectionKey="summaries" mode="count" />
            {renderSummaries()}
          </div>
        );
      case 'assignments':
        return <SectionErrorBoundary name="Assignments"><AssignmentsSection profile={profile} role="student" /></SectionErrorBoundary>;
      case 'files':
        return (
          <div className="space-y-2">
            <StoragePlansView />
            <SectionErrorBoundary name="Files"><PersonalFilesSection profile={profile} role="student" /></SectionErrorBoundary>
          </div>
        );
      case 'videos':
        return <SectionErrorBoundary name="Videos"><AllVideosSection profile={profile} role="student" /></SectionErrorBoundary>;
      case 'teachers':
        return renderTeachers();
      case 'chat':
        return <SectionErrorBoundary name="Chat"><ChatSection profile={profile} role="student" /></SectionErrorBoundary>;
      case 'settings':
        return <SectionErrorBoundary name="Settings"><SettingsSection profile={profile} onUpdateProfile={handleUpdateProfile} onDeleteAccount={handleDeleteAccount} /></SectionErrorBoundary>;
      case 'notifications':
        return <SectionErrorBoundary name="Notifications"><NotificationsSection /></SectionErrorBoundary>;
      case 'reports':
        return <SectionErrorBoundary name="Reports"><ReportsSection profile={profile} role="student" /></SectionErrorBoundary>;
      case 'todos':
        return <SectionErrorBoundary name="Todos"><TodoSection profile={profile} /></SectionErrorBoundary>;
      case 'calendar':
        return <SectionErrorBoundary name="Calendar"><CalendarSection profile={profile} /></SectionErrorBoundary>;
      case 'tracking':
        return (
          <SectionErrorBoundary name="Tracking">
            <StudentTrackingSection
              profileId={profile.id}
              attendanceRecords={attendanceRecords}
              attendanceSessions={attendanceSessions}
              quizzes={quizzes}
              scores={scores}
              submissions={perfSubmissions}
              assignments={perfAssignments}
            />
          </SectionErrorBoundary>
        );
      case 'grades':
        return (
          <SectionErrorBoundary name="Grades">
            <StudentGradesSection />
          </SectionErrorBoundary>
        );
      case 'subscriptionHistory':
        return (
          <SectionErrorBoundary name="SubscriptionHistory">
            <StudentSubscriptionHistorySection profile={profile} />
          </SectionErrorBoundary>
        );
      case 'coins':
        // «الكوينز» is its own page: it needs no course, no enrolment and no subscription.
        return (
          <SectionErrorBoundary name="Coins">
            <CoinsSection />
          </SectionErrorBoundary>
        );
      default:
        return null;
    }
  };

  // -------------------------------------------------------
  // Main render
  // -------------------------------------------------------
  return (
    <div className="min-h-screen bg-background" dir={direction}>
      {/* Header */}
      <AppHeader
        userName={profile.name}
        userId={profile.id}
        userRole="student"
        userGender={profile.gender}
        avatarUrl={profile.avatar_url ?? undefined}
        onSignOut={onSignOut}
        onOpenSettings={() => handleSectionChange('settings')}
        onToggleSidebar={() => setSidebarOpen(!sidebarOpen)}
        sidebarCollapsed={!sidebarOpen}
      />

      {/* Sidebar */}
      <AppSidebar
        role="student"
        activeSection={activeSection}
        onSectionChange={handleSectionChange}
      />

      {/* Main Content - dynamic offset for collapsible sidebar */}
      <main
        className={`min-h-screen min-w-0 overflow-x-hidden pt-14 md:pt-16 pb-20 md:pb-0 transition-[margin,padding] duration-300 ease-in-out ${
          sidebarOpen ? 'md:ms-64' : 'md:ms-[68px]'
        }`}
        style={{ marginTop: bannerHeight ? `${bannerHeight}px` : 0 }}
      >
        <div className="p-3 md:p-6 lg:p-8 space-y-4 min-w-0">
          <div className="mb-4 empty:hidden"><AnnouncementsBanner userId={profile.id} /></div>
          <AnimatePresence mode="wait">
            <motion.div
              key={viewingSummaryId ? `summary-${viewingSummaryId}` : activeSection}
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -10 }}
              transition={{ duration: 0.2 }}
            >
              {renderSection()}
            </motion.div>
          </AnimatePresence>
        </div>
      </main>

      {/* Custom scrollbar styles */}
      <style jsx global>{`
        .custom-scrollbar::-webkit-scrollbar {
          width: 6px;
        }
        .custom-scrollbar::-webkit-scrollbar-track {
          background: transparent;
        }
        .custom-scrollbar::-webkit-scrollbar-thumb {
          background-color: hsl(var(--muted-foreground) / 0.2);
          border-radius: 3px;
        }
        .custom-scrollbar::-webkit-scrollbar-thumb:hover {
          background-color: hsl(var(--muted-foreground) / 0.35);
        }
        .line-clamp-1 {
          display: -webkit-box;
          -webkit-line-clamp: 1;
          -webkit-box-orient: vertical;
          overflow: hidden;
        }
        .line-clamp-2 {
          display: -webkit-box;
          -webkit-line-clamp: 2;
          -webkit-box-orient: vertical;
          overflow: hidden;
        }
      `}</style>

      {/* Mobile Bottom Navigation */}
      <MobileBottomNav
        role="student"
        activeSection={activeSection}
        onSectionChange={handleSectionChange}
        onToggleSidebar={() => setSidebarOpen(!sidebarOpen)}
      />

      {/* Rename Summary Dialog */}
      <Dialog open={!!renameSummaryId} onOpenChange={(open) => { if (!open) setRenameSummaryId(null); }}>
        <DialogContent showCloseButton={false} dir={direction}>
          <DialogHeader>
            <DialogTitle>{t('summary.renameSummaryTitle')}</DialogTitle>
          </DialogHeader>
          <Input
            value={renameTitleValue}
            onChange={(e) => setRenameTitleValue(e.target.value)}
            placeholder={t('summary.newTitle')}
            onKeyDown={(e) => { if (e.key === 'Enter') handleRenameSummary(); }}
            disabled={renaming}
          />
          <DialogFooter className="flex-row gap-2 justify-end">
            <Button variant="outline" onClick={() => setRenameSummaryId(null)} disabled={renaming}>
              {t('common.cancel')}
            </Button>
            <Button onClick={handleRenameSummary} disabled={renaming || !renameTitleValue.trim()}>
              {renaming ? <Loader2 className="h-4 w-4 animate-spin me-2" /> : <Pencil className="h-4 w-4 me-2" />}
              {t('summary.renameSummary')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Coins: the server refused a billable action for a short balance */}
      <InsufficientCoinsDialog
        info={insufficientCoins}
        onClose={() => setInsufficientCoins(null)}
        onGoToCoins={() => {
          setInsufficientCoins(null);
          setActiveSection('coins');
          storeSetStudentSection('coins');
        }}
      />

      {/* Delete Summary Confirmation Dialog */}
      <AlertDialog open={!!confirmDeleteSummaryId} onOpenChange={(open) => { if (!open) setConfirmDeleteSummaryId(null); }}>
        <AlertDialogContent dir={direction}>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('summary.deleteSummary')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('summary.deleteSummaryConfirm')}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="flex-row gap-2 justify-end">
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                if (confirmDeleteSummaryId) {
                  handleDeleteSummary(confirmDeleteSummaryId);
                  setConfirmDeleteSummaryId(null);
                }
              }}
              disabled={!!deletingSummaryId}
              className="bg-rose-600 hover:bg-rose-700 text-white dark:bg-rose-500/20 dark:backdrop-blur-md dark:border dark:border-rose-500/30 dark:text-rose-300"
            >
              {deletingSummaryId ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
              {t('common.delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Mounted at the root, not inside a section: the payment dialog is opened
          from the link-teacher modal and the activation flow as well as from the
          subjects section, and a dialog that is not mounted cannot open. */}
      <PaymentSummaryDialog
        open={paymentSummaryOpen}
        onOpenChange={(next) => {
          // Record the close so the tap that closed it cannot start a new
          // purchase underneath (see lastPaymentCloseRef).
          if (!next) lastPaymentCloseRef.current = Date.now();
          setPaymentSummaryOpen(next);
        }}
        order={paymentSummaryOrder}
      />
    </div>
  );
}

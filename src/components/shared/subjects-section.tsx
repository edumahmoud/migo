'use client';

import SectionSkeleton from '@/components/shared/section-skeleton';
import { fileServeUrl } from '@/lib/serve-url';
import { dedupedGet } from '@/lib/dedupe-fetch';
import { useState, useEffect, useCallback, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  BookOpen,
  Plus,
  X,
  Loader2,
  Hash,
  Copy,
  Check,
  Sparkles,
  Calendar,
  User,
  UserPlus,
  Clock,
  XCircle,
  LogOut,
  UserCog,
  Shield,
  Filter,
  GraduationCap,
  Pause,
  Play,
  Ban,
  Tag,
  Pencil,
  Trash2,
  FolderTree,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  Gift,
  AlertCircle,
  CheckCircle2,
  Wallet,
  Undo2,
} from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { getCachedAuthHeaders, initAuthCacheListener } from '@/lib/client-auth';
import { toast } from 'sonner';
import { useTranslations } from '@/i18n/use-translations';
import { useAppStore } from '@/stores/app-store';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import type { UserProfile, Subject, Category } from '@/lib/types';
import { formatNameWithTitle } from '@/components/shared/user-avatar';
import {
  PaymentSummaryDialog,
  type PaymentSummaryOrder,
} from '@/components/student/payment-summary-dialog';
import {
  createCheckoutSession,
  PaymentActionError,
  getPaymentActionErrorMessage,
  type CheckoutSessionItem,
} from '@/lib/student/payment-action';
import MascotLoader from '@/components/shared/mascot-loader';
import { useRefundEligibility } from '@/hooks/use-refund-eligibility';

// -------------------------------------------------------
// Auth helpers
// -------------------------------------------------------

/** Check if a Supabase error is likely caused by an expired/invalid auth session (RLS failure) */
function isAuthError(error: { code?: string; message?: string; details?: string }): boolean {
  const msg = (error.message || '').toLowerCase();
  const code = error.code || '';
  return (
    code === '42501' ||
    msg.includes('row-level security') ||
    msg.includes('policy') ||
    msg.includes('jwt') ||
    msg.includes('token') ||
    msg.includes('unauthorized')
  );
}

/** Try to refresh the Supabase session. Returns true if session was refreshed successfully. */
async function tryRefreshSession(): Promise<boolean> {
  try {
    const { error } = await supabase.auth.refreshSession();
    return !error;
  } catch {
    return false;
  }
}

// -------------------------------------------------------
// Constants
// -------------------------------------------------------

const SUBJECT_COLORS = [
  '#0369A1', '#14b8a6', '#f59e0b', '#ef4444',
  '#8b5cf6', '#ec4899', '#06b6d4', '#84cc16',
];

// -------------------------------------------------------
// Module-level cache for subjects (reduces refetch on tab switches)
// -------------------------------------------------------

const subjectsCache = new Map<string, { data: Subject[]; teacherNames: Record<string, string>; enrollmentStatuses: Record<string, string>; subscriptions: Record<string, SubscriptionInfo>; timestamp: number }>();

interface SubscriptionInfo {
  status: string;
  enrollment_method: string;
  period_start: string | null;
  period_end: string | null;
  next_billing_at: string | null;
  monthly_price: number | null;
  enrolled_at: string | null;
  /** Admin grants only: when the granted month ends. Null for every other seat. */
  grant_expires_at?: string | null;
}
const SUBJECTS_CACHE_TTL = 30000; // 30 seconds

// -------------------------------------------------------
// Filter options
// -------------------------------------------------------

// Database-matching values (Arabic) — used as filter/select values to match DB records
const LEVEL_VALUES = ['الفرقة الأولى', 'الفرقة الثانية', 'الفرقة الثالثة', 'الفرقة الرابعة', 'الفرقة الخامسة'] as const;
const LEVEL_KEYS = ['first', 'second', 'third', 'fourth', 'fifth'] as const;

const SUB_LEVEL_VALUES = ['المستوى الأول', 'المستوى الثاني'] as const;
const SUB_LEVEL_KEYS = ['first', 'second'] as const;

/** Generate a 6-character alphanumeric join code (uppercase + digits) */
function generateJoinCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no ambiguous I/O/0/1
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return code;
}

// -------------------------------------------------------
// Props
// -------------------------------------------------------

interface SubjectsSectionProps {
  profile: UserProfile;
  role: 'teacher' | 'student';
}

// -------------------------------------------------------
// Animation variants
// -------------------------------------------------------

const containerVariants = {
  hidden: { opacity: 0 },
  visible: {
    opacity: 1,
    transition: { staggerChildren: 0.07 },
  },
};

const cardVariants = {
  hidden: { opacity: 0, y: 20, scale: 0.96 },
  visible: {
    opacity: 1,
    y: 0,
    scale: 1,
    transition: { duration: 0.4, ease: [0.25, 0.46, 0.45, 0.94] as [number, number, number, number] },
  },
};

const modalOverlayVariants = {
  hidden: { opacity: 0 },
  visible: { opacity: 1, transition: { duration: 0.2 } },
  exit: { opacity: 0, transition: { duration: 0.15 } },
};

const modalContentVariants = {
  hidden: { opacity: 0, scale: 0.95, y: 10 },
  visible: {
    opacity: 1,
    scale: 1,
    y: 0,
    transition: { duration: 0.25, ease: [0.25, 0.46, 0.45, 0.94] as [number, number, number, number] },
  },
  exit: {
    opacity: 0,
    scale: 0.95,
    y: 10,
    transition: { duration: 0.15 },
  },
};

// -------------------------------------------------------
// Main Component
// -------------------------------------------------------

export default function SubjectsSection({ profile, role }: SubjectsSectionProps) {
  const { t, direction, locale } = useTranslations();

  // Filter options for level/sub_level dropdowns - uses DB values for filtering, translated labels for display
  const LEVEL_OPTIONS = LEVEL_VALUES.map((val, i) => ({
    value: val,
    label: t(`course.level${i + 1}`),
  }));
  const SUB_LEVEL_OPTIONS = SUB_LEVEL_VALUES.map((val, i) => ({
    value: val,
    label: t(`course.subLevel${i + 1}`),
  }));

  // ─── Translation helpers for level/sub_level (DB stores Arabic, need to translate for English locale) ───
  const translateLevel = (level: string): string => {
    const idx = LEVEL_VALUES.indexOf(level as typeof LEVEL_VALUES[number]);
    if (idx !== -1) return t(`course.level${idx + 1}`);
    // Fallback: return as-is if not a known value
    return level;
  };
  const translateSubLevel = (subLevel: string): string => {
    const idx = SUB_LEVEL_VALUES.indexOf(subLevel as typeof SUB_LEVEL_VALUES[number]);
    if (idx !== -1) return t(`course.subLevel${idx + 1}`);
    return subLevel;
  };

  // ─── App store ───
  const { setSelectedSubjectId: setStoreSelectedSubjectId } = useAppStore();

  // ─── Data state ───
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [loadingSubjects, setLoadingSubjects] = useState(true);
  const [teacherNames, setTeacherNames] = useState<Record<string, string>>({});

  // ─── Copy code state ───
  const [copiedCodeId, setCopiedCodeId] = useState<string | null>(null);

  // ─── Enrollment status map (student only) ───
  const [enrollmentStatuses, setEnrollmentStatuses] = useState<Record<string, string>>({});
  // Courses of this student that were refunded in full (their enrollment is closed).
  const [refundedSubjectIds, setRefundedSubjectIds] = useState<Set<string>>(new Set());
  const [subscriptions, setSubscriptions] = useState<Record<string, SubscriptionInfo>>({});

  // ─── Create subject modal ───
  const [createSubjectOpen, setCreateSubjectOpen] = useState(false);
  // v73: available courses dialog for students (subscribe to teacher's other courses)
  const [availableCoursesOpen, setAvailableCoursesOpen] = useState(false);
  const [availableCoursesData, setAvailableCoursesData] = useState<{
    available_courses: Array<{ id: string; name: string; price: number; currency: string; level: string | null; sub_level: string | null; teacher_name: string | null; teacher_id?: string | null }>;
    owned_subject_ids?: string[];
    subscriptions: Array<{ subject_id: string; current_period_end: string | null }>;
  } | null>(null);
  const [subscribingCourseId, setSubscribingCourseId] = useState<string | null>(null);
  // v92+ — expanded teacher groups in available courses modal
  const [expandedTeacherIds, setExpandedTeacherIds] = useState<Set<string>>(new Set());
  // v93+ — multi-select for batch subscription
  const [selectedAvailableCourseIds, setSelectedAvailableCourseIds] = useState<Set<string>>(new Set());
  // v113: subscription plan selection per subject (subjectId → planId)
  const [subjectPlans, setSubjectPlans] = useState<Record<string, Array<{ id: string; period_type: string; period_label: string; duration_days: number; price: number; currency: string }>>>({});
  const [selectedPlanIds, setSelectedPlanIds] = useState<Record<string, string>>({});
  const [newSubjectName, setNewSubjectName] = useState('');
  const [newSubjectTerm, setNewSubjectTerm] = useState('');
  const [newSubjectDesc, setNewSubjectDesc] = useState('');
  const [newSubjectColor, setNewSubjectColor] = useState(SUBJECT_COLORS[0]);
  const [newSubjectLevel, setNewSubjectLevel] = useState('');
  const [newSubjectSubLevel, setNewSubjectSubLevel] = useState('');
  const [newSubjectPrice, setNewSubjectPrice] = useState('0');
  // v116: in-create-subject subscription plans. Each plan has
  // period_type/period_label/duration_days/price. The teacher can
  // add up to 4 plans (monthly/term/yearly/custom). When the subject
  // is created, we INSERT all plans + set subject.price = monthly
  // plan's price (or 0 if no monthly plan).
  const [newSubjectPlans, setNewSubjectPlans] = useState<
    Array<{ period_type: 'monthly' | 'term' | 'yearly' | 'custom'; period_label: string; duration_days: number; price: string }>
  >([
    { period_type: 'monthly', period_label: '', duration_days: 30, price: '0' },
  ]);
  const [creatingSubject, setCreatingSubject] = useState(false);
  const [newSubjectThumb, setNewSubjectThumb] = useState<File | null>(null);
  const newSubjectThumbRef = useRef<HTMLInputElement>(null);

  // ─── Join by code modal (student only) ───
  const [joinCodeOpen, setJoinCodeOpen] = useState(false);
  // Teacher code of the last search inside the available-courses dialog. It is sent to
  // link-teacher at the buy tap so the orders API finds its 'prospect' row (grants nothing).
  const [lookupTeacherCode, setLookupTeacherCode] = useState('');
  const [joinCodeInput, setJoinCodeInput] = useState('');
  const [joiningSubject, setJoiningSubject] = useState(false);
  const [subjectPreview, setSubjectPreview] = useState<{ id: string; name: string; description?: string; color: string; teacher_name?: string; price?: number; currency?: string } | null>(null);
  // ─── Payment Summary dialog state (Phase 14: student checkout) ───
  // Holds the pending order info to display in the Payment Summary dialog.
  // The dialog is opened AFTER the order is created (POST /api/student/orders)
  // and the user must explicitly click "Pay Now" to call /api/student/orders/[id]/pay.
  //
  // Phase 14.1 (multi-subject): when the student selects multiple paid
  // courses, we open the dialog in MULTI-SESSION mode. We pass
  // `sessionItems` + `sessionId` (created via createCheckoutSession).
  const [paymentSummaryOrder, setPaymentSummaryOrder] = useState<PaymentSummaryOrder | null>(null);
  const [paymentSummaryOpen, setPaymentSummaryOpen] = useState(false);
  // Multi-subject session state — when set, the dialog renders in
  // multi-item mode showing all the session's items + total.
  const [sessionItems, setSessionItems] = useState<import('@/lib/student/payment-action').CheckoutSessionItem[] | null>(null);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [searchingSubject, setSearchingSubject] = useState(false);

  // ─── Cancel / Leave loading state ───
  const [leavingSubjectId, setLeavingSubjectId] = useState<string | null>(null);
  // Smart card action: inside the refund request window the card offers a
  // request instead of leaving the course.
  const refund = useRefundEligibility(role === 'student');
  const [leaveConfirmOpen, setLeaveConfirmOpen] = useState<{ subjectId: string; subjectName: string } | null>(null);

  // ─── Filter state ───
  const [filterLevel, setFilterLevel] = useState<string>('');
  const [filterSubLevel, setFilterSubLevel] = useState<string>('');
  const [filterPaused, setFilterPaused] = useState<'all' | 'active' | 'paused'>('all');
  const [filterCategory, setFilterCategory] = useState<string>('');

  // Filters block collapsed/expanded. Closed by default on phones, open on
  // desktop, and the user's last choice is remembered.
  const [filtersOpen, setFiltersOpen] = useState<boolean>(() => {
    if (typeof window === 'undefined') return true;
    try {
      const saved = window.localStorage.getItem('attendo-subjects-filters-open');
      if (saved !== null) return saved === '1';
    } catch {
      // storage unavailable
    }
    return window.matchMedia('(min-width: 640px)').matches;
  });
  const toggleFilters = () => {
    setFiltersOpen((open) => {
      const next = !open;
      try {
        window.localStorage.setItem('attendo-subjects-filters-open', next ? '1' : '0');
      } catch {
        // storage unavailable
      }
      return next;
    });
  };
  const activeFilterCount =
    role === 'teacher'
      ? (filterLevel ? 1 : 0) + (filterSubLevel ? 1 : 0) + (filterPaused !== 'all' ? 1 : 0) + (filterCategory ? 1 : 0)
      : filterPaused !== 'all'
        ? 1
        : 0;
  const clearAllFilters = () => {
    setFilterLevel('');
    setFilterSubLevel('');
    setFilterPaused('all');
    setFilterCategory('');
  };

  // v130: Student per-course suspension state
  // Set of subject IDs the student is suspended from
  const [suspendedSubjectIds, setSuspendedSubjectIds] = useState<Set<string>>(new Set());

  // ─── Categories view state ───
  // Default: show all courses; user can toggle to categories view
  const [categoriesView, setCategoriesView] = useState(false);

  // ─── Categories state ───
  const [categories, setCategories] = useState<Category[]>([]);
  const [categoryModalOpen, setCategoryModalOpen] = useState(false);
  const [editingCategory, setEditingCategory] = useState<Category | null>(null);
  const [newCategoryNameAr, setNewCategoryNameAr] = useState('');
  const [newCategoryNameEn, setNewCategoryNameEn] = useState('');
  const [newCategoryColor, setNewCategoryColor] = useState(SUBJECT_COLORS[0]);
  const [savingCategory, setSavingCategory] = useState(false);
  const [deleteCategoryConfirm, setDeleteCategoryConfirm] = useState<Category | null>(null);
  const [deletingCategory, setDeletingCategory] = useState(false);

  // ─── Create subject: category ───
  const [newSubjectCategory, setNewSubjectCategory] = useState<string>('');

  // ─── Refs for stable real-time callbacks ───
  const fetchSubjectsRef = useRef<((forceRefresh?: boolean, silent?: boolean) => Promise<void>) | undefined>(undefined);

  // ─── Helper: get category display name based on locale ───
  const getCategoryName = useCallback((cat: Category): string => {
    return locale === 'ar' ? cat.name_ar : cat.name_en || cat.name_ar;
  }, [locale]);

  // ─── Enrollment ID → Subject ID mapping (student only, for surgical Realtime DELETE) ───
  const enrollmentIdMapRef = useRef<Record<string, string>>({});
  // A student's course list comes from queries that need the session to be live. Right
  // after sign-in they can come back empty for a beat, so an empty answer is retried
  // instead of being cached and shown as "no courses".
  const emptyRetryRef = useRef(0);

  // v130: Fetch student's per-course suspensions (student only)
  // Populates suspendedSubjectIds set — used for:
  // 1. Showing ban icon on course cards
  // 2. Including suspended courses in the "paused" filter
  useEffect(() => {
    if (role !== 'student') return;
    let cancelled = false;
    const fetchRefunded = async () => {
      try {
        const res = await dedupedGet('/api/student/refunded-subjects', await getCachedAuthHeaders());
        const json = await res.json();
        if (cancelled) return;
        if (json.success && Array.isArray(json.subject_ids)) setRefundedSubjectIds(new Set<string>(json.subject_ids));
      } catch { /* non-fatal */ }
    };
    const fetchSuspensions = async () => {
      try {
        const res = await dedupedGet('/api/student/suspensions', await getCachedAuthHeaders());
        const json = await res.json();
        if (cancelled) return;
        if (json.success && json.by_course) {
          const ids = new Set<string>(
            (json.by_course as Array<{ subject_id: string }>).map(c => c.subject_id)
          );
          setSuspendedSubjectIds(ids);
        }
      } catch { /* non-fatal */ }
    };
    fetchSuspensions();
    fetchRefunded();
    const interval = setInterval(fetchSuspensions, 60000);
    return () => { cancelled = true; clearInterval(interval); };
  }, [role]);

  // -------------------------------------------------------
  // Fetch teacher names (student only, non-blocking)
  // -------------------------------------------------------
  const fetchTeacherNames = useCallback(async (subjectsList: Subject[]): Promise<Record<string, string> | undefined> => {
    if (role !== 'student') return;
    try {
      const teacherIds = [...new Set(subjectsList.map((s) => s.teacher_id).filter(Boolean))];
      if (teacherIds.length > 0) {
        const { data: teachers, error: tError } = await supabase
          .from('users_public')
          .select('id, name, title_id, gender, role')
          .in('id', teacherIds);
        if (tError) {
          console.error('Error fetching teacher names:', tError.message);
          return;
        }
        if (teachers) {
          const nameMap: Record<string, string> = {};
          (teachers as { id: string; name: string; title_id?: string | null; gender?: string | null; role?: string | null }[]).forEach((teacher) => {
            nameMap[teacher.id] = formatNameWithTitle(teacher.name, teacher.role, teacher.title_id, teacher.gender, t);
          });
          setTeacherNames(nameMap);
          return nameMap;
        }
      }
    } catch (err) {
      console.error('Fetch teacher names error:', err);
    }
    return undefined;
  }, [role]);

  // -------------------------------------------------------
  // Fetch subjects — OPTIMIZED: parallel queries + cache
  // -------------------------------------------------------
  const fetchSubjects = useCallback(async (forceRefresh = false, silent = false) => {
    // Check cache first (skip if forceRefresh is true)
    const cacheKey = `${profile.id}-${role}`;
    if (!forceRefresh) {
      const cached = subjectsCache.get(cacheKey);
      if (cached && Date.now() - cached.timestamp < SUBJECTS_CACHE_TTL) {
        setSubjects(cached.data);
        setTeacherNames(cached.teacherNames);
        setEnrollmentStatuses(cached.enrollmentStatuses);
        setSubscriptions(cached.subscriptions || {});
        setLoadingSubjects(false);
        return;
      }
    }

    if (!silent) setLoadingSubjects(true);
    try {
      if (role === 'teacher') {
        // Run both queries in parallel
        const [ownedResult, coTeacherResult] = await Promise.all([
          supabase
            .from('subjects')
            .select('*')
            .eq('teacher_id', profile.id)
            .order('created_at', { ascending: false }),
          supabase
            .from('subject_teachers')
            .select('subject_id, role')
            .eq('teacher_id', profile.id)
            .eq('role', 'co_teacher'),
        ]);

        // Process owned subjects. ownedSubjects stays null when the fetch
        // failed: keep the list already on screen instead of flashing an
        // empty state on a transient error.
        let ownedSubjects: Subject[] | null = null;
        if (ownedResult.error) {
          console.error('Error fetching owned subjects:', ownedResult.error.message, ownedResult.error.code, ownedResult.error.details);
          if (isAuthError(ownedResult.error)) {
            const refreshed = await tryRefreshSession();
            if (refreshed) {
              const retry = await supabase
                .from('subjects')
                .select('*')
                .eq('teacher_id', profile.id)
                .order('created_at', { ascending: false });
              if (!retry.error) ownedSubjects = (retry.data as Subject[]) || [];
            }
          }
        } else {
          ownedSubjects = (ownedResult.data as Subject[]) || [];
        }
        if (ownedSubjects === null) {
          // Fetch failed — do not wipe the current list.
          setLoadingSubjects(false);
          return;
        }

        // Mark owned subjects
        ownedSubjects = ownedSubjects.map(s => ({ ...s, is_co_teacher: false }));

        // Process co-taught subjects — separate query to avoid PostgREST JOIN (PGRST200)
        let coTaughtSubjects: Subject[] = [];
        if (!coTeacherResult.error && coTeacherResult.data && coTeacherResult.data.length > 0) {
          const coSubjectIds = (coTeacherResult.data as { subject_id: string }[]).map(e => e.subject_id);
          const { data: coSubjectData } = await supabase
            .from('subjects')
            .select('*')
            .in('id', coSubjectIds);
          if (coSubjectData) {
            for (const subject of coSubjectData as Subject[]) {
              if (!ownedSubjects.find(s => s.id === subject.id)) {
                coTaughtSubjects.push({ ...subject, is_co_teacher: true });
              }
            }
          }
        }

        // Combine and sort: owned first, then co-taught
        const allSubjects = [...ownedSubjects, ...coTaughtSubjects];
        setSubjects(allSubjects);

        // Save to cache (teacher branch — no subscriptions field used,
        // but the cache type requires it, so set an empty object)
        subjectsCache.set(cacheKey, {
          data: allSubjects,
          teacherNames: {},
          enrollmentStatuses: {},
          subscriptions: {},
          timestamp: Date.now(),
        });
      } else {
        // Student: two separate queries to avoid PostgREST JOIN (PGRST200)
        const { data: enrollmentData, error: enrollmentError } = await supabase
          .from('subject_students')
          .select('id, subject_id, status, enrollment_method, current_period_start, current_period_end, next_billing_at, monthly_price, enrolled_at, grant_expires_at')
          .eq('student_id', profile.id);

        // ALSO fetch pending orders (courses that the student has
        // ordered but the supervisor hasn't approved yet). These
        // should appear in the course list with a "pending approval"
        // badge so the student knows their payment is being processed.
        const { data: pendingOrdersData, error: pendingOrdersErr } = await supabase
          .from('orders')
          .select('id, subject_id, status, amount, currency, created_at')
          .eq('student_id', profile.id)
          .eq('status', 'pending')
          .order('created_at', { ascending: false });

        if (enrollmentError) {
          console.error('Error fetching enrolled subjects:', enrollmentError.message, enrollmentError.code);
        }

        // Merge enrollment data + pending orders into a unified list.
        // Build a Set of subject_ids that already have enrollment rows
        // (so we don't show the same subject twice — once as 'approved'
        // and once as 'pending order').
        const enrolledSubjectIds = new Set((enrollmentData ?? []).map((e: { subject_id: string }) => e.subject_id));
        // Pending orders for subjects NOT already enrolled — these are
        // the "pending approval" courses.
        const pendingOrdersForNewSubjects = (pendingOrdersData ?? []).filter(
          (o: { subject_id: string }) => !enrolledSubjectIds.has(o.subject_id)
        ) as Array<{ id: string; subject_id: string; status: string; amount: number; currency: string; created_at: string }>;

        // Combine: enrolled subjects + pending-order subjects (for fetching subject data)
        const allEnrollmentData = [
          ...(enrollmentData ?? []),
          ...pendingOrdersForNewSubjects.map(o => ({ id: o.id, subject_id: o.subject_id, status: 'pending_order' as string, enrollment_method: 'self_paid' as string, current_period_start: null, current_period_end: null, next_billing_at: null, monthly_price: Number(o.amount), enrolled_at: o.created_at })),
        ] as Array<{ id: string; subject_id: string; status?: string; enrollment_method?: string; current_period_start?: string | null; current_period_end?: string | null; next_billing_at?: string | null; monthly_price?: number | null; enrolled_at?: string | null }>;

        if (allEnrollmentData.length > 0) {
          // Fetch subjects separately using the subject_ids from enrollments
          const subjectIds = allEnrollmentData.map((e: { subject_id: string }) => e.subject_id);
          const { data: subjectData, error: subjectError } = await supabase
            .from('subjects')
            .select('*')
            .in('id', subjectIds);

          if (subjectError) {
            console.error('Error fetching subjects by IDs:', subjectError.message, subjectError.code);
          } else {
            // Build lookup map from subject data
            const subjectMap = new Map<string, Subject>();
            if (subjectData) {
              for (const s of subjectData as Subject[]) {
                subjectMap.set(s.id, s);
              }
            }

            // Build enrollment status map and enrollment ID map
            const statusMap: Record<string, string> = {};
            const subscriptionsMap: Record<string, {
              status: string;
              enrollment_method: string;
              period_start: string | null;
              period_end: string | null;
              next_billing_at: string | null;
              grant_expires_at: string | null;
              monthly_price: number | null;
              enrolled_at: string | null;
            }> = {};
            const subjectsList: Subject[] = [];
            const enrollmentMap: Record<string, string> = {};

            allEnrollmentData.forEach((e: {
              id: string;
              subject_id: string;
              status?: string;
              enrollment_method?: string;
              current_period_start?: string | null;
              current_period_end?: string | null;
              next_billing_at?: string | null;
              grant_expires_at?: string | null;
              monthly_price?: number | null;
              enrolled_at?: string | null;
            }) => {
              const subject = subjectMap.get(e.subject_id);
              if (subject) {
                subjectsList.push(subject);
                // status might be undefined if column doesn't exist yet
                statusMap[subject.id] = e.status || 'approved';
                subscriptionsMap[subject.id] = {
                  status: e.status || 'approved',
                  enrollment_method: e.enrollment_method || 'self_join',
                  period_start: e.current_period_start ?? null,
                  period_end: e.current_period_end ?? null,
                  next_billing_at: e.next_billing_at ?? null,
                  grant_expires_at: e.grant_expires_at ?? null,
                  monthly_price: e.monthly_price !== null && e.monthly_price !== undefined ? Number(e.monthly_price) : null,
                  enrolled_at: e.enrolled_at ?? null,
                };
                // Map enrollment ID → subject ID for Realtime DELETE handling
                if (e.id) enrollmentMap[e.id] = subject.id;
              }
            });

            setSubjects(subjectsList);
            setEnrollmentStatuses(statusMap);
            setSubscriptions(subscriptionsMap);
            enrollmentIdMapRef.current = enrollmentMap;

            // Save to cache (teacherNames will be updated after fetchTeacherNames completes)
            subjectsCache.set(cacheKey, {
              data: subjectsList,
              teacherNames: {},
              enrollmentStatuses: statusMap,
              subscriptions: subscriptionsMap,
              timestamp: Date.now(),
            });

            // Fetch teacher names separately (non-blocking)
            // Set loading to false first so subjects render immediately
            setLoadingSubjects(false);
            fetchTeacherNames(subjectsList).then((nameMap) => {
              if (nameMap) {
                // Update cache with teacher names
                const cached = subjectsCache.get(cacheKey);
                if (cached) {
                  cached.teacherNames = nameMap;
                }
              }
            });
            return; // Early return — loadingSubjects already set to false above
          }
        } else if (role === 'student' && emptyRetryRef.current < 2) {
          // Ask again before believing it: an empty read this early is usually a session
          // that has not settled yet, not a student without courses.
          emptyRetryRef.current += 1;
          window.setTimeout(() => { void fetchSubjectsRef.current?.(true, true); }, 700);
          return;
        } else {
          // No enrollment data AND no pending orders → empty list.
          // Never cached: an empty answer is exactly what a late session looks like.
          setSubjects([]);
          setEnrollmentStatuses({});
          setSubscriptions({});
          enrollmentIdMapRef.current = {};
        }
      }
    } catch (err) {
      console.error('Fetch subjects error:', err);
    } finally {
      setLoadingSubjects(false);
    }
  }, [profile.id, role, fetchTeacherNames]);

  // ─── Keep ref updated for stable real-time callbacks ───
  useEffect(() => {
    fetchSubjectsRef.current = fetchSubjects;
  }, [fetchSubjects]);

  // -------------------------------------------------------
  // Initial data load — force refresh to bypass stale cache on remount
  // -------------------------------------------------------
  useEffect(() => {
    fetchSubjects(true);
  }, [fetchSubjects]);

  // -------------------------------------------------------
  // Students: realtime does not reliably deliver a course that was deleted by its
  // teacher (the enrollment rows go away through a cascade), so re-read the list
  // quietly when the app comes back to the foreground, goes online, and every minute.
  // -------------------------------------------------------
  useEffect(() => {
    if (role !== 'student') return;
    const refresh = () => { fetchSubjectsRef.current?.(true, true); };
    const onVisible = () => { if (document.visibilityState === 'visible') refresh(); };
    const timer = setInterval(() => { if (document.visibilityState === 'visible') refresh(); }, 60000);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', refresh);
    window.addEventListener('online', refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', refresh);
      window.removeEventListener('online', refresh);
    };
  }, [role]);

  // -------------------------------------------------------
  // Real-time subscription for subjects — SURGICAL updates
  // -------------------------------------------------------
  useEffect(() => {
    const cacheKey = `${profile.id}-${role}`;

    if (role === 'teacher') {
      // ─── Teacher: subscribe to subjects table for instant CRUD ───
      const channel = supabase
        .channel(`subjects-${profile.id}`)
        .on(
          'postgres_changes',
          {
            event: '*',
            schema: 'public',
            table: 'subjects',
            filter: `teacher_id=eq.${profile.id}`,
          },
          (payload) => {
            const eventType = payload.eventType as 'INSERT' | 'UPDATE' | 'DELETE';
            const newRecord = payload.new as Subject | null;
            const oldRecord = payload.old as { id: string } | null;

            if (eventType === 'INSERT' && newRecord) {
              setSubjects(prev => {
                const exists = prev.some(s => s.id === newRecord.id);
                if (exists) return prev;
                return [{ ...newRecord, is_co_teacher: false } as Subject, ...prev];
              });
              subjectsCache.delete(cacheKey);
            } else if (eventType === 'UPDATE' && newRecord) {
              setSubjects(prev => prev.map(s =>
                s.id === newRecord.id
                  ? { ...newRecord, is_co_teacher: s.is_co_teacher } as Subject
                  : s
              ));
              subjectsCache.delete(cacheKey);
            } else if (eventType === 'DELETE' && oldRecord) {
              setSubjects(prev => prev.filter(s => s.id !== oldRecord.id));
              subjectsCache.delete(cacheKey);
            } else {
              // Fallback for unknown events
              fetchSubjectsRef.current?.(true);
            }
          }
        )
        .subscribe();

      return () => {
        supabase.removeChannel(channel);
      };
    }

    // ─── Student: subscribe to subject_students for enrollment changes ───
    const enrollmentChannel = supabase
      .channel(`student-subjects-${profile.id}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'subject_students',
          filter: `student_id=eq.${profile.id}`,
        },
        (payload) => {
          const eventType = payload.eventType as 'INSERT' | 'UPDATE' | 'DELETE';
          const newRecord = payload.new as { id: string; subject_id: string; status: string } | null;
          const oldRecord = payload.old as { id: string } | null;

          if (eventType === 'INSERT' && newRecord) {
            // New enrollment — fetch the subject data and add to state
            const subjectId = newRecord.subject_id;
            supabase
              .from('subjects')
              .select('*')
              .eq('id', subjectId)
              .single()
              .then(({ data }) => {
                if (data) {
                  setSubjects(prev => {
                    const exists = prev.some(s => s.id === data.id);
                    if (exists) return prev;
                    return [data as Subject, ...prev];
                  });
                  setEnrollmentStatuses(prev => ({
                    ...prev,
                    [subjectId]: newRecord.status || 'pending'
                  }));
                  enrollmentIdMapRef.current = {
                    ...enrollmentIdMapRef.current,
                    [newRecord.id]: subjectId
                  };
                  fetchTeacherNames([data as Subject]);
                }
              });
            subjectsCache.delete(cacheKey);
          } else if (eventType === 'UPDATE' && newRecord) {
            // Enrollment status changed (e.g., approved/rejected)
            setEnrollmentStatuses(prev => ({
              ...prev,
              [newRecord.subject_id]: newRecord.status || 'approved'
            }));
            subjectsCache.delete(cacheKey);
          } else if (eventType === 'DELETE' && oldRecord) {
            // Enrollment removed — look up subject ID from our mapping
            const subjectId = enrollmentIdMapRef.current[oldRecord.id];
            if (subjectId) {
              setSubjects(prev => prev.filter(s => s.id !== subjectId));
              setEnrollmentStatuses(prev => {
                const updated = { ...prev };
                delete updated[subjectId];
                return updated;
              });
              // Clean up the enrollment map
              const newMap = { ...enrollmentIdMapRef.current };
              delete newMap[oldRecord.id];
              enrollmentIdMapRef.current = newMap;
            } else {
              // Fallback if mapping not found
              fetchSubjectsRef.current?.(true);
            }
            subjectsCache.delete(cacheKey);
          } else {
            fetchSubjectsRef.current?.(true);
          }
        }
      )
      .subscribe();

    // ─── Student: also subscribe to subjects table for data changes by teacher ───
    // When a teacher updates a course name/description/color, students see it instantly.
    // When a teacher or admin deletes a course, students see it removed instantly.
    const subjectsDataChannel = supabase
      .channel(`student-subjects-data-${profile.id}`)
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'subjects',
        },
        (payload) => {
          const newRecord = payload.new as Subject | null;
          if (!newRecord) return;
          // Only update if this subject is in the student's enrolled list
          setSubjects(prev => {
            const idx = prev.findIndex(s => s.id === newRecord.id);
            if (idx === -1) return prev; // Not in our list, ignore
            const updated = [...prev];
            updated[idx] = { ...updated[idx], ...newRecord } as Subject;
            subjectsCache.delete(cacheKey);
            return updated;
          });
        }
      )
      .on(
        'postgres_changes',
        {
          event: 'DELETE',
          schema: 'public',
          table: 'subjects',
        },
        (payload) => {
          const oldRecord = payload.old as { id: string } | null;
          if (!oldRecord) return;
          // Only remove if this subject is in the student's enrolled list
          setSubjects(prev => {
            const exists = prev.some(s => s.id === oldRecord.id);
            if (!exists) return prev; // Not in our list, ignore
            subjectsCache.delete(cacheKey);
            return prev.filter(s => s.id !== oldRecord.id);
          });
          setEnrollmentStatuses(prev => {
            if (!(oldRecord.id in prev)) return prev;
            const updated = { ...prev };
            delete updated[oldRecord.id];
            return updated;
          });
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(enrollmentChannel);
      supabase.removeChannel(subjectsDataChannel);
    };
  }, [profile.id, role, fetchTeacherNames]);

  // -------------------------------------------------------
  // Listen for subject-deleted events from course-page
  // for instant removal without waiting for Realtime
  // -------------------------------------------------------
  useEffect(() => {
    const handleSubjectDeleted = (e: Event) => {
      const { subjectId } = (e as CustomEvent).detail;
      if (subjectId) {
        setSubjects(prev => prev.filter(s => s.id !== subjectId));
      }
    };
    window.addEventListener('subject-deleted', handleSubjectDeleted);
    return () => window.removeEventListener('subject-deleted', handleSubjectDeleted);
  }, []);

  // -------------------------------------------------------
  // Listen for subject-pause-changed events from course-page
  // for instant pause/unpause updates without waiting for Realtime
  // Uses both CustomEvent (same-tab) and BroadcastChannel (cross-tab)
  // -------------------------------------------------------
  useEffect(() => {
    const handlePauseChanged = (e: Event) => {
      const { subjectId, isPaused } = (e as CustomEvent).detail;
      if (subjectId && typeof isPaused === 'boolean') {
        setSubjects(prev => prev.map(s =>
          s.id === subjectId ? { ...s, is_paused: isPaused } : s
        ));
      }
    };
    window.addEventListener('subject-pause-changed', handlePauseChanged);

    // Cross-tab sync via BroadcastChannel
    let bc: BroadcastChannel | null = null;
    try {
      bc = new BroadcastChannel('subject-pause-sync');
      bc.addEventListener('message', (e: MessageEvent) => {
        const { subjectId, isPaused } = e.data || {};
        if (subjectId && typeof isPaused === 'boolean') {
          setSubjects(prev => prev.map(s =>
            s.id === subjectId ? { ...s, is_paused: isPaused } : s
          ));
        }
      });
    } catch { /* BroadcastChannel not supported */ }

    return () => {
      window.removeEventListener('subject-pause-changed', handlePauseChanged);
      bc?.close();
    };
  }, []);

  // -------------------------------------------------------
  // Copy join code to clipboard
  // -------------------------------------------------------
  const handleCopyCode = useCallback((code: string, subjectId: string) => {
    navigator.clipboard.writeText(code).then(() => {
      setCopiedCodeId(subjectId);
      toast.success(t('common.copied'));
      setTimeout(() => setCopiedCodeId(null), 2000);
    });
  }, []);

  // -------------------------------------------------------
  // Create subject — OPTIMIZED: no getSession(), no redundant fetch
  // -------------------------------------------------------
  const handleCreateSubject = async () => {
    const name = newSubjectName.trim();
    if (!name) {
      toast.error(t('course.subjectName') + ': ' + t('common.required'));
      return;
    }

    // v116: validate plans — at least one plan, prices must be >= 0.
    if (newSubjectPlans.length === 0) {
      toast.error(t('subjectsSection.planRequired'));
      return;
    }
    for (const p of newSubjectPlans) {
      const pprice = Number(p.price);
      if (isNaN(pprice) || pprice < 0) {
        toast.error(t('subjectsSection.planInvalidPrice', { period: p.period_type }));
        return;
      }
      if (p.duration_days <= 0 || p.duration_days > 3650) {
        toast.error(t('subjectsSection.planInvalidDuration', { period: p.period_type }));
        return;
      }
    }
    // Each period_type must be unique (UNIQUE constraint in DB).
    const types = newSubjectPlans.map(p => p.period_type);
    if (new Set(types).size !== types.length) {
      toast.error(t('subjectsSection.planDuplicateType'));
      return;
    }

    // v116: subject.price is now derived from the monthly plan's price
    // (or 0 if no monthly plan). The teacher no longer sets it directly.
    const monthlyPlan = newSubjectPlans.find(p => p.period_type === 'monthly');
    const derivedSubjectPrice = monthlyPlan ? Math.max(0, Number(monthlyPlan.price) || 0) : 0;

    setCreatingSubject(true);
    try {
      const joinCode = generateJoinCode();

      // Upload thumbnail first (if provided)
      let thumbnailUrl: string | null = null;
      if (newSubjectThumb) {
        const ext = newSubjectThumb.name.split('.').pop() || 'jpg';
        const thumbPath = `${profile.id}/thumbnails/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
        const { error: thumbError } = await supabase.storage
          .from('video-files')
          .upload(thumbPath, newSubjectThumb, { cacheControl: '3600', upsert: false });
        if (thumbError) {
          console.error('Thumbnail upload error:', thumbError);
          // Non-fatal — continue without thumbnail
        } else {
          const { data: urlData } = supabase.storage.from('video-files').getPublicUrl(thumbPath);
          thumbnailUrl = urlData.publicUrl;
        }
      }

      let { data, error } = await supabase
        .from('subjects')
        .insert({
          teacher_id: profile.id,
          name,
          description: newSubjectDesc.trim() || null,
          color: newSubjectColor,
          join_code: joinCode,
          level: newSubjectLevel || null,
          sub_level: newSubjectSubLevel || null,
          category_id: newSubjectCategory || null,
          thumbnail_url: thumbnailUrl,
          price: derivedSubjectPrice,
          currency: 'EGP',
          term_label: newSubjectTerm.trim() || null,
        })
        .select()
        .single();

      // If RLS/auth error, try refreshing the session and retry once
      if (error && isAuthError(error)) {
        console.warn('Auth error creating subject, refreshing session...');
        const refreshed = await tryRefreshSession();
        if (refreshed) {
          const retry = await supabase
            .from('subjects')
            .insert({
              teacher_id: profile.id,
              name,
              description: newSubjectDesc.trim() || null,
              color: newSubjectColor,
              join_code: joinCode,
              level: newSubjectLevel || null,
              sub_level: newSubjectSubLevel || null,
              category_id: newSubjectCategory || null,
              thumbnail_url: thumbnailUrl,
              price: derivedSubjectPrice,
              currency: 'EGP',
              term_label: newSubjectTerm.trim() || null,
            })
            .select()
            .single();
          data = retry.data;
          error = retry.error;
        }
      }

      if (error) {
        console.error('Create subject error:', error.message, error.code, error.details, error.hint);
        if (isAuthError(error)) {
          toast.error(t('common.accessDenied'));
        } else if (error.code === '23503') {
          toast.error(t('common.unexpectedError'));
        } else {
          toast.error(t('common.unexpectedError'));
        }
      } else {
        // v116: insert all subscription plans for the new subject.
        // Use the authenticated supabase client (RLS allows the
        // teacher to insert plans for their own subject).
        const subjectId = (data as { id: string }).id;
        const plansInsert = newSubjectPlans.map((p, idx) => ({
          subject_id: subjectId,
          period_type: p.period_type,
          period_label: p.period_label.trim(),
          duration_days: p.duration_days,
          price: Math.max(0, Number(p.price) || 0),
          currency: 'EGP',
          is_active: true,
          sort_order: idx,
        }));
        if (plansInsert.length > 0) {
          const { error: plansErr } = await supabase
            .from('subject_subscription_plans')
            .insert(plansInsert);
          if (plansErr) {
            // Subject was created but plans failed — log loudly but
            // don't fail the whole operation. The teacher can add
            // plans later from the subscription-plans section.
            console.error('Plans insert failed (subject already created):', plansErr.message);
            toast.warning(t('subjectsSection.plansPartialFail'));
          }
        }

        toast.success(t('course.subjectCreated'));
        setCreateSubjectOpen(false);
        setNewSubjectName('');
        setNewSubjectDesc('');
        setNewSubjectTerm('');
        setNewSubjectColor(SUBJECT_COLORS[0]);
        setNewSubjectLevel('');
        setNewSubjectSubLevel('');
        setNewSubjectPrice('0');
        // v116: reset plans to default (1 monthly plan with price 0)
        setNewSubjectPlans([{ period_type: 'monthly', period_label: '', duration_days: 30, price: '0' }]);
        setNewSubjectCategory('');
        setNewSubjectThumb(null);
        if (newSubjectThumbRef.current) newSubjectThumbRef.current.value = '';

        // Optimistic update — the real-time INSERT event for this same row
        // usually arrives before the insert response resolves, so dedupe by
        // id or the new subject would render twice until the next fetch.
        if (data) {
          const created = data as Subject;
          setSubjects((prev) =>
            prev.some((s) => s.id === created.id) ? prev : [created, ...prev]
          );
          // Keep the module cache coherent so a non-forced read within the
          // TTL does not serve the pre-creation list.
          const ck = `${profile.id}-${role}`;
          const cached = subjectsCache.get(ck);
          if (cached && !cached.data.some((s) => s.id === created.id)) {
            subjectsCache.set(ck, { ...cached, data: [created, ...cached.data], timestamp: Date.now() });
          }
        }
      }
    } catch (err) {
      console.error('Create subject catch error:', err);
      toast.error(t('common.unexpectedError'));
    } finally {
      setCreatingSubject(false);
    }
  };

  // ─── Keep auth cache fresh ───
  // Initialize the auth state listener so the token cache stays up-to-date.
  // This prevents getSession() from hanging on mobile/PWA after backgrounding.
  useEffect(() => {
    initAuthCacheListener();
  }, []);

  // -------------------------------------------------------
  // Fetch categories (teacher only)
  // -------------------------------------------------------
  const fetchCategories = useCallback(async () => {
    if (role !== 'teacher') return;
    try {
      const { data, error } = await supabase
        .from('categories')
        .select('*')
        .eq('teacher_id', profile.id)
        .order('name_ar', { ascending: true });
      if (error) {
        console.error('Error fetching categories:', error.message);
      } else {
        setCategories((data as Category[]) || []);
      }
    } catch (err) {
      console.error('Fetch categories error:', err);
    }
  }, [role, profile.id]);

  useEffect(() => {
    fetchCategories();
  }, [fetchCategories]);

  // -------------------------------------------------------
  // Real-time subscription for categories — instant updates
  // -------------------------------------------------------
  useEffect(() => {
    if (role !== 'teacher') return;
    const channel = supabase
      .channel(`categories-realtime-${profile.id}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'categories', filter: `teacher_id=eq.${profile.id}` }, (payload) => {
        const newCat = payload.new as Category;
        if (newCat) {
          setCategories(prev => {
            if (prev.some(c => c.id === newCat.id)) return prev;
            return [...prev, newCat];
          });
        }
      })
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'categories', filter: `teacher_id=eq.${profile.id}` }, (payload) => {
        const updated = payload.new as Category;
        if (updated) {
          setCategories(prev => prev.map(c => c.id === updated.id ? updated : c));
        }
      })
      .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'categories' }, (payload) => {
        const old = payload.old as { id: string };
        if (old?.id) {
          setCategories(prev => prev.filter(c => c.id !== old.id));
        }
      })
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [role, profile.id]);

  // -------------------------------------------------------
  // Category CRUD handlers
  // -------------------------------------------------------
  const handleSaveCategory = async () => {
    const nameAr = newCategoryNameAr.trim();
    const nameEn = newCategoryNameEn.trim();
    if (!nameAr && !nameEn) {
      toast.error(t('subjects.categoryNameAr') + ': ' + t('common.required'));
      return;
    }
    setSavingCategory(true);
    try {
      if (editingCategory) {
        // Update
        const { error } = await supabase
          .from('categories')
          .update({ name_ar: nameAr, name_en: nameEn, color: newCategoryColor })
          .eq('id', editingCategory.id);
        if (error) {
          console.error('Update category error:', error);
          toast.error(t('subjects.categoryUpdateFailed'));
        } else {
          toast.success(t('subjects.categoryUpdated'));
          setCategories(prev => prev.map(c => c.id === editingCategory.id ? { ...c, name_ar: nameAr, name_en: nameEn, color: newCategoryColor } : c));
          setCategoryModalOpen(false);
          setEditingCategory(null);
        }
      } else {
        // Create
        const { data, error } = await supabase
          .from('categories')
          .insert({ teacher_id: profile.id, name_ar: nameAr, name_en: nameEn, color: newCategoryColor })
          .select()
          .single();
        if (error) {
          console.error('Create category error:', error);
          toast.error(t('subjects.categoryAddFailed'));
        } else {
          toast.success(t('subjects.categoryAdded'));
          if (data) setCategories(prev => [...prev, data as Category]);
          setCategoryModalOpen(false);
        }
      }
    } catch {
      toast.error(t('common.unexpectedError'));
    } finally {
      setSavingCategory(false);
      setNewCategoryNameAr('');
      setNewCategoryNameEn('');
      setNewCategoryColor(SUBJECT_COLORS[0]);
    }
  };

  const handleDeleteCategory = async () => {
    if (!deleteCategoryConfirm) return;
    setDeletingCategory(true);
    try {
      const { error } = await supabase
        .from('categories')
        .delete()
        .eq('id', deleteCategoryConfirm.id);
      if (error) {
        console.error('Delete category error:', error);
        toast.error(t('subjects.categoryDeleteFailed'));
      } else {
        toast.success(t('subjects.categoryDeleted'));
        setCategories(prev => prev.filter(c => c.id !== deleteCategoryConfirm.id));
        // Clear category filter if the deleted category was selected
        if (filterCategory === deleteCategoryConfirm.id) setFilterCategory('');
        if (newSubjectCategory === deleteCategoryConfirm.id) setNewSubjectCategory('');
        setDeleteCategoryConfirm(null);
      }
    } catch {
      toast.error(t('common.unexpectedError'));
    } finally {
      setDeletingCategory(false);
    }
  };

  const openEditCategory = (cat: Category) => {
    setEditingCategory(cat);
    setNewCategoryNameAr(cat.name_ar);
    setNewCategoryNameEn(cat.name_en);
    setNewCategoryColor(cat.color || SUBJECT_COLORS[0]);
    setCategoryModalOpen(true);
  };

  const openNewCategory = () => {
    setEditingCategory(null);
    setNewCategoryNameAr('');
    setNewCategoryNameEn('');
    setNewCategoryColor(SUBJECT_COLORS[0]);
    setCategoryModalOpen(true);
  };

  const handleSearchSubject = async () => {
    const code = joinCodeInput.trim().toUpperCase();
    if (!code) {
      toast.error(t('dashboard.joinSubjectCode') + ': ' + t('common.required'));
      return;
    }
    // Guard against double-clicks / race conditions
    if (searchingSubject || joiningSubject) return;
    setSearchingSubject(true);
    setSubjectPreview(null);

    try {
      // Same lookup for every student (pending or active). A teacher code (T-…) lists that
      // teacher's open courses; any other code is a course code. Neither creates a link:
      // the 'prospect' row is written at the buy tap, the approved link after payment.
      const isTeacherCode = /^T-/i.test(code);
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 10000);
      const response = await fetch(
        `/api/student/activation/courses?${isTeacherCode ? 'teacher' : 'code'}=${encodeURIComponent(code)}`,
        { headers: await getCachedAuthHeaders(), signal: controller.signal },
      );
      clearTimeout(timeoutId);
      const data = await response.json();

      if (!response.ok || !data.success) {
        toast.error(data.error || t('course.subjectNotFound'));
        return;
      }

      const teacherName: string | null = data.teacher?.name ?? null;
      const found = ((data.courses ?? []) as Array<{ id: string; name: string; price: number; currency: string; level: string | null; sub_level: string | null; teacher_id?: string | null; teacher_name?: string | null }>)
        .map((c) => ({ ...c, teacher_name: c.teacher_name ?? teacherName }));
      setLookupTeacherCode(String(data.teacher?.teacher_code ?? ''));
      setSelectedAvailableCourseIds(new Set());
      setAvailableCoursesData((prev) => ({ ...(prev ?? { subscriptions: [] }), available_courses: found } as NonNullable<typeof prev>));
      if (found.length === 0) toast.info(t('subjectsSection.noAvailableCourses'));
    } catch (err: unknown) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        toast.error(t('common.connectionError'));
      } else {
        console.error('[handleSearchSubject] Unexpected error:', err);
        toast.error(t('common.unexpectedError'));
      }
    } finally {
      setSearchingSubject(false);
    }
  };

  // -------------------------------------------------------
  // Join subject by code - Step 2: Confirm enrollment
  // -------------------------------------------------------
  const handleConfirmJoinSubject = async () => {
    if (!subjectPreview) return;
    // Guard against double-clicks / race conditions
    if (joiningSubject || searchingSubject) return;
    setJoiningSubject(true);

    try {
      // Use AbortController with timeout to prevent infinite loading
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 10000);

      const response = await fetch('/api/join-subject', {
        method: 'POST',
        headers: await getCachedAuthHeaders(),
        body: JSON.stringify({ joinCode: joinCodeInput.trim().toUpperCase() }),
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      const data = await response.json();

      // v256: a paid course is not enrolled by its code — it goes through the
      // same pending order + payment dialog the available-courses flow uses.
      if (data?.requires_payment && subjectPreview) {
        const orderRes = await fetch('/api/student/orders', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...(await getCachedAuthHeaders()) },
          body: JSON.stringify({ subjectIds: [subjectPreview.id] }),
        });
        const orderJson = await orderRes.json();
        if (!orderJson.success) {
          toast.error(orderJson.error || t('common.unexpectedError'));
          return;
        }
        const paid = (orderJson.created_orders ?? []).find(
          (o: { status?: string; free?: boolean; amount?: number }) =>
            o.status === 'pending' && !o.free && Number(o.amount ?? 0) > 0,
        ) as
          | {
              id: string;
              amount?: number;
              grand_total?: number;
              currency?: string;
              base_amount?: number;
              fees_total?: number;
              fees_breakdown?: PaymentSummaryOrder['feesBreakdown'];
            }
          | undefined;
        if (paid) {
          setPaymentSummaryOrder({
            orderId: String(paid.id),
            subjectName: subjectPreview.name,
            amount: Number(paid.grand_total ?? paid.amount),
            currency: String(paid.currency ?? 'EGP'),
            baseAmount: Number(paid.base_amount ?? paid.amount),
            feesTotal: Number(paid.fees_total ?? 0),
            grandTotal: Number(paid.grand_total ?? paid.amount),
            feesBreakdown: paid.fees_breakdown ?? [],
          });
          setPaymentSummaryOpen(true);
          setSubjectPreview(null);
          setJoinCodeInput('');
          return;
        }
        // Free order (price 0) → nothing to pay, nothing to open.
        toast.success(orderJson.message || t('common.success'));
        return;
      }

      if (!response.ok || data.error) {
        toast.error(data.error || t('common.unexpectedError'));
        return;
      }

      toast.success(data.message || t('common.success'));

      // Optimistically add the subject to local state so it appears immediately
      if (subjectPreview) {
        const newSubject: Subject = {
          id: subjectPreview.id,
          name: subjectPreview.name,
          description: subjectPreview.description || '',
          color: subjectPreview.color,
          teacher_id: '', // will be filled on re-fetch
          join_code: '',
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          level: '',
          sub_level: '',
        };
        setSubjects(prev => [...prev, newSubject]);
        setEnrollmentStatuses(prev => ({ ...prev, [subjectPreview.id]: 'pending' }));
      }

      setJoinCodeOpen(false);
      setJoinCodeInput('');
      setSubjectPreview(null);

      // Immediate re-fetch to show updated data (forceRefresh to bypass cache after mutation)
      fetchSubjects(true);
    } catch (err: unknown) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        toast.error(t('common.connectionError'));
      } else {
        console.error('[handleConfirmJoinSubject] Unexpected error:', err);
        toast.error(t('common.unexpectedError'));
      }
    } finally {
      setJoiningSubject(false);
    }
  };

  // -------------------------------------------------------
  // Cancel / Dismiss / Leave subject (student only)
  // -------------------------------------------------------
  const handleSubjectAction = async (subjectId: string, action: 'cancel' | 'dismiss' | 'leave') => {
    // For 'leave', show confirmation first
    if (action === 'leave') {
      const subjectObj = subjects.find(s => s.id === subjectId);
      setLeaveConfirmOpen({ subjectId, subjectName: subjectObj?.name || t('course.coursePage') });
      return;
    }
    setLeavingSubjectId(subjectId);
    try {
      const headers = await getCachedAuthHeaders();
      const res = await fetch('/api/leave-subject', {
        method: 'POST',
        headers,
        body: JSON.stringify({ action, subjectId }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        toast.success(data.message);
        fetchSubjects(true); // forceRefresh after mutation
      } else {
        toast.error(data.error || t('common.unexpectedError'));
      }
    } catch {
      toast.error(t('common.unexpectedError'));
    } finally {
      setLeavingSubjectId(null);
    }
  };

  const handleConfirmLeave = async () => {
    if (!leaveConfirmOpen) return;
    const subjectId = leaveConfirmOpen.subjectId;
    setLeaveConfirmOpen(null);
    setLeavingSubjectId(subjectId);
    try {
      const headers = await getCachedAuthHeaders();
      const res = await fetch('/api/leave-subject', {
        method: 'POST',
        headers,
        body: JSON.stringify({ action: 'leave', subjectId }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        toast.success(data.message);
        fetchSubjects(true); // forceRefresh after mutation
      } else {
        toast.error(data.error || t('common.unexpectedError'));
      }
    } catch {
      toast.error(t('common.unexpectedError'));
    } finally {
      setLeavingSubjectId(null);
    }
  };

  // -------------------------------------------------------
  // Helper: format date
  // -------------------------------------------------------
  function formatDate(dateStr: string): string {
    try {
      const date = new Date(dateStr);
      return date.toLocaleDateString('ar-SA', {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
      });
    } catch {
      return dateStr;
    }
  }

  // -------------------------------------------------------
  // Helper: Convert hex color to rgba
  // -------------------------------------------------------
  function hexToRgba(hex: string, alpha: number): string {
    const r = parseInt(hex.slice(1, 3), 16);
    const g = parseInt(hex.slice(3, 5), 16);
    const b = parseInt(hex.slice(5, 7), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }

  // -------------------------------------------------------
  // Render
  // -------------------------------------------------------
  return (
    <motion.div
      variants={containerVariants}
      initial="hidden"
      animate="visible"
      className="space-y-6 overflow-x-hidden"
    >
      {/* ─── Header ─── */}
      <motion.div
        variants={cardVariants}
        className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4"
      >
        <div>
          {/* Breadcrumb when inside a category */}
          {!categoriesView && role === 'teacher' && filterCategory ? (
            <div className="flex items-center gap-2">
              <button
                onClick={() => { setFilterCategory(''); }}
                className="text-muted-foreground hover:text-foreground transition-colors"
              >
                <h2 className="text-2xl font-bold">{t('subjects.allCourses')}</h2>
              </button>
              <ChevronLeft className={`h-4 w-4 text-muted-foreground ${direction === 'rtl' ? '' : 'rotate-180'}`} />
              <h2 className="text-2xl font-bold text-foreground">
                {filterCategory === '__none__'
                  ? t('subjects.withoutCategory')
                  : (() => {
                      const cat = categories.find(c => c.id === filterCategory);
                      return cat ? getCategoryName(cat) : '';
                    })()
                }
              </h2>
            </div>
          ) : (
            <h2 className="text-2xl font-bold text-foreground">
              {categoriesView
                ? t('subjects.categoriesTitle')
                : role === 'teacher'
                  ? t('subjects.allCourses')
                  : t('nav.subjects')
              }
            </h2>
          )}
          <p className="text-muted-foreground mt-1 text-sm">
            {categoriesView
              ? t('subjects.categoriesDesc')
              : filterCategory && role === 'teacher'
                ? t('subjects.coursesInCategory')
                : role === 'teacher'
                  ? t('subjects.allCoursesDesc')
                  : ''}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 sm:gap-3">
          {role === 'student' && (
            <button
              onClick={async () => {
                // Open the dialog immediately with a loading spinner,
                // THEN fetch the data in the background.
                setAvailableCoursesData(null);
                setAvailableCoursesOpen(true);
                try {
                  const res = await fetch('/api/student/activation/me', { headers: await getCachedAuthHeaders() });
                  const json = await res.json();
                  if (json.success) {
                    setAvailableCoursesData(json);
                    // v113: fetch subscription plans for all available courses
                    const allCourseIds = (json.available_courses ?? []).map((c: { id: string }) => c.id);
                    if (allCourseIds.length > 0) {
                      const plansMap: Record<string, Array<{ id: string; period_type: string; period_label: string; duration_days: number; price: number; currency: string }>> = {};
                      await Promise.all(allCourseIds.map(async (sid: string) => {
                        try {
                          const pres = await fetch(`/api/subjects/${sid}/subscription-plans`);
                          const pjson = await pres.json();
                          if (pjson.success && pjson.data?.length > 0) {
                            plansMap[sid] = pjson.data;
                          } else {
                            // v116: no stored plans (e.g. course created before v113).
                            // Synthesize a fallback monthly plan from subject.price
                            // so the dropdown always shows at least one option.
                            const courseInfo = (json.available_courses ?? []).find((c: { id: string }) => c.id === sid);
                            if (courseInfo) {
                              plansMap[sid] = [{
                                id: `default-monthly-${sid}`,
                                period_type: 'monthly',
                                period_label: '',
                                duration_days: 30,
                                price: Number(courseInfo.price) || 0,
                                currency: courseInfo.currency || 'EGP',
                              }];
                            }
                          }
                        } catch { /* ignore — no plans for this subject */ }
                      }));
                      setSubjectPlans(plansMap);
                    }
                  } else {
                    toast.error(json.error || t('common.unexpectedError'));
                    setAvailableCoursesOpen(false);
                  }
                } catch { toast.error(t('common.unexpectedError')); setAvailableCoursesOpen(false); }
              }}
              className="flex items-center gap-2 rounded-xl bg-teal-600 px-3 sm:px-5 py-2 sm:py-2.5 text-xs sm:text-sm font-semibold text-white shadow-sm shadow-teal-200 transition-all hover:bg-teal-700 hover:shadow-md hover:shadow-teal-200 active:scale-[0.97] dark:shadow-md dark:shadow-black/20 dark:bg-white/10 dark:border dark:border-border dark:text-foreground"
            >
              <BookOpen className="h-4 w-4" />
              <span className="hidden sm:inline">{t('subjectsSection.subscribeNewCourses')}</span>
              <span className="sm:hidden">{t('subjectsSection.newCoursesShort')}</span>
            </button>
          )}
          {role === 'teacher' && (
            <button
              onClick={() => {
                setNewSubjectCategory(filterCategory || '');
                setCreateSubjectOpen(true);
              }}
              className="flex items-center gap-1.5 sm:gap-2 rounded-xl bg-sky-700 px-3 sm:px-5 py-2 sm:py-2.5 text-xs sm:text-sm font-semibold text-white shadow-sm shadow-sky-200 transition-all hover:bg-sky-800 hover:shadow-md hover:shadow-sky-200 active:scale-[0.97] dark:shadow-md dark:shadow-black/20 dark:bg-white/10 dark:border dark:border-border dark:text-foreground"
            >
              <Plus className="h-4 w-4" />
              <span className="sm:hidden">{t('subjects.createSubject')}</span>
              <span className="hidden sm:inline">{t('dashboard.createSubject')}</span>
            </button>
          )}
          {role === 'teacher' && categoriesView && (
            <button
              onClick={openNewCategory}
              className="flex items-center gap-1.5 sm:gap-2 rounded-xl border border-emerald-200 dark:border-border px-2.5 sm:px-4 py-2 sm:py-2.5 text-xs sm:text-sm font-medium text-emerald-700 dark:text-foreground transition-all hover:bg-emerald-50 dark:hover:bg-emerald-900/20 active:scale-[0.97]"
            >
              <Plus className="h-4 w-4" />
              <span className="hidden sm:inline">{t('subjects.newCategory')}</span>
            </button>
          )}
          {role === 'teacher' && (
            <button
              onClick={() => {
                if (categoriesView) {
                  setFilterCategory('');
                  setCategoriesView(false);
                } else {
                  setFilterCategory('');
                  setCategoriesView(true);
                }
              }}
              className={`flex items-center gap-1.5 sm:gap-2 rounded-xl border px-2.5 sm:px-4 py-2 sm:py-2.5 text-xs sm:text-sm font-medium transition-all active:scale-[0.97] ${
                categoriesView
                  ? 'border-sky-200 dark:border-border text-sky-700 dark:text-foreground hover:bg-sky-50 dark:hover:bg-sky-900/20'
                  : 'border-emerald-200 dark:border-border bg-emerald-50 dark:bg-white/10 text-emerald-700 dark:text-foreground'
              }`}
            >
              {categoriesView
                ? <BookOpen className="h-4 w-4" />
                : <FolderTree className="h-4 w-4" />
              }
              <span className="hidden sm:inline">
                {categoriesView
                  ? t('subjects.allCourses')
                  : t('subjects.categories')
                }
              </span>
              <span className="sm:hidden">
                {categoriesView
                  ? t('subjects.allCourses')
                  : t('subjects.categories')
                }
              </span>
            </button>
          )}
        </div>
      </motion.div>

      {/* ─── Filters ─── */}
      {!loadingSubjects && subjects.length > 0 && !categoriesView && (
        <motion.div
          variants={cardVariants}
          className="rounded-xl border bg-card shadow-sm overflow-hidden"
        >
          <button
            type="button"
            onClick={toggleFilters}
            aria-expanded={filtersOpen}
            className="flex w-full items-center justify-between gap-2 p-3 sm:p-4 text-start transition-colors hover:bg-muted/40"
          >
            <span className="flex items-center gap-2 text-sm font-semibold text-foreground">
              <Filter className="h-4 w-4 text-muted-foreground" />
              <span>{t('subjects.filters')}</span>
              {activeFilterCount > 0 && (
                <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-sky-600 px-1.5 text-[11px] font-bold text-white dark:bg-white/15 dark:border dark:border-border dark:border dark:border-border dark:text-foreground">
                  {activeFilterCount}
                </span>
              )}
            </span>
            <span className="flex items-center gap-1.5">
              {!filtersOpen && activeFilterCount > 0 && (
                <span
                  role="button"
                  tabIndex={0}
                  onClick={(e) => { e.stopPropagation(); clearAllFilters(); }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); clearAllFilters(); }
                  }}
                  className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-muted-foreground hover:bg-muted transition-colors"
                >
                  <X className="h-3 w-3" />
                  {t('subjects.clearFilters')}
                </span>
              )}
              <ChevronDown className={`h-4 w-4 text-muted-foreground transition-transform ${filtersOpen ? 'rotate-180' : ''}`} />
            </span>
          </button>

          {filtersOpen && (
          <div className="px-3 pb-3 sm:px-4 sm:pb-4">
          {role === 'teacher' ? (
            // ─── Teacher filter (full original: level + sub-level + status + category + clear) ───
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:flex lg:flex-wrap items-center gap-2 sm:gap-3">
                {/* الفرقة filter */}
                <div className="flex items-center gap-2">
                  <GraduationCap className="h-4 w-4 text-muted-foreground shrink-0" />
                  <select
                    value={filterLevel}
                    onChange={(e) => setFilterLevel(e.target.value)}
                    className="w-full rounded-lg border bg-background px-3 py-1.5 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-sky-600/30 focus:border-sky-600 transition-all appearance-none cursor-pointer sm:min-w-[140px]"
                    dir={direction}
                  >
                    <option value="">{t('common.all')}</option>
                    {LEVEL_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>{opt.label}</option>
                    ))}
                  </select>
                </div>

                {/* المستوى filter */}
                <div className="flex items-center gap-2">
                  <Calendar className="h-4 w-4 text-muted-foreground shrink-0" />
                  <select
                    value={filterSubLevel}
                    onChange={(e) => setFilterSubLevel(e.target.value)}
                    className="w-full rounded-lg border bg-background px-3 py-1.5 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-sky-600/30 focus:border-sky-600 transition-all appearance-none cursor-pointer sm:min-w-[140px]"
                    dir={direction}
                  >
                    <option value="">{t('common.all')}</option>
                    {SUB_LEVEL_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>{opt.label}</option>
                    ))}
                  </select>
                </div>

                {/* Status filter (active/paused) */}
                <div className="flex items-center gap-2">
                  {filterPaused === 'paused' ? (
                    <Pause className="h-4 w-4 text-amber-500 shrink-0" />
                  ) : filterPaused === 'active' ? (
                    <Play className="h-4 w-4 text-emerald-500 shrink-0" />
                  ) : (
                    <Filter className="h-4 w-4 text-muted-foreground shrink-0" />
                  )}
                  <select
                    value={filterPaused}
                    onChange={(e) => setFilterPaused(e.target.value as 'all' | 'active' | 'paused')}
                    className="w-full rounded-lg border bg-background px-3 py-1.5 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-sky-600/30 focus:border-sky-600 transition-all appearance-none cursor-pointer sm:min-w-[140px]"
                    dir={direction}
                  >
                    <option value="all">{t('course.filterAll')}</option>
                    <option value="active">{t('course.filterActive')}</option>
                    <option value="paused">{t('course.filterPaused')}</option>
                  </select>
                </div>

                {/* Category filter (teacher only) */}
                <div className="flex items-center gap-2">
                  <Tag className="h-4 w-4 text-muted-foreground shrink-0" />
                  <select
                    value={filterCategory}
                    onChange={(e) => setFilterCategory(e.target.value)}
                    className="w-full rounded-lg border bg-background px-3 py-1.5 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-sky-600/30 focus:border-sky-600 transition-all appearance-none cursor-pointer sm:min-w-[140px]"
                    dir={direction}
                  >
                    <option value="">{t('course.filterAll')}</option>
                    <option value="__none__">{t('subjects.withoutCategory')}</option>
                    {categories.map((cat) => (
                      <option key={cat.id} value={cat.id}>{getCategoryName(cat)}</option>
                    ))}
                  </select>
                </div>

                {/* Clear filters button */}
                {(filterLevel || filterSubLevel || filterPaused !== 'all' || filterCategory) && (
                  <button
                    onClick={clearAllFilters}
                    className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs text-muted-foreground hover:bg-muted transition-colors"
                  >
                    <X className="h-3 w-3" />
                    {t('common.reset')}
                  </button>
                )}
              </div>
            </>
          ) : (
            // ─── Student filter (simplified: 3 toggle buttons only) ───
            <div className="flex items-center gap-2 flex-wrap">
              <Button
                size="sm"
                variant={filterPaused === 'all' ? 'default' : 'outline'}
                className="h-8 text-xs"
                onClick={() => setFilterPaused('all')}
              >
                {t('course.filterAll') || 'الكل'}
              </Button>
              <Button
                size="sm"
                variant={filterPaused === 'active' ? 'default' : 'outline'}
                className={`h-8 text-xs ${filterPaused === 'active' ? 'bg-emerald-600 hover:bg-emerald-700 dark:bg-white/10 dark:border dark:border-border' : ''}`}
                onClick={() => setFilterPaused('active')}
              >
                <Play className="h-3 w-3 me-1" />
                {t('course.filterActive') || 'نشط'}
              </Button>
              <Button
                size="sm"
                variant={filterPaused === 'paused' ? 'default' : 'outline'}
                className={`h-8 text-xs ${filterPaused === 'paused' ? 'bg-amber-600 hover:bg-amber-700 dark:bg-white/10 dark:border dark:border-border' : ''}`}
                onClick={() => setFilterPaused('paused')}
              >
                <Pause className="h-3 w-3 me-1" />
                {t('course.filterPaused') || 'غير نشط'}
              </Button>
            </div>
          )}
          </div>
          )}
        </motion.div>
      )}

      {/* ─── Categories View (teacher only) ─── */}
      {role === 'teacher' && categoriesView && !loadingSubjects && (
        <motion.div variants={containerVariants} initial="hidden" animate="visible" className="space-y-6">
          {categories.length === 0 ? (
            <motion.div
              variants={cardVariants}
              className="flex flex-col items-center justify-center rounded-2xl border-2 border-dashed border-emerald-200 dark:border-border bg-gradient-to-b from-emerald-50/50 to-transparent py-20 dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border"
            >
              <div className="flex h-20 w-20 items-center justify-center rounded-2xl bg-emerald-100 dark:bg-white/10 mb-5">
                <FolderTree className="h-10 w-10 text-emerald-700 dark:text-foreground" />
              </div>
              <p className="text-lg font-bold text-foreground mb-1.5">{t('subjects.noCategories')}</p>
              <p className="text-sm text-muted-foreground mb-6">{t('subjects.noCategoriesDesc')}</p>
              <button
                onClick={openNewCategory}
                className="flex items-center gap-2 rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition-all hover:bg-emerald-700 active:scale-[0.97] dark:bg-white/10 dark:border dark:border-border dark:text-foreground"
              >
                <Plus className="h-4 w-4" />
                {t('subjects.newCategory')}
              </button>
            </motion.div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
              {/* "All Courses" card — always first */}
              <motion.div variants={cardVariants}>
                <div
                  onClick={() => {
                    setFilterCategory('');
                    setCategoriesView(false);
                  }}
                  className="group cursor-pointer rounded-xl border-2 border-sky-200 dark:border-border bg-gradient-to-br from-sky-50 to-sky-100/50 shadow-sm hover:shadow-md transition-all duration-300 overflow-hidden hover:-translate-y-0.5 h-[136px] flex flex-col dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border"
                >
                  <div className="h-1 bg-sky-500 shrink-0 dark:bg-white/10 dark:border dark:border-border" />
                  <div className="p-3 flex flex-col justify-between flex-1 min-h-0">
                    <div className="flex items-center gap-2.5">
                      <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-sky-600 text-white shrink-0 dark:bg-white/15 dark:border dark:border-border dark:border dark:border-border dark:text-foreground">
                        <BookOpen className="h-4 w-4" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <h3 className="font-bold text-foreground text-sm leading-tight truncate">
                          {t('subjects.allCourses')}
                        </h3>
                        <span className="text-[11px] font-medium text-sky-700 dark:text-foreground">
                          {t('subjects.courseCount', { count: subjects.length })}
                        </span>
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-1 mt-1">
                      {subjects.length > 0 ? (
                        <>
                          {subjects.slice(0, 3).map(s => (
                            <span key={s.id} className="inline-flex items-center rounded-md px-1.5 py-0.5 text-[10px] font-medium bg-sky-100/80 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-sky-700 dark:text-foreground truncate max-w-[90px]">
                              {s.name.length > 10 ? s.name.substring(0, 10) + '…' : s.name}
                            </span>
                          ))}
                          {subjects.length > 3 && (
                            <span className="inline-flex items-center rounded-md px-1.5 py-0.5 text-[10px] font-semibold bg-sky-100/80 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-sky-700 dark:text-foreground">
                              +{subjects.length - 3}
                            </span>
                          )}
                        </>
                      ) : (
                        <span className="text-[10px] text-sky-600/60 dark:text-foreground/50 italic">{t('subjects.emptyCategory')}</span>
                      )}
                    </div>
                  </div>
                </div>
              </motion.div>
              {categories.map((cat) => {
                const courseCount = subjects.filter(s => s.category_id === cat.id).length;
                const catColor = cat.color || '#0369A1';
                const catSubjects = subjects.filter(s => s.category_id === cat.id);
                return (
                  <motion.div key={cat.id} variants={cardVariants}>
                    <div
                      onClick={() => {
                        setFilterCategory(cat.id);
                        setCategoriesView(false);
                      }}
                      className="group cursor-pointer rounded-xl border bg-card shadow-sm hover:shadow-md transition-all duration-300 overflow-hidden hover:-translate-y-0.5 h-[136px] flex flex-col"
                    >
                      {/* Color bar */}
                      <div className="h-1 shrink-0" style={{ backgroundColor: catColor }} />
                      <div className="p-3 flex flex-col justify-between flex-1 min-h-0">
                        <div className="flex items-center justify-between gap-1.5">
                          <div className="flex items-center gap-2.5 min-w-0 flex-1">
                            <div
                              className="flex h-8 w-8 items-center justify-center rounded-lg text-white shrink-0"
                              style={{ backgroundColor: catColor }}
                            >
                              <FolderTree className="h-4 w-4" />
                            </div>
                            <div className="min-w-0 flex-1">
                              <h3 className="font-bold text-foreground text-sm leading-tight truncate">
                                {getCategoryName(cat)}
                              </h3>
                              <span className="text-[11px] text-muted-foreground">
                                {t('subjects.courseCount', { count: courseCount })}
                              </span>
                            </div>
                          </div>
                          <div className="flex items-center gap-0.5 shrink-0 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity">
                            <button
                              onClick={(e) => { e.stopPropagation(); setEditingCategory(cat); setNewCategoryNameAr(cat.name_ar); setNewCategoryNameEn(cat.name_en || ''); setNewCategoryColor(cat.color || SUBJECT_COLORS[0]); setCategoryModalOpen(true); }}
                              className="p-1 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
                            >
                              <Pencil className="h-3 w-3" />
                            </button>
                            <button
                              onClick={(e) => { e.stopPropagation(); setDeleteCategoryConfirm(cat); }}
                              className="p-1 rounded-md text-muted-foreground hover:text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20 transition-colors"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </div>
                        </div>
                        <div className="flex flex-wrap gap-1 mt-1">
                          {courseCount > 0 ? (
                            <>
                              {catSubjects.slice(0, 3).map(s => (
                                <span key={s.id} className="inline-flex items-center rounded-md px-1.5 py-0.5 text-[10px] font-medium bg-muted text-muted-foreground truncate max-w-[90px]">
                                  {s.name.length > 10 ? s.name.substring(0, 10) + '…' : s.name}
                                </span>
                              ))}
                              {courseCount > 3 && (
                                <span className="inline-flex items-center rounded-md px-1.5 py-0.5 text-[10px] font-semibold bg-muted text-muted-foreground">
                                  +{courseCount - 3}
                                </span>
                              )}
                            </>
                          ) : (
                            <span className="text-[10px] text-muted-foreground/60 italic">{t('subjects.emptyCategory')}</span>
                          )}
                        </div>
                      </div>
                    </div>
                  </motion.div>
                );
              })}
              {/* "Uncategorized" card */}
              {(() => {
                const uncategorizedCount = subjects.filter(s => !s.category_id).length;
                const uncategorizedSubjects = subjects.filter(s => !s.category_id);
                if (uncategorizedCount === 0) return null;
                return (
                  <motion.div variants={cardVariants}>
                    <div
                      onClick={() => {
                        setFilterCategory('__none__');
                        setCategoriesView(false);
                      }}
                      className="group cursor-pointer rounded-xl border border-dashed bg-card shadow-sm hover:shadow-md transition-all duration-300 overflow-hidden hover:-translate-y-0.5 h-[136px] flex flex-col"
                    >
                      <div className="h-1 bg-gray-300 dark:bg-gray-700 shrink-0" />
                      <div className="p-3 flex flex-col justify-between flex-1 min-h-0">
                        <div className="flex items-center gap-2.5">
                          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-gray-100 dark:bg-gray-800 text-gray-500 dark:text-gray-400 shrink-0">
                            <BookOpen className="h-4 w-4" />
                          </div>
                          <div className="min-w-0 flex-1">
                            <h3 className="font-bold text-foreground text-sm leading-tight truncate">
                              {t('subjects.withoutCategory')}
                            </h3>
                            <span className="text-[11px] text-muted-foreground">
                              {t('subjects.courseCount', { count: uncategorizedCount })}
                            </span>
                          </div>
                        </div>
                        <div className="flex flex-wrap gap-1 mt-1">
                          {uncategorizedSubjects.slice(0, 3).map(s => (
                            <span key={s.id} className="inline-flex items-center rounded-md px-1.5 py-0.5 text-[10px] font-medium bg-muted text-muted-foreground truncate max-w-[90px]">
                              {s.name.length > 10 ? s.name.substring(0, 10) + '…' : s.name}
                            </span>
                          ))}
                          {uncategorizedCount > 3 && (
                            <span className="inline-flex items-center rounded-md px-1.5 py-0.5 text-[10px] font-semibold bg-muted text-muted-foreground">
                              +{uncategorizedCount - 3}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  </motion.div>
                );
              })()}
            </div>
          )}
        </motion.div>
      )}

      {/* ─── Loading State ─── */}
      {loadingSubjects && (
        <SectionSkeleton />
      )}

      {/* ─── Empty State ─── */}
      {!loadingSubjects && subjects.length === 0 && (
        <motion.div
          variants={cardVariants}
          className="flex flex-col items-center justify-center rounded-2xl border-2 border-dashed border-sky-200 dark:border-border bg-gradient-to-b from-sky-50/50 to-transparent py-20 dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border"
        >
          <div className="flex h-20 w-20 items-center justify-center rounded-2xl bg-sky-100 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm mb-5">
            <BookOpen className="h-10 w-10 text-sky-700 dark:text-foreground" />
          </div>
          <p className="text-lg font-bold text-foreground mb-1.5">
            {role === 'teacher' ? t('dashboard.noSubjectsYet') : t('course.noEnrollments')}
          </p>
          <p className="text-sm text-muted-foreground mb-6">
            {role === 'teacher'
              ? t('dashboard.noSubjectsYetDesc')
              : t('dashboard.joinSubjectDesc')}
          </p>
          <div className="flex items-center gap-3">
            {role === 'teacher' && (
              <button
                onClick={() => setCreateSubjectOpen(true)}
                className="flex items-center gap-2 rounded-xl bg-sky-700 px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition-all hover:bg-sky-800 active:scale-[0.97] dark:bg-white/10 dark:border dark:border-border dark:text-foreground"
              >
                <Plus className="h-4 w-4" />
                {t('dashboard.createSubject')}
              </button>
            )}
          </div>
        </motion.div>
      )}

      {/* ─── Compute filtered subject lists ─── (hidden when categoriesView is active) */}
      {!categoriesView && (() => {
        // Apply level/sub_level filters first
        // Backward compatibility: map old values to new ones
        const mapSubLevel = (val: string | undefined): string | undefined => {
          if (!val) return val;
          if (val === 'مستوى أول') return 'المستوى الأول';
          if (val === 'مستوى ثاني') return 'المستوى الثاني';
          return val;
        };
        let filteredSubjects = subjects.map((s) => ({ ...s, sub_level: mapSubLevel(s.sub_level) }));
        if (filterLevel) {
          filteredSubjects = filteredSubjects.filter((s) => s.level === filterLevel);
        }
        if (filterSubLevel) {
          filteredSubjects = filteredSubjects.filter((s) => s.sub_level === filterSubLevel);
        }
        if (filterPaused === 'active') {
          filteredSubjects = filteredSubjects.filter((s) => !s.is_paused && !suspendedSubjectIds.has(s.id));
        } else if (filterPaused === 'paused') {
          filteredSubjects = filteredSubjects.filter((s) => !!s.is_paused || suspendedSubjectIds.has(s.id));
        }
        if (filterCategory === '__none__') {
          filteredSubjects = filteredSubjects.filter((s) => !s.category_id);
        } else if (filterCategory) {
          filteredSubjects = filteredSubjects.filter((s) => s.category_id === filterCategory);
        }

        // For students: split into approved / pending / rejected
        // Treat 'pending_order' (pending payment approval) as 'pending'
        // so the student sees these courses in the "pending" tab.
        const normalizedStatus = (s: { id: string }) => {
          const st = enrollmentStatuses[s.id] || 'approved';
          return st === 'pending_order' ? 'pending' : st;
        };
        const approvedSubjects = role === 'student'
          ? filteredSubjects.filter((s) => normalizedStatus(s) === 'approved')
          : filteredSubjects;
        const pendingSubjects = role === 'student'
          ? filteredSubjects.filter((s) => normalizedStatus(s) === 'pending')
          : [];
        const rejectedSubjects = role === 'student'
          ? filteredSubjects.filter((s) => normalizedStatus(s) === 'rejected')
          : [];

        return (
          <>
            {/* ─── Approved Subjects Grid ─── */}
            {!loadingSubjects && approvedSubjects.length > 0 && (
              <motion.div
                variants={containerVariants}
                className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-3 gap-5"
              >
                {approvedSubjects.map((subject) => {
                  const color = subject.color || '#0D9488';
                  const hasCover = !!subject.thumbnail_url;
                  const isPaused = !!subject.is_paused;
                  const isSuspended = role === 'student' && suspendedSubjectIds.has(subject.id);
                  return (
                    <motion.div key={subject.id} variants={cardVariants}>
                      <div
                        className={`group relative rounded-2xl border bg-card shadow-sm hover:shadow-lg transition-all duration-300 overflow-hidden ${(isPaused || isSuspended) && role === 'student' ? 'cursor-not-allowed ring-2 ring-amber-400/60 ring-offset-2 ring-offset-background dark:ring-white/10' : 'cursor-pointer hover:-translate-y-0.5'}`}
                        onClick={() => {
                          // Prevent student from entering paused/suspended courses
                          if ((isPaused || isSuspended) && role === 'student') return;
                          setStoreSelectedSubjectId(subject.id);
                        }}
                      >
                        {/* ── Paused banner for students (over cover only, name stays visible) ── */}
                        {isPaused && role === 'student' && (
                          <div className="absolute top-0 start-0 end-0 z-20 flex items-center justify-center gap-2 bg-amber-500/90 dark:bg-amber-600/90 backdrop-blur-sm py-2 px-3 shadow-sm dark:bg-white/10 dark:border dark:border-border">
                            <Pause className="h-4 w-4 text-white shrink-0" />
                            <span className="text-xs font-bold text-white">{t('course.paused')}</span>
                          </div>
                        )}
                        {/* v130: Suspended banner for students (per-course suspension) ── */}
                        {isSuspended && !isPaused && role === 'student' && (
                          <div className="absolute top-0 start-0 end-0 z-20 flex items-center justify-center gap-2 bg-rose-500/90 dark:bg-rose-600/90 backdrop-blur-sm py-2 px-3 shadow-sm">
                            <Ban className="h-4 w-4 text-white shrink-0" />
                            <span className="text-xs font-bold text-white">{t('subjectsSection.suspendedBadge')}</span>
                          </div>
                        )}
                        {/* ── Cover Image Section ── */}
                        {hasCover ? (
                          <div className="relative h-36 sm:h-40 overflow-hidden">
                            <img loading="lazy" decoding="async"
                              src={fileServeUrl(subject.thumbnail_url!)}
                              alt={subject.name}
                              className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-105"
                            />
                            {/* Category badge overlay on cover */}
                            {subject.category_id && (() => {
                              const cat = categories.find(c => c.id === subject.category_id);
                              if (!cat) return null;
                              return (
                                <div className="absolute top-3 end-3 z-10 inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium backdrop-blur-sm" style={{ backgroundColor: hexToRgba(cat.color || '#0369A1', 0.85), color: '#FFFFFF', border: `1px solid ${hexToRgba(cat.color || '#0369A1', 0.5)}` }}>
                                  <Tag className="h-3 w-3 shrink-0" />
                                  <span>{getCategoryName(cat)}</span>
                                </div>
                              );
                            })()}
                            {/* Gradient overlay for text readability */}
                            <div
                              className="absolute inset-0"
                              style={{
                                background: `linear-gradient(to top, ${hexToRgba(color, 0.85)} 0%, ${hexToRgba(color, 0.4)} 40%, transparent 100%)`,
                              }}
                            />
                            {/* Subject name on top of cover */}
                            <div className="absolute bottom-0 start-0 end-0 p-4">
                              <h3 className="font-bold text-white text-base leading-tight drop-shadow-sm line-clamp-2">
                                {subject.name}
                              </h3>
                              {subject.description && (
                                <p className="text-sm text-white/80 mt-1 line-clamp-1 leading-relaxed">
                                  {subject.description}
                                </p>
                              )}
                            </div>
                            {/* Join code pill on cover (teacher) */}
                            {role === 'teacher' && subject.join_code && !subject.is_co_teacher && (
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleCopyCode(subject.join_code!, subject.id);
                                }}
                                className="absolute top-3 start-3 inline-flex items-center gap-1.5 rounded-full bg-white/90 backdrop-blur-sm px-2.5 py-1 text-xs transition-all duration-200 hover:scale-[1.03] active:scale-[0.97] shadow-sm"
                              >
                                <Hash
                                  className="h-3 w-3 shrink-0"
                                  style={{ color }}
                                />
                                <span
                                  className="font-mono font-semibold tracking-wider text-xs"
                                  style={{ color }}
                                >
                                  {subject.join_code}
                                </span>
                                {copiedCodeId === subject.id ? (
                                  <Check className="h-3.5 w-3.5 text-sky-700 dark:text-foreground shrink-0" />
                                ) : (
                                  <Copy
                                    className="h-3.5 w-3.5 shrink-0 opacity-50"
                                    style={{ color }}
                                  />
                                )}
                              </button>
                            )}
                          </div>
                        ) : (
                          /* ── No cover: colored header with initial ── */
                          <div
                            className="relative h-28 sm:h-32 overflow-hidden flex items-center justify-center"
                            style={{
                              background: `linear-gradient(135deg, ${hexToRgba(color, 0.25)} 0%, ${hexToRgba(color, 0.08)} 100%)`,
                            }}
                          >
                            <span
                              className="text-6xl font-bold opacity-20 select-none"
                              style={{ color }}
                            >
                              {subject.name.charAt(0)}
                            </span>
                            {/* Subject name at bottom */}
                            <div className="absolute bottom-0 start-0 end-0 p-4"
                              style={{
                                background: `linear-gradient(to top, ${hexToRgba(color, 0.6)} 0%, transparent 100%)`,
                              }}
                            >
                              <h3 className="font-bold text-foreground text-base leading-tight line-clamp-2">
                                {subject.name}
                              </h3>
                            </div>
                            {/* Join code pill (teacher) */}
                            {role === 'teacher' && subject.join_code && !subject.is_co_teacher && (
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleCopyCode(subject.join_code!, subject.id);
                                }}
                                className="absolute top-3 start-3 inline-flex items-center gap-1.5 rounded-full bg-white/90 backdrop-blur-sm px-2.5 py-1 text-xs transition-all duration-200 hover:scale-[1.03] active:scale-[0.97] shadow-sm"
                              >
                                <Hash className="h-3 w-3 shrink-0" style={{ color }} />
                                <span className="font-mono font-semibold tracking-wider text-xs" style={{ color }}>
                                  {subject.join_code}
                                </span>
                                {copiedCodeId === subject.id ? (
                                  <Check className="h-3.5 w-3.5 text-sky-700 dark:text-foreground shrink-0" />
                                ) : (
                                  <Copy className="h-3.5 w-3.5 shrink-0 opacity-50" style={{ color }} />
                                )}
                              </button>
                            )}
                            {/* Category badge overlay on no-cover header */}
                            {subject.category_id && (() => {
                              const cat = categories.find(c => c.id === subject.category_id);
                              if (!cat) return null;
                              return (
                                <div className="absolute top-3 end-3 z-10 inline-flex items-center gap-1 rounded-full px-2 py-1 text-[11px] font-medium backdrop-blur-sm" style={{ backgroundColor: hexToRgba(cat.color || '#0369A1', 0.15), color: cat.color || '#0369A1', border: `1px solid ${hexToRgba(cat.color || '#0369A1', 0.3)}` }}>
                                  <Tag className="h-2.5 w-2.5 shrink-0" />
                                  <span>{getCategoryName(cat)}</span>
                                </div>
                              );
                            })()}
                          </div>
                        )}

                        {/* ── Card Body ── */}
                        <div className="relative p-4">
                          {/* Paused badge + description for students */}
                          {isPaused && (
                            <div className="mb-2">
                              <div className="inline-flex items-center gap-1 rounded-full bg-amber-50 dark:bg-white/10 border border-amber-200 dark:border-border px-2.5 py-1 text-xs text-amber-700 dark:text-foreground font-semibold">
                                <Pause className="h-3 w-3 shrink-0" />
                                {t('course.paused')}
                              </div>
                              {role === 'student' && (
                                <p className="text-[11px] text-muted-foreground mt-1 leading-relaxed">{t('course.pausedOverlayDesc')}</p>
                              )}
                            </div>
                          )}
                          {/* Description (only when no cover, since cover already shows it) */}
                          {!hasCover && subject.description && (
                            <p className="text-sm text-muted-foreground mb-3 line-clamp-2 leading-relaxed">
                              {subject.description}
                            </p>
                          )}

                          {/* Level & Sub-level badges */}
                          {(subject.level || subject.sub_level) && (
                            <div className="flex items-center gap-1.5 flex-wrap">
                              {subject.level && (
                                <div className="inline-flex items-center gap-1 rounded-full bg-blue-50 border border-blue-200 px-2.5 py-1 text-xs text-blue-700 dark:bg-white/10 dark:border-border dark:text-foreground dark:bg-white/10 dark:border dark:border-border">
                                  <GraduationCap className="h-3 w-3 shrink-0" />
                                  <span className="font-medium">{translateLevel(subject.level)}</span>
                                </div>
                              )}
                              {subject.sub_level && (
                                <div className="inline-flex items-center gap-1 rounded-full bg-sky-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm border border-sky-200 dark:border-border px-2.5 py-1 text-xs text-sky-800 dark:text-foreground">
                                  <Calendar className="h-3 w-3 shrink-0" />
                                  <span className="font-medium">{translateSubLevel(subject.sub_level)}</span>
                                </div>
                              )}
                            </div>
                          )}

                          {/* ── Subscription type badge (teacher + student) ── */}
                          {/* Shows "مجاني" (free) OR "مدفوع" (paid) — NO price/شهر */}
                          {(() => {
                            const price = subject.price ?? 0;
                            const isFree = !price || price === 0;
                            // A grant is neither free nor paid: say what it is, and say who
                            // granted it. Both an administrator's grant and a teacher's
                            // hand-add count, because both are seats nobody paid for.
                            const grantMethod = role === 'student' ? subscriptions[subject.id]?.enrollment_method : undefined;
                            const isGrant = grantMethod === 'admin_grant' || grantMethod === 'teacher_add';
                            return (
                              <div className="mt-2 inline-flex items-center gap-1">
                                {isGrant ? (
                                  <span className="bg-sky-50 dark:bg-white/10 border border-sky-200 dark:border-border text-sky-700 dark:text-foreground inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium">
                                    <Gift className="h-3 w-3 shrink-0" />
                                    {grantMethod === 'teacher_add'
                                      ? t('subjectsSection.grantedBadgeTeacher')
                                      : t('subjectsSection.grantedBadge')}
                                    {subscriptions[subject.id]?.grant_expires_at
                                      ? ` · ${t('subjectsSection.grantUntil', { date: new Date(subscriptions[subject.id].grant_expires_at as string).toLocaleDateString('ar-EG') })}`
                                      : ''}
                                  </span>
                                ) : isFree ? (
                                  <span className="bg-emerald-50 dark:bg-white/10 border border-emerald-200 dark:border-border text-emerald-700 dark:text-foreground inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium">
                                    <CheckCircle2 className="h-3 w-3 shrink-0" />
                                    {t('subjectsSection.freeBadge')}
                                  </span>
                                ) : (
                                  <span className="bg-amber-50 dark:bg-white/10 border border-amber-200 dark:border-border text-amber-700 dark:text-foreground inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium">
                                    <Wallet className="h-3 w-3 shrink-0" />
                                    {t('subjectsSection.paidBadge')}
                                  </span>
                                )}
                              </div>
                            );
                          })()}

                          {/* ── Subscription info badge (student only) ── */}
                          {role === 'student' && subscriptions[subject.id] && (() => {
                            const sub = subscriptions[subject.id];
                            const now = new Date();
                            const periodEnd = sub.period_end ? new Date(sub.period_end) : null;
                            const daysLeft = periodEnd ? Math.ceil((periodEnd.getTime() - now.getTime()) / (1000 * 60 * 60 * 24)) : null;
                            const isFree = sub.monthly_price === 0 || sub.monthly_price === null;
                            const isExpired = periodEnd && periodEnd <= now;
                            const isExpiringSoon = daysLeft !== null && daysLeft >= 0 && daysLeft <= 7;
                            // Nothing a teacher creates is permanent any more: a teacher_add
                            // seat carries grant_expires_at like a grant does. Only an agent
                            // registration keeps a seat with no end.
                            const isPermanent = sub.enrollment_method === 'agent_register';
                            const isPendingApproval = sub.status === 'pending_order';

                            // Don't show if no period_end and not self_paid
                            if (!periodEnd && sub.enrollment_method !== 'self_paid' && !isPermanent && !isPendingApproval) return null;

                            // Pending approval badge — special amber color + clock icon
                            if (isPendingApproval) {
                              return (
                                <div className="mt-2 rounded-lg border bg-amber-50 border-amber-300 text-amber-800 dark:bg-white/10 dark:border-border dark:text-foreground px-3 py-2 text-xs space-y-1">
                                  <div className="flex items-center gap-1.5">
                                    <Clock className="h-3 w-3 shrink-0 animate-pulse" />
                                    <span className="font-medium">{t('subjectsSection.paymentPendingTitle')}</span>
                                  </div>
                                {sub.monthly_price !== null && sub.monthly_price > 0 && (
                                  <div className="text-[10px] opacity-70">
                                    {t('subjectsSection.paymentPendingDesc')}
                                  </div>
                                  )}
                                </div>
                              );
                            }

                            const badgeColor = isExpired
                              ? 'bg-rose-50 border-rose-200 text-rose-700 dark:bg-rose-500/15 dark:border-rose-500/30 dark:text-rose-300'
                              : isExpiringSoon
                                ? 'bg-amber-50 border-amber-200 text-amber-700 dark:bg-white/10 dark:border-border dark:text-foreground'
                                : 'bg-teal-50 border-teal-200 text-teal-700 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm dark:border-border dark:text-foreground';

                            const formatDateShort = (d: Date) => {
                              try {
                                return d.toLocaleDateString(locale === 'ar' ? 'ar-EG' : 'en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
                              } catch {
                                return d.toISOString().slice(0, 10);
                              }
                            };

                            return (
                              <div className={`mt-2 rounded-lg border ${badgeColor} px-3 py-2 text-xs space-y-1`}>
                                <div className="flex items-center justify-between gap-2 flex-wrap">
                                  <div className="flex items-center gap-1.5">
                                    {isPermanent ? (
                                      <><Shield className="h-3 w-3 shrink-0" /><span className="font-medium">{t('subjectsSection.statusPermanent')}</span></>
                                    ) : isFree ? (
                                      <><Gift className="h-3 w-3 shrink-0" /><span className="font-medium">{t('subjectsSection.statusFree')}</span></>
                                    ) : isExpired ? (
                                      <><AlertCircle className="h-3 w-3 shrink-0" /><span className="font-medium">{t('subjectsSection.statusExpired')}</span></>
                                    ) : (
                                      <><Clock className="h-3 w-3 shrink-0" /><span className="font-medium">{t('subjectsSection.statusValidUntil')}</span></>
                                    )}
                                    {periodEnd && (
                                      <span className="font-mono">{formatDateShort(periodEnd)}</span>
                                    )}
                                  </div>
                                  {!isPermanent && !isExpired && daysLeft !== null && (
                                    <span className="text-[10px] opacity-80">
                                      {t('subjectsSection.expiresIn', { count: daysLeft })}
                                    </span>
                                  )}
                                </div>
                              </div>
                            );
                          })()}

                          {/* Co-teacher badge */}
                          {role === 'teacher' && subject.is_co_teacher && (
                            <div className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-teal-50 border border-teal-200 px-2.5 py-1 text-xs text-teal-700 dark:bg-white/10 dark:border-border dark:text-foreground dark:bg-white/10 dark:border dark:border-border">
                              <Shield className="h-3 w-3 shrink-0" />
                              <span className="font-medium">{t('roles.teacher')}</span>
                            </div>
                          )}

                          {/* Footer: creation date + teacher name + leave button */}
                          <div className="mt-3 flex items-center justify-between gap-2 text-xs text-muted-foreground">
                            <div className="flex items-center gap-1.5">
                              <Calendar className="h-3 w-3" />
                              <span>{formatDate(subject.created_at)}</span>
                            </div>
                            <div className="flex items-center gap-2">
                              {role === 'student' && teacherNames[subject.teacher_id] && (
                                <div className="flex items-center gap-1.5 truncate">
                                  <User className="h-3 w-3 shrink-0" />
                                  <span className="truncate">{teacherNames[subject.teacher_id]}</span>
                                </div>
                              )}
                              {role === 'student' && !isPaused && (() => {
                                const refundState = refund.stateFor(subject.id);
                                if (refundState === 'can_request') {
                                  return (
                                    <button
                                      onClick={async (e) => {
                                        e.stopPropagation();
                                        const r = await refund.requestRefund(subject.id);
                                        if (r.ok) toast.success(t('refundRequests.sent'));
                                        else toast.error(r.error || t('refundRequests.fail'));
                                      }}
                                      disabled={refund.busy === subject.id}
                                      className="inline-flex items-center gap-1 rounded-full bg-sky-50 border border-sky-200 px-2 py-0.5 text-[11px] text-sky-700 hover:bg-sky-100 transition-colors disabled:opacity-50 dark:bg-white/10 dark:border-border dark:text-foreground"
                                      title={t('refundRequests.button')}
                                    >
                                      {refund.busy === subject.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <Undo2 className="h-3 w-3" />}
                                      {t('refundRequests.button')}
                                    </button>
                                  );
                                }
                                if (refundState !== 'closed') {
                                  return (
                                    <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
                                      {refundState === 'requested'
                                        ? t('refundRequests.pending')
                                        : refundState === 'approved'
                                          ? t('refundRequests.approved')
                                          : t('subscriptionHistory.statusRefunded')}
                                    </span>
                                  );
                                }
                                return (
                                  <button
                                    onClick={(e) => { e.stopPropagation(); handleSubjectAction(subject.id, 'leave'); }}
                                    disabled={leavingSubjectId === subject.id}
                                    className="inline-flex items-center gap-1 rounded-full bg-rose-50 border border-rose-200 px-2 py-0.5 text-[11px] text-rose-600 hover:bg-rose-100 transition-colors disabled:opacity-50 dark:bg-rose-500/15 dark:border-rose-500/30 dark:text-rose-300 dark:hover:bg-rose-500/15"
                                    title={t('course.leaveSubject')}
                                  >
                                    {leavingSubjectId === subject.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <LogOut className="h-3 w-3" />}
                                    {t('course.leaveSubject')}
                                  </button>
                                );
                              })()}
                            </div>
                          </div>
                        </div>
                      </div>
                    </motion.div>
                  );
                })}
              </motion.div>
            )}

            {/* ─── Empty Category State (teacher: inside a category with no courses) ─── */}
            {!loadingSubjects && role === 'teacher' && approvedSubjects.length === 0 && filterCategory && subjects.length > 0 && !categoriesView && (
              <motion.div
                variants={cardVariants}
                className="flex flex-col items-center justify-center rounded-2xl border-2 border-dashed border-emerald-200 dark:border-border bg-gradient-to-b from-emerald-50/50 to-transparent py-16 dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border"
              >
                <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-emerald-100 dark:bg-white/10 mb-4">
                  <FolderTree className="h-8 w-8 text-emerald-700 dark:text-foreground" />
                </div>
                <p className="text-lg font-bold text-foreground mb-1">{t('subjects.emptyCategory')}</p>
                <p className="text-sm text-muted-foreground mb-5">{t('subjects.emptyCategoryDesc')}</p>
                <button
                  onClick={() => {
                    setNewSubjectCategory(filterCategory === '__none__' ? '' : filterCategory);
                    setCreateSubjectOpen(true);
                  }}
                  className="flex items-center gap-2 rounded-xl bg-sky-700 px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition-all hover:bg-sky-800 active:scale-[0.97] dark:bg-white/10 dark:border dark:border-border dark:text-foreground"
                >
                  <Plus className="h-4 w-4" />
                  {t('subjects.addCourseToCategory')}
                </button>
              </motion.div>
            )}

            {/* ─── Pending / Rejected Subjects Section (student only) ─── */}
            {!loadingSubjects && role === 'student' && (pendingSubjects.length > 0 || rejectedSubjects.length > 0) && (
              <motion.div variants={cardVariants} className="space-y-4">
                <div className="flex items-center gap-2 pt-2">
                  <div className="h-px flex-1 bg-border" />
                  <span className="text-xs font-medium text-muted-foreground">{pendingSubjects.length > 0 ? t('pendingRequests') : t('subjectsSection.closedCourses')}</span>
                  <div className="h-px flex-1 bg-border" />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-3 gap-5">
                  {/* Pending subjects */}
                  {pendingSubjects.map((subject) => {
                    const color = subject.color || '#0D9488';
                    return (
                      <motion.div key={subject.id} variants={cardVariants}>
                        <div className="group relative rounded-2xl border border-amber-200 bg-card shadow-sm overflow-hidden opacity-90">
                          {/* Gradient background overlay */}
                          <div
                            className="absolute inset-0 pointer-events-none"
                            style={{
                              background: `linear-gradient(135deg, ${hexToRgba(color, 0.08)} 0%, transparent 100%)`,
                            }}
                          />

                          <div className="relative p-5 pt-6">
                            {/* Subject icon + name */}
                            <div className="flex items-start gap-3.5 mb-3">
                              <div
                                className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl text-white font-bold text-lg shadow-sm"
                                style={{ backgroundColor: color }}
                              >
                                {subject.name.charAt(0)}
                              </div>
                              <div className="min-w-0 flex-1 pt-0.5">
                                <h3 className="font-bold text-foreground text-base leading-tight truncate">
                                  {subject.name}
                                </h3>
                                {subject.description && (
                                  <p className="text-sm text-muted-foreground mt-1 line-clamp-2 leading-relaxed">
                                    {subject.description}
                                  </p>
                                )}
                              </div>
                            </div>

                            {/* Pending badge + cancel button */}
                            <div className="mt-3 flex items-center gap-2">
                              <div className="inline-flex items-center gap-1.5 rounded-full bg-amber-50 border border-amber-200 px-2.5 py-1 text-xs text-amber-700 dark:bg-white/10 dark:border-border dark:text-foreground dark:bg-white/10 dark:border dark:border-border">
                                <Clock className="h-3 w-3 shrink-0" />
                                <span className="font-medium">{t('course.pending')}</span>
                              </div>
                              <button
                                onClick={(e) => { e.stopPropagation(); handleSubjectAction(subject.id, 'cancel'); }}
                                disabled={leavingSubjectId === subject.id}
                                className="inline-flex items-center gap-1 rounded-full bg-red-50 border border-red-200 px-2.5 py-1 text-xs text-red-600 hover:bg-red-100 transition-colors disabled:opacity-50 dark:bg-red-500/15 dark:border-rose-500/30 dark:text-rose-300 dark:hover:bg-red-500/15"
                              >
                                {leavingSubjectId === subject.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <XCircle className="h-3 w-3" />}
                                {t('cancelRequest')}
                              </button>
                            </div>

                            {/* Footer */}
                            <div className="mt-4 flex items-center justify-between gap-2 text-xs text-muted-foreground">
                              <div className="flex items-center gap-1.5">
                                <Calendar className="h-3 w-3" />
                                <span>{formatDate(subject.created_at)}</span>
                              </div>
                              {teacherNames[subject.teacher_id] && (
                                <div className="flex items-center gap-1.5 truncate">
                                  <User className="h-3 w-3 shrink-0" />
                                  <span className="truncate">{teacherNames[subject.teacher_id]}</span>
                                </div>
                              )}
                            </div>
                          </div>
                        </div>
                      </motion.div>
                    );
                  })}

                  {/* Rejected subjects */}
                  {rejectedSubjects.map((subject) => {
                    const color = subject.color || '#0D9488';
                    return (
                      <motion.div key={subject.id} variants={cardVariants}>
                        <div className="group relative rounded-2xl border border-rose-200 bg-card shadow-sm overflow-hidden opacity-80">
                          {/* Gradient background overlay */}
                          <div
                            className="absolute inset-0 pointer-events-none"
                            style={{
                              background: `linear-gradient(135deg, ${hexToRgba(color, 0.05)} 0%, transparent 100%)`,
                            }}
                          />

                          <div className="relative p-5 pt-6">
                            {/* Subject icon + name */}
                            <div className="flex items-start gap-3.5 mb-3">
                              <div
                                className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl text-white font-bold text-lg shadow-sm opacity-60"
                                style={{ backgroundColor: color }}
                              >
                                {subject.name.charAt(0)}
                              </div>
                              <div className="min-w-0 flex-1 pt-0.5">
                                <h3 className="font-bold text-foreground text-base leading-tight truncate">
                                  {subject.name}
                                </h3>
                                {subject.description && (
                                  <p className="text-sm text-muted-foreground mt-1 line-clamp-2 leading-relaxed">
                                    {subject.description}
                                  </p>
                                )}
                              </div>
                            </div>

                            {/* Rejected badge + dismiss button */}
                            <div className="mt-3 flex items-center gap-2">
                              <div className="inline-flex items-center gap-1.5 rounded-full bg-rose-50 border border-rose-200 px-2.5 py-1 text-xs text-rose-700 dark:bg-rose-500/15 dark:border-rose-500/30 dark:text-rose-300">
                                <XCircle className="h-3 w-3 shrink-0" />
                                <span className="font-medium">{refundedSubjectIds.has(subject.id) ? t('subjectsSection.statusRefunded') : t('reports.statuses.dismissed')}</span>
                              </div>
                              <button
                                onClick={(e) => { e.stopPropagation(); handleSubjectAction(subject.id, 'dismiss'); }}
                                disabled={leavingSubjectId === subject.id}
                                className="inline-flex items-center gap-1 rounded-full bg-gray-50 dark:bg-muted/50 border border-gray-200 dark:border-border px-2.5 py-1 text-xs text-gray-600 dark:text-muted-foreground hover:bg-gray-100 dark:hover:bg-muted transition-colors disabled:opacity-50"
                              >
                                {leavingSubjectId === subject.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <XCircle className="h-3 w-3" />}
                                {t('common.delete')}
                              </button>
                            </div>

                            {/* Footer */}
                            <div className="mt-4 flex items-center justify-between gap-2 text-xs text-muted-foreground">
                              <div className="flex items-center gap-1.5">
                                <Calendar className="h-3 w-3" />
                                <span>{formatDate(subject.created_at)}</span>
                              </div>
                              {teacherNames[subject.teacher_id] && (
                                <div className="flex items-center gap-1.5 truncate">
                                  <User className="h-3 w-3 shrink-0" />
                                  <span className="truncate">{teacherNames[subject.teacher_id]}</span>
                                </div>
                              )}
                            </div>
                          </div>
                        </div>
                      </motion.div>
                    );
                  })}
                </div>
              </motion.div>
            )}
          </>
        );
      })()}

      {/* ─── Create Subject Modal ─── */}
      <AnimatePresence>
        {createSubjectOpen && (
          <motion.div
            className="fixed inset-0 z-50 flex items-start sm:items-center justify-center p-4 overflow-y-auto"
            variants={modalOverlayVariants}
            initial="hidden"
            animate="visible"
            exit="exit"
          >
            {/* Backdrop */}
            <motion.div
              className="absolute inset-0 bg-black/40 backdrop-blur-sm"
              onClick={() => !creatingSubject && setCreateSubjectOpen(false)}
            />

            {/* Modal content */}
            <motion.div
              variants={modalContentVariants}
              initial="hidden"
              animate="visible"
              exit="exit"
              className="relative w-full max-w-md max-h-[90vh] rounded-2xl border bg-background shadow-2xl overflow-hidden my-4 sm:my-0 flex flex-col"
            >
              {/* Modal gradient header */}
              <div
                className="px-6 pt-6 pb-4 shrink-0"
                style={{
                  background: `linear-gradient(135deg, ${hexToRgba(newSubjectColor, 0.12)} 0%, transparent 100%)`,
                }}
              >
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <div
                      className="flex h-10 w-10 items-center justify-center rounded-xl text-white font-bold shadow-sm"
                      style={{ backgroundColor: newSubjectColor }}
                    >
                      <Sparkles className="h-5 w-5" />
                    </div>
                    <div>
                      <h3 className="text-lg font-bold text-foreground">{t('dashboard.createSubject')}</h3>
                      <p className="text-xs text-muted-foreground">{t('dashboard.noSubjectsYetDesc')}</p>
                    </div>
                  </div>
                  <button
                    onClick={() => !creatingSubject && setCreateSubjectOpen(false)}
                    className="flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted transition-colors"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>

              <div className="px-6 pb-6 space-y-5 overflow-y-auto custom-scrollbar flex-1 min-h-0">
                {/* Subject name */}
                <div className="space-y-2">
                  <label className="text-sm font-semibold text-foreground">
                    {t('course.subjectName')} <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="text"
                    value={newSubjectName}
                    onChange={(e) => setNewSubjectName(e.target.value)}
                    placeholder={t('course.subjectName')}
                    className="w-full rounded-xl border bg-background px-4 py-2.5 text-sm text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-sky-600/30 focus:border-sky-600 transition-all"
                    dir={direction}
                    disabled={creatingSubject}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !creatingSubject) handleCreateSubject();
                    }}
                  />
                </div>

                {/* Content term (v217): the teacher's own word for what this course is — مقرر, مادة, كورس... */}
                <div className="space-y-2">
                  <label className="text-sm font-semibold text-foreground">
                    {t('course.termLabel')}
                  </label>
                  <input
                    type="text"
                    value={newSubjectTerm}
                    onChange={(e) => setNewSubjectTerm(e.target.value)}
                    placeholder={t('course.termLabelPlaceholder')}
                    className="w-full rounded-xl border bg-background px-4 py-2.5 text-sm text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-sky-600/30 focus:border-sky-600 transition-all"
                    dir={direction}
                    disabled={creatingSubject}
                    maxLength={30}
                  />
                  <p className="text-[11px] text-muted-foreground">{t('course.termLabelHint')}</p>
                </div>

                {/* Description */}
                <div className="space-y-2">
                  <label className="text-sm font-semibold text-foreground">
                    {t('course.description')}
                  </label>
                  <textarea
                    value={newSubjectDesc}
                    onChange={(e) => setNewSubjectDesc(e.target.value)}
                    placeholder={t('subjectDescPlaceholder')}
                    rows={2}
                    className="w-full rounded-xl border bg-background px-4 py-2.5 text-sm text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-sky-600/30 focus:border-sky-600 transition-all resize-none"
                    dir={direction}
                    disabled={creatingSubject}
                  />
                </div>

                {/* Thumbnail picker */}
                <div className="space-y-2">
                  <label className="text-sm font-semibold text-foreground">
                    {t('course.coursePage')}
                  </label>
                  <input
                    ref={newSubjectThumbRef}
                    type="file"
                    accept="image/*"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      setNewSubjectThumb(file || null);
                    }}
                    className="w-full rounded-xl border border-dashed border-muted-foreground/30 bg-muted/30 px-3 py-2.5 text-sm text-foreground file:me-3 file:rounded-lg file:border-0 file:px-3 file:py-1.5 file:text-xs file:font-medium file:cursor-pointer file:transition-colors"
                    style={{
                      // @ts-expect-error — file button color style
                      '--file-bg': newSubjectColor,
                    }}
                    disabled={creatingSubject}
                  />
                  {newSubjectThumb && (
                    <div className="flex items-center gap-3 rounded-xl border bg-muted/30 p-2.5">
                      <div className="h-12 w-12 shrink-0 overflow-hidden rounded-lg bg-muted">
                        <img loading="lazy" decoding="async"
                          src={URL.createObjectURL(newSubjectThumb)}
                          alt={t('course.coursePage')}
                          className="h-full w-full object-cover"
                        />
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-medium text-foreground truncate">{newSubjectThumb.name}</p>
                        <p className="text-[11px] text-muted-foreground">{(newSubjectThumb.size / 1024).toFixed(1)} KB</p>
                      </div>
                      <button
                        onClick={() => { setNewSubjectThumb(null); if (newSubjectThumbRef.current) newSubjectThumbRef.current.value = ''; }}
                        className="shrink-0 rounded-md p-1 text-muted-foreground hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-900/20 transition-colors dark:hover:text-rose-300"
                        title="{t('common.delete')}"
                        disabled={creatingSubject}
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </div>
                  )}
                </div>

                {/* {t('course.semester')} & {t('course.subjectCode')} */}
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-2">
                    <label className="text-sm font-semibold text-foreground">
                      {t('subjects.levelLabel')}
                    </label>
                    <select
                      value={newSubjectLevel}
                      onChange={(e) => setNewSubjectLevel(e.target.value)}
                      className="w-full rounded-xl border bg-background px-3 py-2.5 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-sky-600/30 focus:border-sky-600 transition-all appearance-none cursor-pointer"
                      dir={direction}
                      disabled={creatingSubject}
                    >
                      <option value="">{t('common.none')}</option>
                      {LEVEL_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>{opt.label}</option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-2">
                    <label className="text-sm font-semibold text-foreground">
                      {t('subjects.sublevelLabel')}
                    </label>
                    <select
                      value={newSubjectSubLevel}
                      onChange={(e) => setNewSubjectSubLevel(e.target.value)}
                      className="w-full rounded-xl border bg-background px-3 py-2.5 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-sky-600/30 focus:border-sky-600 transition-all appearance-none cursor-pointer"
                      dir={direction}
                      disabled={creatingSubject}
                    >
                      <option value="">{t('subjects.noSublevel')}</option>
                      {SUB_LEVEL_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>{opt.label}</option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* v116: subscription plans editor (replaces the old monthly price input).
                    The teacher MUST define at least one plan. subject.price is
                    derived from the monthly plan's price (or 0 if no monthly plan). */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="text-sm font-semibold text-foreground">
                      {t('subjectsSection.plansTitle')}
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        if (newSubjectPlans.length >= 4) return;
                        const usedTypes = new Set(newSubjectPlans.map(p => p.period_type));
                        const nextType = (['monthly', 'term', 'yearly', 'custom'] as const).find(t => !usedTypes.has(t)) ?? 'custom';
                        const defaultDuration = nextType === 'monthly' ? 30 : nextType === 'term' ? 120 : nextType === 'yearly' ? 365 : 30;
                        setNewSubjectPlans(prev => [...prev, { period_type: nextType, period_label: '', duration_days: defaultDuration, price: '0' }]);
                      }}
                      disabled={creatingSubject || newSubjectPlans.length >= 4}
                      className="inline-flex items-center gap-1 text-xs text-sky-700 hover:text-sky-800 dark:text-foreground dark:hover:text-foreground font-medium transition-colors disabled:opacity-50"
                    >
                      <Plus className="h-3 w-3" />
                      {t('subjectsSection.addPlan')}
                    </button>
                  </div>

                  <div className="space-y-2">
                    {newSubjectPlans.map((plan, idx) => {
                      const labelMap: Record<string, string> = { monthly: t('subjectsSection.planTypeMonthly'), term: t('subjectsSection.planTypeTerm'), yearly: t('subjectsSection.planTypeYearly'), custom: t('subjectsSection.planTypeCustom') };
                      const onTypeChange = (newType: 'monthly' | 'term' | 'yearly' | 'custom') => {
                        setNewSubjectPlans(prev => prev.map((p, i) =>
                          i === idx
                            ? { ...p, period_type: newType, duration_days: newType === 'monthly' ? 30 : newType === 'term' ? 120 : newType === 'yearly' ? 365 : p.duration_days }
                            : p
                        ));
                      };
                      const onPriceChange = (val: string) => {
                        setNewSubjectPlans(prev => prev.map((p, i) => i === idx ? { ...p, price: val } : p));
                      };
                      const onLabelChange = (val: string) => {
                        setNewSubjectPlans(prev => prev.map((p, i) => i === idx ? { ...p, period_label: val } : p));
                      };
                      const onDurationChange = (val: string) => {
                        const n = parseInt(val, 10);
                        setNewSubjectPlans(prev => prev.map((p, i) => i === idx ? { ...p, duration_days: isNaN(n) || n <= 0 ? 30 : Math.min(n, 3650) } : p));
                      };
                      const remove = () => {
                        if (newSubjectPlans.length <= 1) return;
                        setNewSubjectPlans(prev => prev.filter((_, i) => i !== idx));
                      };

                      return (
                        <div key={idx} className="rounded-xl border bg-muted/30 p-3 space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <select
                              value={plan.period_type}
                              onChange={(e) => onTypeChange(e.target.value as 'monthly' | 'term' | 'yearly' | 'custom')}
                              disabled={creatingSubject}
                              className="rounded-lg border bg-background px-2 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-sky-600/30"
                            >
                              <option value="monthly">{labelMap.monthly}</option>
                              <option value="term">{labelMap.term}</option>
                              <option value="yearly">{labelMap.yearly}</option>
                              <option value="custom">{labelMap.custom}</option>
                            </select>
                            <button
                              type="button"
                              onClick={remove}
                              disabled={creatingSubject || newSubjectPlans.length <= 1}
                              className="text-rose-600 hover:text-rose-700 disabled:opacity-40 dark:text-rose-300 dark:hover:text-rose-300"
                              title={t('subjectsSection.deletePlan')}
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          </div>
                          <div className="grid grid-cols-2 gap-2">
                            <div>
                              <label className="text-[10px] text-muted-foreground">{t('subjectsSection.planPriceLabel')}</label>
                              <input
                                type="number"
                                min="0"
                                step="0.01"
                                value={plan.price}
                                onChange={(e) => onPriceChange(e.target.value)}
                                placeholder={t('subjectsSection.planPricePlaceholder')}
                                className="w-full rounded-lg border bg-background px-2 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-sky-600/30"
                                dir="ltr"
                                disabled={creatingSubject}
                              />
                            </div>
                            <div>
                              <label className="text-[10px] text-muted-foreground">{t('subjectsSection.planDurationLabel')}</label>
                              <input
                                type="number"
                                min="1"
                                max="3650"
                                value={plan.duration_days}
                                onChange={(e) => onDurationChange(e.target.value)}
                                className="w-full rounded-lg border bg-background px-2 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-sky-600/30"
                                dir="ltr"
                                disabled={creatingSubject || plan.period_type !== 'custom'}
                              />
                            </div>
                          </div>
                          {plan.period_type === 'custom' && (
                            <div>
                              <label className="text-[10px] text-muted-foreground">{t('subjectsSection.planLabelLabel')}</label>
                              <input
                                type="text"
                                value={plan.period_label}
                                onChange={(e) => onLabelChange(e.target.value)}
                                placeholder={t('subjectsSection.planLabelPlaceholder')}
                                className="w-full rounded-lg border bg-background px-2 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-sky-600/30"
                                maxLength={60}
                                disabled={creatingSubject}
                              />
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  <p className="text-xs text-muted-foreground">
                    {t('subjectsSection.plansHelp')}
                  </p>
                </div>

                {/* Category selector + manage button */}
                {role === 'teacher' && (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <label className="text-sm font-semibold text-foreground">
                        {t('subjects.category')}
                      </label>
                      <button
                        type="button"
                        onClick={openNewCategory}
                        className="inline-flex items-center gap-1 text-xs text-sky-700 hover:text-sky-800 dark:text-foreground dark:hover:text-foreground font-medium transition-colors"
                        disabled={creatingSubject}
                      >
                        <Plus className="h-3 w-3" />
                        {t('subjects.addCategory')}
                      </button>
                    </div>
                    <select
                      value={newSubjectCategory}
                      onChange={(e) => setNewSubjectCategory(e.target.value)}
                      className="w-full rounded-xl border bg-background px-3 py-2.5 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-sky-600/30 focus:border-sky-600 transition-all appearance-none cursor-pointer"
                      dir={direction}
                      disabled={creatingSubject}
                    >
                      <option value="">{t('subjects.noCategory')}</option>
                      {categories.map((cat) => (
                        <option key={cat.id} value={cat.id}>{getCategoryName(cat)}</option>
                      ))}
                    </select>
                  </div>
                )}

                {/* Color picker — visual swatches */}
                <div className="space-y-2.5">
                  <label className="text-sm font-semibold text-foreground">
                    {t('subjects.subjectColor')}
                  </label>
                  <div className="flex items-center gap-2.5 flex-wrap">
                    {SUBJECT_COLORS.map((color) => (
                      <button
                        key={color}
                        type="button"
                        onClick={() => setNewSubjectColor(color)}
                        disabled={creatingSubject}
                        className="relative flex h-9 w-9 items-center justify-center rounded-full transition-all duration-200 hover:scale-110 active:scale-95"
                        style={{
                          backgroundColor: color,
                          boxShadow:
                            newSubjectColor === color
                              ? `0 0 0 3px ${hexToRgba(color, 0.3)}, 0 2px 8px ${hexToRgba(color, 0.3)}`
                              : 'none',
                        }}
                      >
                        {newSubjectColor === color && (
                          <Check className="h-4 w-4 text-white" strokeWidth={3} />
                        )}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Join code preview */}
                <div
                  className="flex items-center gap-2 rounded-xl px-4 py-2.5"
                  style={{
                    backgroundColor: hexToRgba(newSubjectColor, 0.06),
                    border: `1px solid ${hexToRgba(newSubjectColor, 0.15)}`,
                  }}
                >
                  <Hash className="h-4 w-4 shrink-0" style={{ color: newSubjectColor }} />
                  <span className="text-xs text-muted-foreground">{t('subjects.autoJoinCode')}</span>
                </div>

                {/* Create button */}
                <button
                  onClick={handleCreateSubject}
                  disabled={creatingSubject || !newSubjectName.trim()}
                  className="w-full flex items-center justify-center gap-2 rounded-xl py-2.5 text-sm font-semibold text-white transition-all duration-200 disabled:opacity-50 disabled:cursor-not-allowed hover:opacity-90 active:scale-[0.98]"
                  style={{
                    backgroundColor: newSubjectColor,
                    boxShadow: `0 2px 12px ${hexToRgba(newSubjectColor, 0.35)}`,
                  }}
                >
                  {creatingSubject ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      {t('subjects.creating')}
                    </>
                  ) : (
                    <>
                      <Plus className="h-4 w-4" />
                      {t('subjects.createSubject')}
                    </>
                  )}
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ─── Category Management Modal ─── */}
      <AnimatePresence>
        {categoryModalOpen && (
          <motion.div
            className="fixed inset-0 z-50 flex items-center justify-center p-4"
            variants={modalOverlayVariants}
            initial="hidden"
            animate="visible"
            exit="exit"
          >
            <motion.div
              className="absolute inset-0 bg-black/40 backdrop-blur-sm"
              onClick={() => !savingCategory && setCategoryModalOpen(false)}
            />
            <motion.div
              variants={modalContentVariants}
              initial="hidden"
              animate="visible"
              exit="exit"
              className="relative w-full max-w-md max-h-[85vh] rounded-2xl border bg-background shadow-2xl overflow-hidden flex flex-col"
              dir={direction}
            >
              {/* Header */}
              <div className="shrink-0 px-6 pt-6 pb-4 border-b">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-sky-100 dark:bg-white/15 dark:border dark:border-border text-sky-700 dark:text-foreground">
                      <Tag className="h-5 w-5" />
                    </div>
                    <div>
                      <h3 className="text-lg font-bold text-foreground">
                        {editingCategory ? t('subjects.editCategory') : t('subjects.addCategory')}
                      </h3>
                      <p className="text-xs text-muted-foreground">
                        {editingCategory ? t('course.editSubjectDesc') : t('subjects.manageCategories')}
                      </p>
                    </div>
                  </div>
                  <button
                    onClick={() => { setCategoryModalOpen(false); setEditingCategory(null); }}
                    className="flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted transition-colors"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>

              <div className="overflow-y-auto custom-scrollbar px-6 pb-6 pt-5 space-y-5">
                {/* Category name AR */}
                <div className="space-y-2">
                  <label className="text-sm font-semibold text-foreground">
                    {t('subjects.categoryNameAr')} <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="text"
                    value={newCategoryNameAr}
                    onChange={(e) => setNewCategoryNameAr(e.target.value)}
                    placeholder={t('subjects.categoryNameArPlaceholder')}
                    className="w-full rounded-xl border bg-background px-4 py-2.5 text-sm text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-sky-600/30 focus:border-sky-600 transition-all"
                    dir="rtl"
                    disabled={savingCategory}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !savingCategory) handleSaveCategory();
                    }}
                  />
                </div>

                {/* Category name EN */}
                <div className="space-y-2">
                  <label className="text-sm font-semibold text-foreground">
                    {t('subjects.categoryNameEn')}
                  </label>
                  <input
                    type="text"
                    value={newCategoryNameEn}
                    onChange={(e) => setNewCategoryNameEn(e.target.value)}
                    placeholder={t('subjects.categoryNameEnPlaceholder')}
                    className="w-full rounded-xl border bg-background px-4 py-2.5 text-sm text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-sky-600/30 focus:border-sky-600 transition-all"
                    dir="ltr"
                    disabled={savingCategory}
                  />
                </div>

                {/* Category color picker */}
                <div className="space-y-2.5">
                  <label className="text-sm font-semibold text-foreground">
                    {t('subjects.categoryColor')}
                  </label>
                  <div className="flex items-center gap-2.5 flex-wrap">
                    {SUBJECT_COLORS.map((color) => (
                      <button
                        key={color}
                        type="button"
                        onClick={() => setNewCategoryColor(color)}
                        disabled={savingCategory}
                        className="relative flex h-9 w-9 items-center justify-center rounded-full transition-all duration-200 hover:scale-110 active:scale-95"
                        style={{
                          backgroundColor: color,
                          boxShadow:
                            newCategoryColor === color
                              ? `0 0 0 3px ${hexToRgba(color, 0.3)}, 0 2px 8px ${hexToRgba(color, 0.3)}`
                              : 'none',
                        }}
                      >
                        {newCategoryColor === color && (
                          <Check className="h-4 w-4 text-white" strokeWidth={3} />
                        )}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Save button */}
                <button
                  onClick={handleSaveCategory}
                  disabled={savingCategory || !newCategoryNameAr.trim()}
                  className="w-full flex items-center justify-center gap-2 rounded-xl py-2.5 text-sm font-semibold text-white transition-all duration-200 disabled:opacity-50 disabled:cursor-not-allowed hover:opacity-90 active:scale-[0.98]"
                  style={{
                    backgroundColor: newCategoryColor,
                    boxShadow: `0 2px 12px ${hexToRgba(newCategoryColor, 0.35)}`,
                  }}
                >
                  {savingCategory ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      {t('common.saving')}
                    </>
                  ) : (
                    <>
                      <Check className="h-4 w-4" />
                      {editingCategory ? t('common.saveChanges') : t('subjects.addCategory')}
                    </>
                  )}
                </button>

                {/* Existing categories list */}
                {categories.length > 0 && (
                  <div className="space-y-2 pt-2">
                    <div className="flex items-center gap-2">
                      <div className="h-px flex-1 bg-border" />
                      <span className="text-xs font-medium text-muted-foreground">{t('subjects.manageCategories')}</span>
                      <div className="h-px flex-1 bg-border" />
                    </div>
                    <div className="space-y-1.5 max-h-48 overflow-y-auto custom-scrollbar">
                      {categories.map((cat) => (
                        <div
                          key={cat.id}
                          className="flex items-center gap-3 rounded-xl border bg-muted/30 px-3 py-2.5 transition-colors hover:bg-muted/50"
                        >
                          <div
                            className="h-4 w-4 shrink-0 rounded-full"
                            style={{ backgroundColor: cat.color || '#0369A1' }}
                          />
                          <div className="min-w-0 flex-1">
                            <p className="text-sm font-medium text-foreground truncate">{getCategoryName(cat)}</p>
                          </div>
                          <div className="flex items-center gap-1">
                            <button
                              onClick={() => openEditCategory(cat)}
                              className="flex h-7 w-7 items-center justify-center rounded-lg text-muted-foreground hover:text-sky-700 hover:bg-sky-50 dark:hover:text-foreground dark:hover:bg-sky-900/20 transition-colors"
                              title={t('subjects.editCategory')}
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </button>
                            <button
                              onClick={() => setDeleteCategoryConfirm(cat)}
                              className="flex h-7 w-7 items-center justify-center rounded-lg text-muted-foreground hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-900/20 transition-colors dark:hover:text-rose-300"
                              title={t('subjects.deleteCategory')}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ─── Delete Category Confirm ─── */}
      <AnimatePresence>
        {deleteCategoryConfirm && (
          <motion.div
            className="fixed inset-0 z-[60] flex items-center justify-center p-4"
            variants={modalOverlayVariants}
            initial="hidden"
            animate="visible"
            exit="exit"
          >
            <motion.div
              className="absolute inset-0 bg-black/40 backdrop-blur-sm"
              onClick={() => !deletingCategory && setDeleteCategoryConfirm(null)}
            />
            <motion.div
              variants={modalContentVariants}
              initial="hidden"
              animate="visible"
              exit="exit"
              className="relative w-full max-w-sm rounded-2xl border bg-background shadow-2xl p-6"
              dir={direction}
            >
              <div className="flex flex-col items-center text-center">
                <div className="flex h-14 w-14 items-center justify-center rounded-full bg-rose-100 dark:bg-white/15 dark:border dark:border-border mb-4">
                  <Trash2 className="h-7 w-7 text-rose-600 dark:text-rose-300" />
                </div>
                <h3 className="text-lg font-bold text-foreground mb-2">{t('subjects.deleteCategory')}</h3>
                <p className="text-sm text-muted-foreground mb-1">
                  {t('subjects.categoryDeleteConfirm')}
                </p>
                <p className="text-xs text-amber-600 dark:text-foreground mb-6">
                  {t('subjects.categoryDeleteWarning')}
                </p>
                <div className="flex items-center gap-3 w-full">
                  <button
                    onClick={handleDeleteCategory}
                    disabled={deletingCategory}
                    className="flex-1 flex items-center justify-center gap-2 rounded-xl bg-rose-600 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-rose-700 disabled:opacity-60 dark:bg-rose-500/20 dark:backdrop-blur-md dark:border dark:border-rose-500/30 dark:text-rose-300"
                  >
                    {deletingCategory ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        {t('common.deleting')}
                      </>
                    ) : (
                      <>
                        <Trash2 className="h-4 w-4" />
                        {t('common.delete')}
                      </>
                    )}
                  </button>
                  <button
                    onClick={() => setDeleteCategoryConfirm(null)}
                    disabled={deletingCategory}
                    className="flex-1 rounded-xl border py-2.5 text-sm font-medium text-muted-foreground transition-colors hover:bg-muted disabled:opacity-60"
                  >
                    {t('common.cancel')}
                  </button>
                </div>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ─── v73: Available Courses Dialog (subscribe to teacher's other courses) ─── */}
      <AnimatePresence>
        {availableCoursesOpen && (
          <motion.div
            className="fixed inset-0 z-50 flex items-center justify-center p-4"
            initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
          >
            <div className="absolute inset-0 bg-black/40 backdrop-blur-sm" onClick={() => !subscribingCourseId && setAvailableCoursesOpen(false)} />
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ scale: 0.95, opacity: 0 }}
              className="relative w-full max-w-lg rounded-2xl border bg-background shadow-2xl overflow-hidden max-h-[80vh] flex flex-col"
              dir={direction}
            >
              <div className="px-6 pt-6 pb-4 border-b">
                <div className="flex items-center justify-between">
                  <h3 className="text-lg font-bold">{t('subjectsSection.availableCoursesTitle')}</h3>
                  <button onClick={() => !subscribingCourseId && setAvailableCoursesOpen(false)} className="flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted"><X className="h-4 w-4" /></button>
                </div>
                {/* v257: a course code is looked up here, inside the courses
                    dialog. There is no join button anywhere else in the page. */}
                <div className="border-b px-4 pb-3">
                  <label className="mb-1.5 block text-xs font-semibold text-muted-foreground">{t('subjects.joinCode')}</label>
                  <div className="flex items-center gap-2">
                    <input
                      value={joinCodeInput}
                      onChange={(e) => setJoinCodeInput(e.target.value.toUpperCase())}
                      placeholder={t('student.enterJoinCode')}
                      className="w-full rounded-lg border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-sky-500/30 focus:border-sky-500"
                    />
                    <button
                      type="button"
                      onClick={() => void handleSearchSubject()}
                      disabled={searchingSubject || !joinCodeInput.trim()}
                      className="shrink-0 rounded-lg bg-sky-700 px-4 py-2 text-sm font-bold text-white transition-colors hover:bg-sky-800 disabled:opacity-50"
                    >
                      {searchingSubject ? t('common.loading') : t('student.searchBtn')}
                    </button>
                  </div>
                </div>
                <p className="text-xs text-muted-foreground mt-1">{t('subjectsSection.availableCoursesDesc')}</p>
              </div>
              {/* v93+ — footer with multi-select subscribe button */}
              {availableCoursesData && availableCoursesData.available_courses.length > 0 && selectedAvailableCourseIds.size > 0 && (
                <div className="px-4 py-3 border-t bg-muted/30 flex items-center justify-between">
                  <span className="text-sm font-medium">{t('subjectsSection.selectedCourses', { count: selectedAvailableCourseIds.size })}</span>
                  <Button
                    size="sm"
                    disabled={!!subscribingCourseId}
                    onClick={async () => {
                      setSubscribingCourseId('multi');
                      try {
                        const ids = Array.from(selectedAvailableCourseIds);
                        if (lookupTeacherCode) {
                          const linkRes = await fetch('/api/student/activation/link-teacher', {
                            method: 'POST', headers: { 'Content-Type': 'application/json', ...(await getCachedAuthHeaders()) },
                            body: JSON.stringify({ teacherCode: lookupTeacherCode }),
                          });
                          const linkJson = await linkRes.json();
                          if (!linkJson.success) {
                            toast.error(linkJson.error || t('common.unexpectedError'));
                            return;
                          }
                        }
                        // v113: pass the first selected plan if any
                        const firstPlanId = ids.map(id => selectedPlanIds[id]).find(Boolean);
                        const res = await fetch('/api/student/orders', {
                          method: 'POST', headers: { 'Content-Type': 'application/json', ...(await getCachedAuthHeaders()) },
                          body: JSON.stringify({ subjectIds: ids, ...(firstPlanId ? { planId: firstPlanId } : {}) }),
                        });
                        const json = await res.json();
                        if (json.success) {
                          // Existing pending orders for the selected courses (re-subscribe) are
                          // payable too: include them so a multi-course retry reopens payment.
                          const skippedPaid = (json.skipped_orders ?? [])
                            .filter((s: { subject_id?: string; order_id?: string; amount?: number }) =>
                              selectedAvailableCourseIds.has(s.subject_id ?? '') && s.order_id && Number(s.amount ?? 0) > 0)
                            .map((s: { subject_id?: string; order_id?: string; amount?: number; base_amount?: number | null; fees_total?: number | null; grand_total?: number | null; currency?: string }) => ({
                              id: s.order_id,
                              status: 'pending',
                              free: false,
                              amount: s.amount,
                              base_amount: s.base_amount ?? s.amount,
                              fees_total: s.fees_total ?? 0,
                              grand_total: s.grand_total ?? s.amount,
                              currency: s.currency ?? 'EGP',
                              subject_name: availableCoursesData.available_courses.find((c) => c.id === s.subject_id)?.name ?? '—',
                            }));
                          const paidCreated = [
                            ...(json.created_orders ?? []).filter(
                              (o: { status?: string; free?: boolean; amount?: number }) => o.status === 'pending' && !o.free && Number(o.amount ?? 0) > 0
                            ),
                            ...skippedPaid,
                          ];
                          const freeCreated = (json.created_orders ?? []).filter(
                            (o: { free?: boolean; amount?: number; status?: string }) => o.free || (o.status === 'pending' && Number(o.amount ?? 0) === 0)
                          );
                          if (freeCreated.length > 0) {
                            toast.success(t('subjectsSection.freeOrdersCreated', { count: freeCreated.length }));
                          }
                          if (paidCreated.length === 1) {
                            const o = paidCreated[0];
                            setPaymentSummaryOrder({
                              orderId: String(o.id),
                              subjectName: String(o.subject_name ?? '—'),
                              amount: Number(o.grand_total ?? o.amount),
                              currency: String(o.currency ?? 'EGP'),
                              baseAmount: Number(o.base_amount ?? o.amount),
                              feesTotal: Number(o.fees_total ?? 0),
                              grandTotal: Number(o.grand_total ?? o.amount),
                              feesBreakdown: (o as { fees_breakdown?: Array<{ code: string; name_ar: string; name_en: string; fee_kind: string; value: number; base_amount: number; calculated_amount: number }> }).fees_breakdown ?? [],
                            });
                            setPaymentSummaryOpen(true);
                          } else if (paidCreated.length > 1) {
                            const orderIds = paidCreated.map((o: { id: string }) => String(o.id));
                            try {
                              const session = await (await import('@/lib/student/payment-action')).createCheckoutSession(orderIds, await getCachedAuthHeaders());
                              setPaymentSummaryOrder(null);
                              setSessionItems(session.items);
                              setSessionId(session.session_id);
                              setPaymentSummaryOpen(true);
                              toast.info(t('subjectsSection.paidOrdersPayAll', { count: paidCreated.length }));
                            } catch {
                              toast.info(t('subjectsSection.paidOrdersPayList', { count: paidCreated.length }));
                            }
                          } else if (freeCreated.length === 0) {
                            const skipped = (json.skipped_orders ?? []).filter(
                              (s: { subject_id?: string }) => selectedAvailableCourseIds.has(s.subject_id ?? '')
                            );
                            if (skipped.length === 1 && skipped[0].order_id) {
                              setPaymentSummaryOrder({
                                orderId: String(skipped[0].order_id),
                                subjectName: availableCoursesData.available_courses.find((c) => c.id === skipped[0].subject_id)?.name ?? '—',
                                amount: Number(skipped[0].grand_total ?? skipped[0].amount),
                                currency: String(skipped[0].currency ?? 'EGP'),
                                baseAmount: Number(skipped[0].base_amount ?? skipped[0].amount),
                                feesTotal: Number(skipped[0].fees_total ?? 0),
                                grandTotal: Number(skipped[0].grand_total ?? skipped[0].amount),
                              });
                              setPaymentSummaryOpen(true);
                            } else {
                              const notAvail = (json.not_available ?? []).filter(
                                (n: { subject_id?: string }) => selectedAvailableCourseIds.has(n.subject_id ?? '')
                              );
                              if (notAvail.length > 0) {
                                toast.error(notAvail[0].reason || t('subjectsSection.someOrdersFailed'));
                              } else {
                                toast.info(t('subjectsSection.noOrdersCreated'));
                              }
                            }
                          }
                          setSelectedAvailableCourseIds(new Set());
                          setAvailableCoursesOpen(false);
                          fetchSubjects();
                        } else {
                          toast.error(json.error || t('common.unexpectedError'));
                        }
                      } catch { toast.error(t('common.unexpectedError')); }
                      finally { setSubscribingCourseId(null); }
                    }}
                    className="bg-teal-600 hover:bg-teal-700 text-white gap-1 dark:bg-white/10 dark:border dark:border-border dark:text-foreground"
                  >
                    {subscribingCourseId === 'multi' ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                    {t('subjectsSection.subscribeSelected', { count: selectedAvailableCourseIds.size })}
                  </Button>
                </div>
              )}
              <div className="overflow-y-auto p-4 space-y-2 flex-1">
                {!availableCoursesData ? (
                  <div className="flex items-center justify-center py-10">
                    <MascotLoader kind="book" size={72} />
                    <span className="text-sm text-muted-foreground ms-2">{t('subjectsSection.loadingCourses')}</span>
                  </div>
                ) : availableCoursesData.available_courses.length === 0 ? (
                  <div className="text-center text-sm text-muted-foreground py-8">{t('subjectsSection.noAvailableCourses')}</div>
                ) : (
                  // v92+ — group courses by teacher. Show teacher name as
                  // a clickable header; when expanded, show their courses.
                  // Active subscriptions are marked with a green badge.
                  (() => {
                    // Group courses by teacher_name (fallback to 'غير معروف')
                    const teacherGroups = new Map<string, { teacherName: string; courses: typeof availableCoursesData.available_courses }>();
                    for (const c of availableCoursesData.available_courses) {
                      const key = c.teacher_name || t('subjectsSection.unknownTeacher');
                      if (!teacherGroups.has(key)) {
                        teacherGroups.set(key, { teacherName: c.teacher_name || t('subjectsSection.unknownTeacher'), courses: [] });
                      }
                      teacherGroups.get(key)!.courses.push(c);
                    }

                    return Array.from(teacherGroups.entries()).map(([key, group]) => {
                      const isExpanded = expandedTeacherIds.has(key);
                      // Count active courses in this group
                      const activeCount = group.courses.filter((c) => {
                        const sub = availableCoursesData.subscriptions?.find((s) => s.subject_id === c.id);
                        return sub?.current_period_end && new Date(sub.current_period_end) > new Date();
                      }).length;

                      return (
                        <div key={key} className="border rounded-lg overflow-hidden">
                          {/* Teacher header — clickable */}
                          <button
                            type="button"
                            onClick={() => {
                              setExpandedTeacherIds((prev) => {
                                const next = new Set(prev);
                                if (next.has(key)) next.delete(key);
                                else next.add(key);
                                return next;
                              });
                            }}
                            className="w-full flex items-center justify-between p-3 bg-muted/30 hover:bg-muted/50 transition-colors"
                          >
                            <div className="flex items-center gap-2">
                              <ChevronRight className={`h-4 w-4 text-muted-foreground transition-transform ${isExpanded ? 'rotate-90' : ''}`} />
                              <span className="font-semibold text-sm">{group.teacherName}</span>
                              <Badge variant="secondary" className="text-[10px]">{group.courses.length}</Badge>
                              {activeCount > 0 && (
                                <Badge className="text-[10px] bg-emerald-100 text-emerald-700 dark:bg-white/10 dark:text-foreground dark:bg-white/10 dark:border dark:border-border">{t('subjectsSection.activeCountBadge', { count: activeCount })}</Badge>
                              )}
                            </div>
                          </button>
                          {/* Courses list — expanded */}
                          {isExpanded && (
                            <div className="divide-y">
                              {group.courses.map((c) => {
                                const sub = availableCoursesData.subscriptions?.find((s) => s.subject_id === c.id);
                                // Ownership, not billing: a granted or activated course has
                                // no subscription period, and it must never be sold again.
                                const isSubActive = Boolean(
                                  availableCoursesData.owned_subject_ids?.includes(c.id)
                                  || (sub?.current_period_end && new Date(sub.current_period_end) > new Date()),
                                );
                                const isPaying = subscribingCourseId === c.id;
                                const isSelected = selectedAvailableCourseIds.has(c.id);
                                return (
                                  <div key={c.id} className={`flex items-center justify-between gap-3 p-3 ${isSubActive ? 'bg-emerald-50/50 dark:bg-white/10' : ''} ${isSelected ? 'bg-sky-50/50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm' : ''}`}>
                                    {/* v93+ — checkbox for multi-select */}
                                    {!isSubActive && (
                                      <input
                                        type="checkbox"
                                        checked={isSelected}
                                        onChange={() => {
                                          setSelectedAvailableCourseIds((prev) => {
                                            const next = new Set(prev);
                                            if (next.has(c.id)) next.delete(c.id);
                                            else next.add(c.id);
                                            return next;
                                          });
                                        }}
                                        className="h-4 w-4 cursor-pointer accent-teal-600 shrink-0"
                                      />
                                    )}
                                    {isSubActive && <div className="w-4 shrink-0" />}
                                    <div className="min-w-0 flex-1">
                                      <div className="flex items-center gap-2">
                                        <span className="font-semibold truncate">{c.name}</span>
                                        {isSubActive && (
                                          <Badge className="text-[10px] bg-emerald-100 text-emerald-700 shrink-0 dark:bg-white/10 dark:text-foreground dark:bg-white/10 dark:border dark:border-border">{t('subjectsSection.activeBadge')}</Badge>
                                        )}
                                      </div>
                                      <div className="text-xs text-muted-foreground flex items-center gap-1 flex-wrap">
                                        {(c.level || c.sub_level) && <span>{[c.level, c.sub_level].filter(Boolean).join(' / ')}</span>}
                                      </div>
                                    </div>
                                    <div className="text-end shrink-0">
                                      {/* v113: show plan price if selected, else default */}
                                      {(() => {
                                        const plans = subjectPlans[c.id];
                                        const selectedPlanId = selectedPlanIds[c.id];
                                        // v116: ignore synthetic fallback plans (their IDs start with 'default-monthly-')
                                        const selectedPlan = selectedPlanId && !selectedPlanId.startsWith('default-monthly-')
                                          ? plans?.find(p => p.id === selectedPlanId)
                                          : undefined;
                                        const fallbackPlan = plans?.find(p => p.id === `default-monthly-${c.id}`);
                                        const displayPrice = selectedPlan
                                          ? selectedPlan.price
                                          : (fallbackPlan ? fallbackPlan.price : c.price);
                                        const periodLabel = selectedPlan
                                          ? (selectedPlan.period_label || ({ monthly: t('subjectsSection.periodMonthly'), term: t('subjectsSection.periodTerm'), yearly: t('subjectsSection.periodYearly'), custom: t('subjectsSection.periodDays', { days: selectedPlan.duration_days }) }[selectedPlan.period_type] || selectedPlan.period_type))
                                          : t('subjectsSection.periodMonth');
                                        return (
                                          <div className="font-bold text-emerald-700 dark:text-foreground text-sm">
                                            {displayPrice === 0 ? t('subjectsSection.freeOfCharge') : `${Number(displayPrice).toFixed(2)} ${c.currency}/${periodLabel}`}
                                          </div>
                                        );
                                      })()}
                                      {/* v113: plan selector — shows when plans exist */}
                                      {/* v117: show whenever the course has at least ONE
                                          stored (non-synthetic) plan. Previously required
                                          2+ plans, hiding the dropdown for courses with
                                          a single monthly plan — making the student
                                          believe "no plans exist" even though the API
                                          resolves the plan server-side. */}
                                      {(() => {
                                        const realPlans = (subjectPlans[c.id] ?? []).filter(p => !p.id.startsWith('default-monthly-'));
                                        if (realPlans.length === 0 || isSubActive) return null;
                                        return (
                                          <select
                                            value={selectedPlanIds[c.id] || ''}
                                            onChange={(e) => {
                                              const val = e.target.value;
                                              const safeVal = val.startsWith('default-monthly-') ? '' : val;
                                              setSelectedPlanIds(prev => ({ ...prev, [c.id]: safeVal }));
                                            }}
                                            className="text-[10px] mt-1 rounded border bg-background px-1.5 py-0.5 cursor-pointer"
                                            dir={direction}
                                          >
                                            {realPlans.length > 1 && <option value="">{t('subjectsSection.defaultMonthly')}</option>}
                                            {realPlans.map(p => (
                                              <option key={p.id} value={p.id}>
                                                {p.period_label || ({ monthly: t('subjectsSection.periodMonthly'), term: t('subjectsSection.periodTerm'), yearly: t('subjectsSection.periodYearly'), custom: t('subjectsSection.planTypeCustom') }[p.period_type] || p.period_type)} — {Number(p.price).toFixed(2)} {p.currency}
                                              </option>
                                            ))}
                                          </select>
                                        );
                                      })()}
                                      {!isSubActive && (
                                        <button
                                          onClick={async () => {
                                            setSubscribingCourseId(c.id);
                                            try {
                                              // v113: pass planId if a plan is selected
                                              const selectedPlanId = selectedPlanIds[c.id];
                                              const res = await fetch('/api/student/orders', {
                                                method: 'POST', headers: { 'Content-Type': 'application/json', ...(await getCachedAuthHeaders()) },
                                                body: JSON.stringify({ subjectIds: [c.id], ...(selectedPlanId ? { planId: selectedPlanId } : {}) }),
                                              });
                                              const json = await res.json();
                                              if (json.success) {
                                                const createdOrder = (json.created_orders ?? []).find(
                                                  (o: { subject_id?: string; error?: string; free?: boolean; amount?: number; status?: string }) => o.subject_id === c.id
                                                );
                                                // v113: check effective price (plan price or subject price)
                                                // v116: ignore synthetic fallback plans (their IDs start with 'default-monthly-')
                                                const rawSelectedPlanId = selectedPlanIds[c.id];
                                                const selectedPlan = rawSelectedPlanId && !rawSelectedPlanId.startsWith('default-monthly-')
                                                  ? subjectPlans[c.id]?.find(p => p.id === rawSelectedPlanId)
                                                  : subjectPlans[c.id]?.find(p => p.id === `default-monthly-${c.id}`); // use the synthesized monthly plan's price
                                                const effectivePrice = selectedPlan ? selectedPlan.price : c.price;
                                                if (effectivePrice === 0) {
                                                  // Free course — order created as 'pending' (agent must approve)
                                                  if (createdOrder && createdOrder.error) {
                                                    toast.error(t('subjectsSection.orderCreateFailed', { error: createdOrder.error }));
                                                  } else {
                                                    toast.success(t('subjectsSection.freeOrderCreated'));
                                                    setAvailableCoursesOpen(false);
                                                    fetchSubjects();
                                                  }
                                                } else {
                                                  // Paid course — order created in 'pending' state.
                                                  // Open the Payment Summary dialog with fees breakdown.
                                                  const created = (json.created_orders ?? []).find(
                                                    (o: { subject_id?: string; id?: string }) => o.subject_id === c.id,
                                                  );
                                                  if (created?.id) {
                                                    setPaymentSummaryOrder({
                                                      orderId: String(created.id),
                                                      subjectName: c.name,
                                                      amount: Number(created.grand_total ?? created.amount ?? c.price),
                                                      currency: String(created.currency ?? 'EGP'),
                                                      baseAmount: Number(created.base_amount ?? c.price),
                                                      feesTotal: Number(created.fees_total ?? 0),
                                                      grandTotal: Number(created.grand_total ?? c.price),
                                                      feesBreakdown: (created as { fees_breakdown?: Array<{ code: string; name_ar: string; name_en: string; fee_kind: string; value: number; base_amount: number; calculated_amount: number }> }).fees_breakdown ?? [],
                                                    });
                                                    setPaymentSummaryOpen(true);
                                                  } else {
                                                    // v88+ — check if the order was skipped (existing pending order)
                                                    const skipped = (json.skipped_orders ?? []).find(
                                                      (s: { subject_id?: string; order_id?: string }) => s.subject_id === c.id,
                                                    );
                                                    if (skipped?.order_id) {
                                                      // Open the payment dialog on the EXISTING pending order
                                                      setPaymentSummaryOrder({
                                                        orderId: String(skipped.order_id),
                                                        subjectName: c.name,
                                                        amount: Number(skipped.grand_total ?? skipped.amount ?? c.price),
                                                        currency: String(skipped.currency ?? 'EGP'),
                                                        baseAmount: Number(skipped.base_amount ?? c.price),
                                                        feesTotal: Number(skipped.fees_total ?? 0),
                                                        grandTotal: Number(skipped.grand_total ?? c.price),
                                                      });
                                                      setPaymentSummaryOpen(true);
                                                    } else {
                                                      // v92+ — check if the subject was not available (paused/closed/insert-failed)
                                                      const notAvailable = (json.not_available ?? []).find(
                                                        (n: { subject_id?: string; reason?: string }) => n.subject_id === c.id,
                                                      );
                                                      if (notAvailable?.reason) {
                                                        toast.error(notAvailable.reason);
                                                      } else if (json.message) {
                                                        toast.error(json.message);
                                                      } else {
                                                        toast.error(t('subjectsSection.orderCreateRetry'));
                                                      }
                                                      // DON'T close the modal — let the student see the error
                                                      // and try another course
                                                    }
                                                  }
                                                  setAvailableCoursesOpen(false);
                                                  fetchSubjects();
                                                }
                                              } else { toast.error(json.error || t('common.unexpectedError')); }
                                            } catch { toast.error(t('common.unexpectedError')); }
                                            finally { setSubscribingCourseId(null); }
                                          }}
                                          disabled={isPaying}
                                          className="mt-1 text-xs font-semibold text-white bg-teal-600 hover:bg-teal-700 rounded-lg px-3 py-1.5 transition-all disabled:opacity-50 dark:bg-white/10 dark:border dark:border-border dark:text-foreground"
                                        >
                                          {isPaying ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : t('subjectsSection.subscribe')}
                                        </button>
                                      )}
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      );
                    });
                  })()
                )}
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ─── Join by Code Modal (student only) ─── */}
      {/* ─── Join by Code Modal (student only) ─── */}
      <AnimatePresence>
        {joinCodeOpen && (
          <motion.div
            className="fixed inset-0 z-50 flex items-center justify-center p-4"
            variants={modalOverlayVariants}
            initial="hidden"
            animate="visible"
            exit="exit"
          >
            {/* Backdrop */}
            <motion.div
              className="absolute inset-0 bg-black/40 backdrop-blur-sm"
              onClick={() => {
                if (!joiningSubject && !searchingSubject) {
                  setJoinCodeOpen(false);
                  setSubjectPreview(null);
                }
              }}
            />

            {/* Modal content */}
            <motion.div
              variants={modalContentVariants}
              initial="hidden"
              animate="visible"
              exit="exit"
              className="relative w-full max-w-md rounded-2xl border bg-background shadow-2xl overflow-hidden"
              dir={direction}
            >
              {/* Modal gradient header */}
              <div
                className="px-6 pt-6 pb-4"
                style={{
                  background: `linear-gradient(135deg, ${hexToRgba('#14b8a6', 0.12)} 0%, transparent 100%)`,
                }}
              >
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-teal-600 text-white font-bold shadow-sm dark:bg-white/15 dark:border dark:border-border dark:border dark:border-border dark:text-foreground">
                      <BookOpen className="h-5 w-5" />
                    </div>
                    <div>
                      <h3 className="text-lg font-bold text-foreground">{t('subjects.joinCourse')}</h3>
                      <p className="text-xs text-muted-foreground">
                        {subjectPreview ? `${t('common.confirm')} ${t('dashboard.joinSubject')}` : `${t('dashboard.joinSubjectCode')}`}
                      </p>
                    </div>
                  </div>
                  <button
                    onClick={() => {
                      if (!joiningSubject && !searchingSubject) {
                        setJoinCodeOpen(false);
                        setSubjectPreview(null);
                      }
                    }}
                    className="flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted transition-colors"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>

              <div className="px-6 pb-6 space-y-5">
                {/* Step 1: Enter code */}
                {!subjectPreview && (
                  <>
                    <div className="space-y-2">
                      <label className="text-sm font-semibold text-foreground">
                        {t('subjects.joinCode')} <span className="text-rose-500">*</span>
                      </label>
                      <input
                        type="text"
                        value={joinCodeInput}
                        onChange={(e) => {
                          setJoinCodeInput(e.target.value.toUpperCase());
                          setSubjectPreview(null);
                        }}
                        placeholder={t('subjects.enterJoinCode')}
                        className="w-full rounded-xl border bg-background px-4 py-2.5 text-sm text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-teal-500/30 focus:border-teal-500 transition-all font-mono tracking-widest text-center"
                        maxLength={6}
                        disabled={searchingSubject}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !searchingSubject && joinCodeInput.trim()) handleSearchSubject();
                        }}
                      />
                    </div>

                    {/* Info hint */}
                    <div
                      className="flex items-center gap-2 rounded-xl px-4 py-2.5"
                      style={{
                        backgroundColor: hexToRgba('#14b8a6', 0.06),
                        border: `1px solid ${hexToRgba('#14b8a6', 0.15)}`,
                      }}
                    >
                      <Hash className="h-4 w-4 shrink-0 text-teal-600 dark:text-foreground" />
                      <span className="text-xs text-muted-foreground">{t('subjects.getCodeFromTeacher')}</span>
                    </div>

                    {/* Search button */}
                    <button
                      onClick={handleSearchSubject}
                      disabled={searchingSubject || joiningSubject || !joinCodeInput.trim()}
                      className="w-full flex items-center justify-center gap-2 rounded-xl bg-teal-600 py-2.5 text-sm font-semibold text-white transition-all duration-200 disabled:opacity-50 disabled:cursor-not-allowed hover:bg-teal-700 active:scale-[0.98] dark:bg-white/10 dark:border dark:border-border dark:text-foreground"
                      style={{
                        boxShadow: `0 2px 12px ${hexToRgba('#14b8a6', 0.35)}`,
                      }}
                    >
                      {searchingSubject ? (
                        <>
                          <Loader2 className="h-4 w-4 animate-spin" />
                          {t('subjects.searching')}
                        </>
                      ) : (
                        <>
                          <Hash className="h-4 w-4" />
                          {t('subjects.searchSubject')}
                        </>
                      )}
                    </button>
                  </>
                )}

                {/* Step 2: Subject preview card */}
                {subjectPreview && (
                  <>
                    <div
                      className="rounded-xl border p-4 space-y-3"
                      style={{
                        borderColor: hexToRgba(subjectPreview.color, 0.4),
                        backgroundColor: hexToRgba(subjectPreview.color, 0.04),
                      }}
                    >
                      <div className="flex items-center gap-3">
                        <div
                          className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl text-white font-bold text-lg shadow-sm"
                          style={{ backgroundColor: subjectPreview.color }}
                        >
                          {subjectPreview.name.charAt(0)}
                        </div>
                        <div className="min-w-0 flex-1">
                          <h4 className="font-bold text-foreground text-base leading-tight truncate">
                            {subjectPreview.name}
                          </h4>
                          {subjectPreview.description && (
                            <p className="text-sm text-muted-foreground mt-0.5 line-clamp-2 leading-relaxed">
                              {subjectPreview.description}
                            </p>
                          )}
                        </div>
                      </div>
                      {subjectPreview.teacher_name && (
                        <div className="flex items-center gap-2 text-xs text-muted-foreground">
                          <User className="h-3.5 w-3.5 shrink-0" />
                          <span>{t('subjects.teacher')}: {subjectPreview.teacher_name}</span>
                        </div>
                      )}
                      {/* Price display */}
                      {subjectPreview.price !== undefined && subjectPreview.price > 0 && (
                        <div className="flex items-center justify-between rounded-lg bg-emerald-50 border border-emerald-200 px-3 py-2 dark:bg-white/10 dark:border-border dark:bg-white/10 dark:border dark:border-border">
                          <span className="text-xs text-emerald-700 font-medium dark:text-foreground">{t('subjectsSection.monthlyFee')}</span>
                          <span className="font-bold text-emerald-700 dark:text-foreground">
                            {Number(subjectPreview.price).toFixed(2)} {subjectPreview.currency ?? 'EGP'}/{t('subjectsSection.periodMonth')}
                          </span>
                        </div>
                      )}
                      {subjectPreview.price === 0 && (
                        <div className="flex items-center gap-2 rounded-lg bg-sky-50 border border-sky-200 px-3 py-2 dark:bg-white/10 dark:border-border dark:bg-white/10 dark:border dark:border-border">
                          <span className="text-xs text-sky-700 font-medium dark:text-foreground">{t('subjectsSection.freeCourseJoin')}</span>
                        </div>
                      )}
                      <div
                        className="flex items-center gap-2 rounded-lg px-3 py-2"
                        style={{
                          backgroundColor: hexToRgba('#14b8a6', 0.08),
                        }}
                      >
                        <Clock className="h-4 w-4 text-teal-600 shrink-0 dark:text-foreground" />
                        <span className="text-xs text-teal-700 dark:text-foreground font-medium">{t('subjects.joinRequestPending')}</span>
                      </div>
                      <button
                        onClick={() => {
                          setSubjectPreview(null);
                          setJoinCodeInput('');
                        }}
                        disabled={joiningSubject}
                        className="text-xs text-muted-foreground hover:text-foreground transition-colors underline-offset-2 hover:underline"
                      >
                        {t('subjects.changeCode')}
                      </button>
                    </div>

                    {/* Confirm button — paid courses create an order, free courses join directly */}
                    <button
                      onClick={async () => {
                        if (subjectPreview.price && subjectPreview.price > 0) {
                          // Paid course — create a subscription order,
                          // then open the Payment Summary dialog so the
                          // student can review + click "Pay Now" to call
                          // /api/student/orders/[id]/pay (the existing
                          // Paymob initiation endpoint).
                          setJoiningSubject(true);
                          try {
                            const res = await fetch('/api/student/orders', {
                              method: 'POST',
                              headers: { 'Content-Type': 'application/json', ...(await getCachedAuthHeaders()) },
                              body: JSON.stringify({ subjectIds: [subjectPreview.id] }),
                            });
                            const json = await res.json();
                            if (json.success) {
                              const created = (json.created_orders ?? []).find(
                                (o: { subject_id?: string; id?: string }) => o.subject_id === subjectPreview.id,
                              );
                              if (created?.id) {
                                // Open the Payment Summary dialog with the
                                // server-authoritative order info (including
                                // fees breakdown from v88). The user must
                                // click "Pay Now" to actually initiate the
                                // payment gateway checkout.
                                setPaymentSummaryOrder({
                                  orderId: String(created.id),
                                  subjectName: subjectPreview.name,
                                  amount: Number(created.grand_total ?? created.amount ?? subjectPreview.price),
                                  currency: String(created.currency ?? 'EGP'),
                                  baseAmount: Number(created.base_amount ?? subjectPreview.price),
                                  feesTotal: Number(created.fees_total ?? 0),
                                  grandTotal: Number(created.grand_total ?? subjectPreview.price),
                                  feesBreakdown: (created as { fees_breakdown?: Array<{ code: string; name_ar: string; name_en: string; fee_kind: string; value: number; base_amount: number; calculated_amount: number }> }).fees_breakdown ?? [],
                                });
                                setPaymentSummaryOpen(true);
                                setJoinCodeOpen(false);
                                setSubjectPreview(null);
                                setJoinCodeInput('');
                                fetchSubjects();
                              } else {
                                // v88+ — check if the order was skipped (existing pending order)
                                const skipped = (json.skipped_orders ?? []).find(
                                  (s: { subject_id?: string; order_id?: string }) => s.subject_id === subjectPreview.id,
                                );
                                if (skipped?.order_id) {
                                  setPaymentSummaryOrder({
                                    orderId: String(skipped.order_id),
                                    subjectName: subjectPreview.name,
                                    amount: Number(skipped.grand_total ?? skipped.amount ?? subjectPreview.price),
                                    currency: String(skipped.currency ?? 'EGP'),
                                    baseAmount: Number(skipped.base_amount ?? subjectPreview.price),
                                    feesTotal: Number(skipped.fees_total ?? 0),
                                    grandTotal: Number(skipped.grand_total ?? subjectPreview.price),
                                  });
                                  setPaymentSummaryOpen(true);
                                } else {
                                  // v92+ — check not_available
                                  const notAvailable = (json.not_available ?? []).find(
                                    (n: { subject_id?: string; reason?: string }) => n.subject_id === subjectPreview.id,
                                  );
                                  if (notAvailable?.reason) {
                                    toast.error(notAvailable.reason);
                                  } else {
                                    toast.error(t('subjectsSection.orderCreateRetry'));
                                  }
                                }
                                setJoinCodeOpen(false);
                                setSubjectPreview(null);
                                setJoinCodeInput('');
                                fetchSubjects();
                              }
                            } else {
                              toast.error(json.error || t('common.unexpectedError'));
                            }
                          } catch {
                            toast.error(t('common.unexpectedError'));
                          } finally {
                            setJoiningSubject(false);
                          }
                        } else {
                          // Free course — join directly via existing flow
                          handleConfirmJoinSubject();
                        }
                      }}
                      disabled={joiningSubject || searchingSubject}
                      className="w-full flex items-center justify-center gap-2 rounded-xl bg-teal-600 py-2.5 text-sm font-semibold text-white transition-all duration-200 disabled:opacity-50 disabled:cursor-not-allowed hover:bg-teal-700 active:scale-[0.98] dark:bg-white/10 dark:border dark:border-border dark:text-foreground"
                      style={{
                        boxShadow: `0 2px 12px ${hexToRgba('#14b8a6', 0.35)}`,
                      }}
                    >
                      {joiningSubject ? (
                        <>
                          <Loader2 className="h-4 w-4 animate-spin" />
                          {subjectPreview.price && subjectPreview.price > 0 ? t('subjectsSection.creatingOrder') : t('subjects.sendingRequest')}
                        </>
                      ) : (
                        <>
                          <UserPlus className="h-4 w-4" />
                          {subjectPreview.price && subjectPreview.price > 0 ? t('subjectsSection.subscribeAndPay') : t('subjects.confirmJoin')}
                        </>
                      )}
                    </button>
                  </>
                )}

                {/* Cancel button */}
                <button
                  onClick={() => {
                    if (!joiningSubject && !searchingSubject) {
                      setJoinCodeOpen(false);
                      setSubjectPreview(null);
                    }
                  }}
                  disabled={joiningSubject || searchingSubject}
                  className="w-full rounded-xl border py-2.5 text-sm font-medium text-muted-foreground transition-colors hover:bg-muted disabled:opacity-50"
                >
                  {t('common.cancel')}
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ─── Leave Course Confirm Dialog (student only) ─── */}
      <AnimatePresence>
        {leaveConfirmOpen && (
          <motion.div
            className="fixed inset-0 z-50 flex items-center justify-center p-4"
            variants={modalOverlayVariants}
            initial="hidden"
            animate="visible"
            exit="exit"
          >
            <motion.div
              className="absolute inset-0 bg-black/40 backdrop-blur-sm"
              onClick={() => !leavingSubjectId && setLeaveConfirmOpen(null)}
            />
            <motion.div
              variants={modalContentVariants}
              initial="hidden"
              animate="visible"
              exit="exit"
              className="relative w-full max-w-sm rounded-2xl border bg-background shadow-2xl p-6"
              dir={direction}
            >
              <div className="flex flex-col items-center text-center">
                <div className="flex h-14 w-14 items-center justify-center rounded-full bg-amber-100 mb-4 dark:bg-white/15 dark:border dark:border-border dark:bg-white/15 dark:border dark:border-border dark:border dark:border-border">
                  <LogOut className="h-7 w-7 text-amber-600 dark:text-foreground" />
                </div>
                <h3 className="text-lg font-bold text-foreground mb-2">{t('subjects.leaveCourse')}</h3>
                <p className="text-sm text-muted-foreground mb-2">
                  {t('subjects.leaveConfirmDesc')} &quot;{leaveConfirmOpen.subjectName}&quot;?
                </p>
                <p className="text-xs text-muted-foreground/70 mb-6">
                  {subscriptions[leaveConfirmOpen.subjectId]?.enrollment_method === 'admin_grant'
                    ? t('leaveSubjectWarningGranted')
                    : t('leaveSubjectWarningPaid')}
                </p>
                <div className="flex items-center gap-3 w-full">
                  <button
                    onClick={handleConfirmLeave}
                    disabled={leavingSubjectId !== null}
                    className="flex-1 flex items-center justify-center gap-2 rounded-xl bg-rose-600 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-rose-700 disabled:opacity-60 dark:bg-rose-500/20 dark:backdrop-blur-md dark:border dark:border-rose-500/30 dark:text-rose-300"
                  >
                    {leavingSubjectId ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        {t('subjects.leaving')}
                      </>
                    ) : (
                      <>
                        <LogOut className="h-4 w-4" />
                        {t('subjects.confirmLeave')}
                      </>
                    )}
                  </button>
                  <button
                    onClick={() => setLeaveConfirmOpen(null)}
                    disabled={leavingSubjectId !== null}
                    className="flex-1 rounded-xl border py-2.5 text-sm font-medium text-muted-foreground transition-colors hover:bg-muted disabled:opacity-60"
                  >
                    {t('common.cancel')}
                  </button>
                </div>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ─── Payment Summary Dialog (student checkout) ─── */}
      {/* Rendered at the end so it overlays above everything else when open.
          Opened by either of the two paid-course flows (available-courses
          dialog OR join-by-code dialog) after creating a pending order.
          - For SINGLE-ORDER flow: `order` is set (one pending order).
          - For MULTI-SUBJECT flow: `sessionItems` + `sessionId` are set
            (multiple pending orders grouped into one checkout session).
          The dialog auto-detects which mode based on which props are set. */}
      <PaymentSummaryDialog
        open={paymentSummaryOpen}
        onOpenChange={setPaymentSummaryOpen}
        order={paymentSummaryOrder}
        sessionItems={sessionItems}
        sessionId={sessionId}
        onSessionItemsChange={(updatedItems) => {
          setSessionItems(updatedItems);
          if (updatedItems.length === 0) {
            setSessionId(null);
            setPaymentSummaryOpen(false);
          }
        }}
      />
    </motion.div>
  );
}

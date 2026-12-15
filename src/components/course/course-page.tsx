'use client';

import { subscribePoll } from '@/lib/shared-poller';
import { dedupedGet } from '@/lib/dedupe-fetch';
import { fileServeUrl } from '@/lib/serve-url';
import { useState, useEffect, useCallback, useMemo, useRef, lazy, Suspense } from 'react';
import { SectionErrorBoundary } from '@/components/shared/section-error-boundary';
import { motion, AnimatePresence } from 'framer-motion';
import {
  ChevronLeft,
  BookOpen,
  PenLine,
  Folder,
  FileCheck,
  Video,
  ListChecks,
  MessageCircle,
  Users,
  LayoutDashboard,
  Loader2,
  Hash,
  Copy,
  UserCircle2,
  Check,
  User,
  Pencil,
  Trash2,
  X,
  Sparkles,
  LogOut,
  GraduationCap,
  Calendar,
  ClipboardList,
  BarChart3,
  Pause,
  Play,
  Tag,
  Plus,
  Package,
  BookMarked,
  Undo2,
} from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { getCachedAuthHeaders } from '@/lib/client-auth';
import { useAppStore } from '@/stores/app-store';
import { toast } from 'sonner';
import { formatNameWithTitle } from '@/components/shared/user-avatar';
import type { UserProfile, Subject, SubjectTeacher, CourseTab, Category } from '@/lib/types';
import { useTranslations } from '@/i18n/use-translations';
import SubscriptionPlansSection from '@/components/teacher/subscription-plans-section';
import MascotLoader from '@/components/shared/mascot-loader';
import { useRefundEligibility } from '@/hooks/use-refund-eligibility';

// -------------------------------------------------------
// Lazy-load tab components for performance
// -------------------------------------------------------
const OverviewTab = lazy(() => import('@/components/course/tabs/overview-tab'));
const LecturesTab = lazy(() => import('@/components/course/tabs/lectures-tab'));
const NotesTab = lazy(() => import('@/components/course/tabs/notes-tab'));
const FilesTab = lazy(() => import('@/components/course/tabs/files-tab'));
const VideosTab = lazy(() => import('@/components/course/tabs/videos-tab'));
const ExamsTab = lazy(() => import('@/components/course/tabs/exams-tab'));
const AssignmentsTab = lazy(() => import('@/components/course/tabs/assignments-tab'));
const ChatTab = lazy(() => import('@/components/course/tabs/chat-tab'));
const StudentsTab = lazy(() => import('@/components/course/tabs/students-tab'));
const TeamsTab = lazy(() => import('@/components/course/tabs/teams-tab'));
const PollsTab = lazy(() => import('@/components/shared/polls-section'));
const LessonsTab = lazy(() => import('@/components/course/tabs/lessons-tab'));
const ScormTab = lazy(() => import('@/components/course/tabs/scorm-tab'));
const QuestionBankTab = lazy(() => import('@/components/course/tabs/question-bank-tab'));

// Tab loading fallback
function TabLoader() {
  return (
    <div className="flex items-center justify-center py-16">
      <MascotLoader kind="book" size={72} />
    </div>
  );
}

// -------------------------------------------------------
// Props
// -------------------------------------------------------
interface CoursePageProps {
  profile: UserProfile;
  role: 'teacher' | 'student';
}

// -------------------------------------------------------
// Tab configuration
// -------------------------------------------------------
interface TabConfig {
  id: CourseTab;
  labelKey: string;
  icon: React.ReactNode;
  teacherOnly?: boolean;
}

const TABS: TabConfig[] = [
  { id: 'overview', labelKey: 'course.tabOverview', icon: <LayoutDashboard className="h-4 w-4 sm:h-4 sm:w-4" /> },
  { id: 'lectures', labelKey: 'course.tabLectures', icon: <BookOpen className="h-4 w-4 sm:h-4 sm:w-4" /> },
  { id: 'notes', labelKey: 'course.tabNotes', icon: <PenLine className="h-4 w-4 sm:h-4 sm:w-4" /> },
  { id: 'files', labelKey: 'course.tabFiles', icon: <Folder className="h-4 w-4 sm:h-4 sm:w-4" /> },
  { id: 'videos', labelKey: 'course.tabVideos', icon: <Video className="h-4 w-4 sm:h-4 sm:w-4" /> },
  { id: 'exams', labelKey: 'course.tabExams', icon: <FileCheck className="h-4 w-4 sm:h-4 sm:w-4" /> },
  { id: 'assignments', labelKey: 'course.tabAssignments', icon: <ListChecks className="h-4 w-4 sm:h-4 sm:w-4" /> },
  { id: 'chat', labelKey: 'course.tabChat', icon: <MessageCircle className="h-4 w-4 sm:h-4 sm:w-4" /> },
  { id: 'students', labelKey: 'course.tabStudents', icon: <Users className="h-4 w-4 sm:h-4 sm:w-4" />, teacherOnly: true },
  { id: 'teams', labelKey: 'course.tabTeams', icon: <ClipboardList className="h-4 w-4 sm:h-4 sm:w-4" />, teacherOnly: true },
  { id: 'polls', labelKey: 'course.tabPolls', icon: <BarChart3 className="h-4 w-4 sm:h-4 sm:w-4" /> },
  { id: 'lessons', labelKey: 'course.tabLessons', icon: <BookOpen className="h-4 w-4 sm:h-4 sm:w-4" /> },
  { id: 'scorm', labelKey: 'course.tabScorm', icon: <Package className="h-4 w-4 sm:h-4 sm:w-4" />, teacherOnly: true },
];

// -------------------------------------------------------
// Color utilities
// -------------------------------------------------------
function hexToRgb(hex: string): { r: number; g: number; b: number } | null {
  const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
  return result
    ? {
        r: parseInt(result[1], 16),
        g: parseInt(result[2], 16),
        b: parseInt(result[3], 16),
      }
    : null;
}

function darkenColor(hex: string, amount: number): string {
  const rgb = hexToRgb(hex);
  if (!rgb) return hex;
  const r = Math.max(0, Math.round(rgb.r * (1 - amount)));
  const g = Math.max(0, Math.round(rgb.g * (1 - amount)));
  const b = Math.max(0, Math.round(rgb.b * (1 - amount)));
  return `rgb(${r}, ${g}, ${b})`;
}

function hexToRgba(hex: string, alpha: number): string {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

// -------------------------------------------------------
// Subject colors for edit modal
// -------------------------------------------------------
const SUBJECT_COLORS = [
  '#0369A1', '#14b8a6', '#f59e0b', '#ef4444',
  '#8b5cf6', '#ec4899', '#06b6d4', '#84cc16',
];

// -------------------------------------------------------
// Animation variants
// -------------------------------------------------------
const pageVariants = {
  hidden: { opacity: 0 },
  visible: { opacity: 1, transition: { duration: 0.4, ease: 'easeOut' as const } },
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
export default function CoursePage({ profile, role }: CoursePageProps) {
  const { t, direction, locale } = useTranslations();
  const { selectedSubjectId, courseTab, setSelectedSubjectId, setCourseTab, openProfile } = useAppStore();
  // «إنشاء اختبار الدرس» / «إنشاء اختبار الوحدة»: the lessons tab asks for the editor and says
  // which lesson or unit the quiz belongs to; the exams tab opens pre-filled with it, once.
  const [quizPrefill, setQuizPrefill] = useState<{ lesson_id?: string; unit_id?: string; label?: string } | null>(null);

  // Translation-derived level values (locale-aware)
  const t_level1 = t('course.level1');
  const t_level2 = t('course.level2');
  const t_level3 = t('course.level3');
  const t_level4 = t('course.level4');
  const t_level5 = t('course.level5');
  const t_subLevel1 = t('course.subLevel1');
  const t_subLevel2 = t('course.subLevel2');

  // ─── Translation helpers for level/sub_level (DB stores Arabic, need to translate for English locale) ───
  const LEVEL_VALUES_AR = ['الفرقة الأولى', 'الفرقة الثانية', 'الفرقة الثالثة', 'الفرقة الرابعة', 'الفرقة الخامسة'] as const;
  const SUB_LEVEL_VALUES_AR = ['المستوى الأول', 'المستوى الثاني'] as const;
  const translateLevel = (level: string): string => {
    const idx = LEVEL_VALUES_AR.indexOf(level as typeof LEVEL_VALUES_AR[number]);
    if (idx !== -1) return t(`course.level${idx + 1}`);
    return level;
  };
  const translateSubLevel = (subLevel: string): string => {
    const idx = SUB_LEVEL_VALUES_AR.indexOf(subLevel as typeof SUB_LEVEL_VALUES_AR[number]);
    if (idx !== -1) return t(`course.subLevel${idx + 1}`);
    return subLevel;
  };

  // Filter options (locale-aware) — use course.levelN / course.subLevelN translations
  // which exist in messages/*.json. The old 'levels.first' / 'sublevels.first' keys
  // were in the wrong translation file and caused empty dropdown options.
  const LEVEL_OPTIONS = [
    { value: t_level1, label: t_level1 },
    { value: t_level2, label: t_level2 },
    { value: t_level3, label: t_level3 },
    { value: t_level4, label: t_level4 },
    { value: t_level5, label: t_level5 },
  ];

  const SUB_LEVEL_OPTIONS = [
    { value: t_subLevel1, label: t_subLevel1 },
    { value: t_subLevel2, label: t_subLevel2 },
  ];

  const [subject, setSubject] = useState<Subject | null>(null);
  const [loading, setLoading] = useState(true);
  const [teacherName, setTeacherName] = useState<string>('');
  const [teacherId, setTeacherId] = useState<string | null>(null);
  const [coTeachers, setCoTeachers] = useState<SubjectTeacher[]>([]);
  const [copiedCode, setCopiedCode] = useState(false);

  // Is the current user the subject owner (not a co-teacher)?
  const isOwner = role === 'teacher' && subject?.teacher_id === profile.id;

  // ─── Edit subject modal state ───
  const [editModalOpen, setEditModalOpen] = useState(false);
  const [editName, setEditName] = useState('');
  const [editTerm, setEditTerm] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [descExpanded, setDescExpanded] = useState(false);
  const [editColor, setEditColor] = useState(SUBJECT_COLORS[0]);
  const [editLevel, setEditLevel] = useState('');
  const [editSubLevel, setEditSubLevel] = useState('');
  const [editCategory, setEditCategory] = useState('');
  const [editThumb, setEditThumb] = useState<File | null>(null);
  const editThumbRef = useRef<HTMLInputElement>(null);
  const [editPrice, setEditPrice] = useState('0');
  // The plans as the plans section just loaded them, so the price field can show
  // the price that is actually in force instead of a rule sentence.
  const [editorPlans, setEditorPlans] = useState<Array<{ id: string; price: number; duration_days: number; period_label?: string | null; period_type?: string | null; is_active: boolean; is_default?: boolean | null }>>([]);
  const [savingSubject, setSavingSubject] = useState(false);

  // ─── Categories state ───
  const [categories, setCategories] = useState<Category[]>([]);

  // ─── Helper: get category display name based on locale ───
  const getCategoryName = useCallback((cat: Category): string => {
    return locale === 'ar' ? cat.name_ar : cat.name_en || cat.name_ar;
  }, [locale]);

  // ─── Delete subject state ───
  const [deletingSubject, setDeletingSubject] = useState(false);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);

  // ─── Pause/Activate subject state ───
  const [togglingPause, setTogglingPause] = useState(false);

  // ─── Student suspension state (per-course) ───
  // When a student is suspended from THIS course by the teacher/agent,
  // we block access to all course content (similar to is_paused but
  // student-specific).
  const [studentSuspended, setStudentSuspended] = useState(false);
  const [suspensionReason, setSuspensionReason] = useState<string | null>(null);
  const [suspensionExpiresAt, setSuspensionExpiresAt] = useState<string | null>(null);

  // ─── Leave course state (student only) ───
  const [leavingCourse, setLeavingCourse] = useState(false);
  const [leaveConfirmOpen, setLeaveConfirmOpen] = useState(false);
  // Inside the refund request window the course header offers a refund request
  // instead of leaving; outside it, leaving stays as it was.
  const refund = useRefundEligibility(role === 'student');

  // Subject color with fallback
  const subjectColor = subject?.color || '#0D9488';

  // Gradient colors
  const gradientFrom = subjectColor;
  const gradientTo = useMemo(() => darkenColor(subjectColor, 0.35), [subjectColor]);

  // -------------------------------------------------------
  // Fetch subject data — OPTIMIZED: parallel fetch with teacher name
  // -------------------------------------------------------
  const fetchSubject = useCallback(async () => {
    if (!selectedSubjectId) {
      setSubject(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      // Fetch subject and teacher name in parallel
      const [subjectResult, teacherResult] = await Promise.all([
        supabase.from('subjects').select('*').eq('id', selectedSubjectId).single(),
        role === 'student'
          ? supabase.from('subjects').select('teacher_id').eq('id', selectedSubjectId).single()
          : Promise.resolve({ data: null }),
      ]);

      const { data, error } = subjectResult;

      if (error) {
        console.error('Error fetching subject:', error);
        setSubject(null);
      } else {
        setSubject(data as Subject);

        // Fetch teacher name and co-teachers for students
        if (role === 'student' && data) {
          const tid = (data as Subject).teacher_id;
          if (tid) {
            setTeacherId(tid);
            supabase
              .from('users_public')
              .select('name, title_id, gender, role')
              .eq('id', tid)
              .single()
              .then(({ data: teacher }) => {
                if (teacher) {
                  const teacherData = teacher as { name: string; title_id?: string | null; gender?: string | null; role?: string | null };
                  setTeacherName(formatNameWithTitle(teacherData.name, teacherData.role, teacherData.title_id, teacherData.gender, t));
                }
              }, () => {});
          }

          // Fetch co-teachers for students
          fetch(`/api/subject-teachers?subjectId=${data.id}`)
            .then(res => res.json())
            .then(result => {
              if (result.success && result.coTeachers) {
                setCoTeachers(result.coTeachers.filter((ct: SubjectTeacher) => ct.role === 'co_teacher'));
              }
            })
            .catch(() => {});
        }

        // Fetch co-teachers for teacher view (to determine isCoTeacher)
        if (role === 'teacher' && data) {
          fetch(`/api/subject-teachers?subjectId=${data.id}`)
            .then(res => res.json())
            .then(result => {
              if (result.success && result.coTeachers) {
                setCoTeachers(result.coTeachers.filter((ct: SubjectTeacher) => ct.role === 'co_teacher'));
              }
            })
            .catch(() => {});
        }
      }
    } catch (err) {
      console.error('Fetch subject error:', err);
      setSubject(null);
    } finally {
      setLoading(false);
    }
  }, [selectedSubjectId, role]);

  useEffect(() => {
    fetchSubject();
  }, [fetchSubject]);

  // -------------------------------------------------------
  // v130: Fetch student's per-course suspension status for THIS subject
  // If suspended, block course content access (like is_paused but per-student)
  // -------------------------------------------------------
  useEffect(() => {
    if (!selectedSubjectId || role !== 'student') return;
    let cancelled = false;

    const checkSuspension = async () => {
      try {
        const res = await dedupedGet('/api/student/suspensions', await getCachedAuthHeaders());
        const json = await res.json();
        if (cancelled) return;
        if (json.success && json.by_course) {
          const courseSusp = json.by_course.find(
            (c: { subject_id: string }) => c.subject_id === selectedSubjectId
          );
          if (courseSusp) {
            setStudentSuspended(true);
            setSuspensionReason(courseSusp.suspension?.reason ?? null);
            setSuspensionExpiresAt(courseSusp.suspension?.expires_at ?? null);
          } else {
            setStudentSuspended(false);
            setSuspensionReason(null);
            setSuspensionExpiresAt(null);
          }
        }
      } catch {
        // Non-fatal — don't block course if check fails
      }
    };

    checkSuspension();
    // Re-check to catch expiry: shared timer, refreshed on return to the tab.
    const off = subscribePoll(`course-suspension:${selectedSubjectId ?? ''}`, 120_000, checkSuspension);
    return () => { cancelled = true; off(); };
  }, [selectedSubjectId, role]);

  // -------------------------------------------------------
  // Fetch categories (teacher only, for edit modal dropdown)
  // -------------------------------------------------------
  useEffect(() => {
    if (!subject?.teacher_id) return;
    supabase
      .from('categories')
      .select('*')
      .eq('teacher_id', subject.teacher_id)
      .order('name_ar', { ascending: true })
      .then(({ data, error }) => {
        if (!error && data) setCategories(data as Category[]);
      });
  }, [role, subject?.teacher_id]);

  // -------------------------------------------------------
  // Real-time subscription for categories — instant updates
  // -------------------------------------------------------
  useEffect(() => {
    if (!subject?.teacher_id) return;
    const channel = supabase
      .channel(`categories-course-${subject.teacher_id}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'categories', filter: `teacher_id=eq.${subject.teacher_id}` }, (payload) => {
        const newCat = payload.new as Category;
        if (newCat) {
          setCategories(prev => {
            if (prev.some(c => c.id === newCat.id)) return prev;
            return [...prev, newCat];
          });
        }
      })
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'categories', filter: `teacher_id=eq.${subject.teacher_id}` }, (payload) => {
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
  }, [subject?.teacher_id]);

  // -------------------------------------------------------
  // Supabase Realtime: subscribe to subject changes (UPDATE/DELETE)
  // Uses selectedSubjectId (available immediately) instead of subject?.id
  // Re-fetches full subject on UPDATE for data consistency
  // -------------------------------------------------------
  useEffect(() => {
    if (!selectedSubjectId) return;

    const channel = supabase
      .channel(`subject-meta-${selectedSubjectId}`)
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'subjects', filter: `id=eq.${selectedSubjectId}` }, () => {
        // Re-fetch full subject to ensure data consistency (payload.new may be partial)
        supabase.from('subjects').select('*').eq('id', selectedSubjectId).single()
          .then(({ data }) => {
            if (data) setSubject(prev => prev ? { ...prev, ...(data as Subject) } : (data as Subject));
          });
      })
      .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'subjects', filter: `id=eq.${selectedSubjectId}` }, () => {
        toast.info(t('course.toastSubjectDeleted'));
        setSelectedSubjectId(null);
        setCourseTab('overview');
        setSubject(null);
      })
      .subscribe();

    return () => { supabase.removeChannel(channel); };
  }, [selectedSubjectId]);

  // -------------------------------------------------------
  // BroadcastChannel for cross-tab pause/unpause sync
  // (works on same device/browser across tabs)
  // -------------------------------------------------------
  useEffect(() => {
    if (!subject?.id) return;
    const bc = new BroadcastChannel('subject-pause-sync');
    const handleMessage = (e: MessageEvent) => {
      const { subjectId, isPaused } = e.data || {};
      if (subjectId === subject?.id && typeof isPaused === 'boolean') {
        setSubject(prev => prev ? { ...prev, is_paused: isPaused } : prev);
      }
    };
    bc.addEventListener('message', handleMessage);
    return () => { bc.removeEventListener('message', handleMessage); bc.close(); };
  }, [subject?.id]);

  // -------------------------------------------------------
  // Handle back navigation
  // -------------------------------------------------------
  const handleBack = () => {
    setSelectedSubjectId(null);
    setCourseTab('overview');
    setSubject(null);
  };

  // -------------------------------------------------------
  // Available tabs based on role
  // -------------------------------------------------------
  const availableTabs = TABS.filter((tab) => !tab.teacherOnly || role === 'teacher');

  // -------------------------------------------------------
  // Copy join code
  // -------------------------------------------------------
  const handleCopyCode = () => {
    if (!subject?.join_code) return;
    navigator.clipboard.writeText(subject.join_code);
    setCopiedCode(true);
    setTimeout(() => setCopiedCode(false), 2000);
  };

  // -------------------------------------------------------
  // Open edit subject modal
  // -------------------------------------------------------
  const handleOpenEditModal = () => {
    if (!subject) return;
    setEditName(subject.name);
    setEditTerm(subject.term_label || '');
    setEditDesc(subject.description || '');
    setEditColor(subject.color || SUBJECT_COLORS[0]);
    setEditLevel(subject.level || '');
    setEditSubLevel(subject.sub_level || '');
    setEditCategory(subject.category_id || '');
    setEditPrice(String(subject.price ?? 0));
    setEditThumb(null);
    if (editThumbRef.current) editThumbRef.current.value = '';
    setEditModalOpen(true);
  };

  // -------------------------------------------------------
  // Save edited subject
  // -------------------------------------------------------
  const handleSaveSubject = async () => {
    const name = editName.trim();
    if (!name) {
      toast.error(t('course.toastSubjectNameRequired'));
      return;
    }
    setSavingSubject(true);
    try {
      // Upload thumbnail if a new one was selected
      let newThumbnailUrl: string | null | undefined = undefined; // undefined = don't change
      if (editThumb) {
        // Same server route the creation form uses: the bucket's own upload policy refuses a teacher
        // who owns no course yet, and a failure here used to be swallowed, leaving the old image.
        try {
          const { data: sessionData } = await supabase.auth.getSession();
          const token = sessionData.session?.access_token;
          const body = new FormData();
          body.append('file', editThumb);
          const res = await fetch('/api/teacher/subjects/cover', {
            method: 'POST',
            headers: token ? { Authorization: `Bearer ${token}` } : undefined,
            body,
          });
          const json = await res.json().catch(() => null) as { success?: boolean; url?: string } | null;
          if (res.ok && json?.success && json.url) {
            newThumbnailUrl = json.url;
          } else {
            console.error('Cover upload failed:', res.status);
            toast.error(t('subjectsSection.coverUploadFailed'));
          }
        } catch (coverErr) {
          console.error('Cover upload error:', coverErr);
          toast.error(t('subjectsSection.coverUploadFailed'));
        }
      }

      const updateData: Record<string, unknown> = {
        name,
        description: editDesc.trim() || null,
        color: editColor,
        level: editLevel || null,
        sub_level: editSubLevel || null,
        category_id: editCategory || null,
        // v69: server-side-validated price (Math.max(0, ...) is defense-in-depth
        // on top of the DB CHECK constraint added by v69_subject_price_check.sql).
        price: Math.max(0, Number(editPrice) || 0),
        // v217: the teacher's own word for what this course is (مقرر، مادة، كورس...); empty = platform default.
        term_label: editTerm.trim() || null,
      };
      if (newThumbnailUrl !== undefined) {
        updateData.thumbnail_url = newThumbnailUrl;
      }

      const { error } = await supabase
        .from('subjects')
        .update(updateData)
        .eq('id', subject!.id);

      if (error) {
        console.error('Error updating subject:', error);
        toast.error(t('course.toastSubjectUpdateFailed'));
      } else {
        toast.success(t('course.toastSubjectUpdated'));
        setSubject((prev) => prev ? {
          ...prev,
          name,
          description: editDesc.trim() || undefined,
          color: editColor,
          level: editLevel || undefined,
          sub_level: editSubLevel || undefined,
          category_id: editCategory || null,
          price: Math.max(0, Number(editPrice) || 0),
          term_label: editTerm.trim() || null,
          ...(newThumbnailUrl !== undefined ? { thumbnail_url: newThumbnailUrl } : {}),
        } : prev);
        setEditModalOpen(false);
      }
    } catch (err) {
      console.error('Save subject error:', err);
      toast.error(t('common.toastError'));
    } finally {
      setSavingSubject(false);
    }
  };

  // -------------------------------------------------------
  // Delete subject
  // -------------------------------------------------------
  const handleDeleteSubject = async () => {
    if (!subject) return;
    setDeletingSubject(true);
    try {
      const subjectId = subject.id;
      const { error } = await supabase.from('subjects').delete().eq('id', subjectId);
      if (error) {
        console.error('Delete subject error:', error);
        toast.error(t('course.toastSubjectDeleteFailed'));
      } else {
        toast.success(t('course.toastSubjectDeleted'));
        // Dispatch event so subjects-section can remove it from local state instantly
        // (Realtime will also fire, but this gives immediate feedback)
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('subject-deleted', { detail: { subjectId } }));
        }
        handleBack();
      }
    } catch (err) {
      console.error('Delete subject catch error:', err);
      toast.error(t('common.toastError'));
    } finally {
      setDeletingSubject(false);
      setDeleteConfirmOpen(false);
    }
  };

  // -------------------------------------------------------
  // Toggle subject pause/activate (teacher only)
  // -------------------------------------------------------
  const handleTogglePause = async () => {
    if (!subject) return;
    setTogglingPause(true);
    const newPaused = !subject.is_paused;
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const token = session?.access_token || '';
      const res = await fetch('/api/subject-pause', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ subjectId: subject.id, isPaused: newPaused }),
      });
      const data = await res.json();

      if (!res.ok || data.error) {
        console.error('Toggle pause error:', data.error);
        toast.error(newPaused ? t('course.toastSubjectPauseFailed') : t('course.toastSubjectActivateFailed'));
      } else {
        setSubject(prev => prev ? { ...prev, is_paused: newPaused } : prev);
        // Broadcast via BroadcastChannel (cross-tab) + CustomEvent (same-tab)
        if (typeof window !== 'undefined') {
          // Cross-tab sync
          try {
            const bc = new BroadcastChannel('subject-pause-sync');
            bc.postMessage({ subjectId: subject.id, isPaused: newPaused });
            bc.close();
          } catch { /* BroadcastChannel not supported */ }
          // Same-tab sync (subjects-section, etc.)
          window.dispatchEvent(new CustomEvent('subject-pause-changed', { detail: { subjectId: subject.id, isPaused: newPaused } }));
        }
        toast.success(newPaused ? t('course.toastSubjectPaused') : t('course.toastSubjectActivated'));
      }
    } catch {
      toast.error(t('common.toastError'));
    } finally {
      setTogglingPause(false);
    }
  };

  // -------------------------------------------------------
  // Leave course (student only)
  // -------------------------------------------------------
  const handleLeaveCourse = async () => {
    if (!subject) return;
    setLeavingCourse(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const token = session?.access_token || '';
      const res = await fetch('/api/leave-subject', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ action: 'leave', subjectId: subject.id }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        toast.success(data.message);
        handleBack();
      } else {
        toast.error(data.error || t('course.toastLeaveFailed'));
      }
    } catch {
      toast.error(t('common.toastError'));
    } finally {
      setLeavingCourse(false);
      setLeaveConfirmOpen(false);
    }
  };

  // -------------------------------------------------------
  // Loading state
  // -------------------------------------------------------
  if (loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <MascotLoader kind="book" size={96} />
      </div>
    );
  }

  // -------------------------------------------------------
  // No subject selected
  // -------------------------------------------------------
  if (!subject) {
    return (
      <div className="flex flex-col items-center justify-center py-20">
        <div className="flex h-16 w-16 items-center justify-center rounded-full bg-sky-100 dark:bg-white/15 dark:border dark:border-border mb-4">
          <BookOpen className="h-8 w-8 text-sky-700 dark:text-foreground" />
        </div>
        <p className="text-lg font-semibold text-foreground mb-1">{t('course.subjectNotFound')}</p>
        <p className="text-sm text-muted-foreground mb-4">{t('course.subjectNotFoundDesc')}</p>
        <button
          onClick={handleBack}
          className="flex items-center gap-2 rounded-lg bg-sky-700 px-4 py-2.5 text-sm font-medium text-white shadow-sm transition-colors hover:bg-sky-800 dark:bg-sky-700 dark:text-white"
        >
          <ChevronLeft className="h-4 w-4" />
          {t('course.backToSubjects')}
        </button>
      </div>
    );
  }

  // -------------------------------------------------------
  // Render tab content with lazy loading
  // -------------------------------------------------------
  const renderTabContent = () => {
    const commonProps = {
      profile,
      role,
      subjectId: subject.id,
      subject,
      teacherName,
    };

    return (
      <Suspense fallback={<TabLoader />}>
        {courseTab === 'overview' && <OverviewTab {...commonProps} />}
        {courseTab === 'lectures' && <LecturesTab {...commonProps} />}
        {courseTab === 'notes' && <NotesTab {...commonProps} />}
        {courseTab === 'files' && <FilesTab {...commonProps} />}
        {courseTab === 'videos' && <VideosTab {...commonProps} />}
        {courseTab === 'exams' && (
          <SectionErrorBoundary name={t('course.exams')}>
            <ExamsTab {...commonProps} prefill={quizPrefill} onPrefillUsed={() => setQuizPrefill(null)} />
          </SectionErrorBoundary>
        )}
        {courseTab === 'questionBank' && (
          <SectionErrorBoundary name={t('course.tabQuestionBank') || 'Question Bank'}>
            <QuestionBankTab {...commonProps} />
          </SectionErrorBoundary>
        )}
        {courseTab === 'assignments' && <AssignmentsTab {...commonProps} />}
        {courseTab === 'chat' && <ChatTab {...commonProps} />}
        {courseTab === 'students' && role === 'teacher' && <StudentsTab {...commonProps} />}
        {courseTab === 'teams' && role === 'teacher' && (
          <SectionErrorBoundary name={t('course.teams')}>
            <TeamsTab subjectId={subject.id} profile={profile} />
          </SectionErrorBoundary>
        )}
        {courseTab === 'polls' && <PollsTab profile={profile} role={role} subjectId={subject.id} subject={subject} />}
        {courseTab === 'lessons' && (
          <SectionErrorBoundary name={t('course.tabLessons') || 'Lessons'}>
            <LessonsTab
              profile={profile}
              role={role}
              subject={subject}
              onRequestQuiz={(target) => {
                setQuizPrefill(target);
                setCourseTab('exams');
              }}
            />
          </SectionErrorBoundary>
        )}
        {courseTab === 'scorm' && (
          <SectionErrorBoundary name={t('course.tabScorm') || 'SCORM'}>
            <ScormTab profile={profile} role={role} subject={subject} />
          </SectionErrorBoundary>
        )}
      </Suspense>
    );
  };

  return (
    <motion.div
      variants={pageVariants}
      initial="hidden"
      animate="visible"
      className="space-y-0"
    >
      {/* ============================================ */}
      {/* GRADIENT BANNER HEADER                       */}
      {/* ============================================ */}
      <div
        className="relative overflow-hidden rounded-2xl"
        style={{
          background: `linear-gradient(135deg, ${gradientFrom} 0%, ${gradientTo} 100%)`,
          minHeight: '150px',
        }}
      >
        {/* Decorative dot pattern overlay */}
        <div
          className="absolute inset-0 opacity-[0.08]"
          style={{
            backgroundImage: `radial-gradient(circle, white 1px, transparent 1px)`,
            backgroundSize: '24px 24px',
          }}
        />

        {/* Decorative large faded circle */}
        <div
          className="absolute -top-16 -start-16 h-64 w-64 rounded-full opacity-[0.07]"
          style={{ backgroundColor: 'white' }}
        />
        <div
          className="absolute -bottom-12 -end-12 h-48 w-48 rounded-full opacity-[0.05]"
          style={{ backgroundColor: 'white' }}
        />

        {/* Banner content */}
        <div className="relative z-10 flex flex-col justify-between p-5 md:p-6" style={{ minHeight: '150px' }}>
          {/* Top row: back button + breadcrumb + actions */}
          <div className="flex items-start justify-between gap-3">
            {/* Back button + breadcrumb */}
            <div className="flex items-center gap-2.5 min-w-0">
              <button
                onClick={handleBack}
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-black/15 backdrop-blur-sm text-white transition-all hover:bg-black/25 active:scale-95"
                aria-label={t('course.backToSubjects')}
              >
                <ChevronLeft className={`h-5 w-5 ${direction === 'rtl' ? '' : 'rotate-180'}`} />
              </button>
              {/* Breadcrumb: Subjects » Category Name */}
              <div className="flex items-center gap-1.5 min-w-0 text-white/70 text-xs truncate">
                <button onClick={handleBack} className="hover:text-white transition-colors shrink-0">
                  {t('nav.subjects')}
                </button>
                {subject.category_id && (() => {
                  const cat = categories.find(c => c.id === subject.category_id);
                  if (!cat) return null;
                  return (
                    <>
                      <ChevronLeft className={`h-3 w-3 shrink-0 ${direction === 'rtl' ? '' : 'rotate-180'}`} />
                      <span className="truncate">{getCategoryName(cat)}</span>
                    </>
                  );
                })()}
              </div>
            </div>

            {/* Right side: action buttons + join code + teacher name */}
            <div className="flex flex-col items-end gap-2">
              {/* Teacher action buttons row — only for subject owner */}
              {role === 'teacher' && isOwner && (
                <div className="flex items-center gap-1.5">
                  {/* Edit button */}
                  <button
                    onClick={handleOpenEditModal}
                    className="flex h-8 w-8 items-center justify-center rounded-full bg-black/15 backdrop-blur-sm text-white transition-all hover:bg-black/25 active:scale-95"
                    title={t('course.editSubject')}
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                  {/* Delete button */}
                  <button
                    onClick={() => setDeleteConfirmOpen(true)}
                    disabled={deletingSubject}
                    className="flex h-8 w-8 items-center justify-center rounded-full bg-white/20 backdrop-blur-sm text-white transition-all hover:bg-rose-400/40 active:scale-95"
                    title={t('course.deleteSubject')}
                  >
                    {deletingSubject ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Trash2 className="h-3.5 w-3.5" />
                    )}
                  </button>
                  {/* Pause/Activate button */}
                  <button
                    onClick={handleTogglePause}
                    disabled={togglingPause}
                    className={`group relative flex items-center gap-2.5 rounded-full px-4 py-2 backdrop-blur-md text-white text-xs font-semibold transition-all duration-300 active:scale-95 overflow-hidden border ${
                      subject?.is_paused
                        ? 'bg-emerald-500/20 border-emerald-400/30 hover:bg-emerald-500/30 hover:border-emerald-400/50 shadow-[0_0_24px_rgba(16,185,129,0.12)] dark:bg-white/10 dark:border dark:border-border'
                        : 'bg-amber-500/20 border-amber-400/30 hover:bg-amber-500/30 hover:border-amber-400/50 shadow-[0_0_24px_rgba(245,158,11,0.12)] dark:bg-white/10 dark:border dark:border-border'
                    }`}
                    title={subject?.is_paused ? t('course.activateSubject') : t('course.pauseSubject')}
                  >
                    {/* Shimmer effect on hover */}
                    <span className={`absolute inset-0 -translate-x-full group-hover:translate-x-full transition-transform duration-700 ${
                      subject?.is_paused
                        ? 'bg-gradient-to-r from-transparent via-emerald-400/10 to-transparent dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border'
                        : 'bg-gradient-to-r from-transparent via-amber-400/10 to-transparent dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border'
                    }`} />
                    {togglingPause ? (
                      <Loader2 className="h-5 w-5 animate-spin shrink-0" />
                    ) : subject?.is_paused ? (
                      <div className="relative flex h-6 w-6 items-center justify-center rounded-full bg-emerald-500 shadow-md shadow-emerald-500/40 transition-transform duration-300 group-hover:scale-110 shrink-0 dark:shadow-md dark:shadow-black/20 dark:bg-white/15 dark:border dark:border-border dark:border dark:border-border">
                        <Play className="h-3 w-3 fill-white text-white ml-0.5" />
                      </div>
                    ) : (
                      <div className="relative flex h-6 w-6 items-center justify-center rounded-full bg-amber-500 shadow-md shadow-amber-500/40 transition-transform duration-300 group-hover:scale-110 shrink-0 dark:shadow-md dark:shadow-black/20 dark:bg-white/15 dark:border dark:border-border dark:border dark:border-border">
                        <Pause className="h-3 w-3 fill-white text-white" />
                      </div>
                    )}
                    <span className="relative tracking-wide">{subject?.is_paused ? t('course.activateSubject') : t('course.pauseSubject')}</span>
                  </button>
                </div>
              )}

              {/* Student: Leave course button (hidden for paused courses) */}
              {role === 'student' && !subject.is_paused && (() => {
                const refundState = refund.stateFor(subject.id);
                if (refundState === 'can_request') {
                  return (
                    <button
                      onClick={async () => {
                        const r = await refund.requestRefund(subject.id);
                        if (r.ok) toast.success(t('refundRequests.sent'));
                        else toast.error(r.error || t('refundRequests.fail'));
                      }}
                      disabled={refund.busy === subject.id}
                      className="flex items-center gap-1.5 rounded-full bg-black/10 backdrop-blur-sm px-3 py-1.5 text-xs text-white/90 hover:bg-sky-500/40 hover:text-white transition-colors disabled:opacity-50"
                      title={t('refundRequests.button')}
                    >
                      {refund.busy === subject.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Undo2 className="h-3.5 w-3.5" />}
                      {t('refundRequests.button')}
                    </button>
                  );
                }
                if (refundState !== 'closed') {
                  return (
                    <span className="flex items-center gap-1.5 rounded-full bg-black/10 backdrop-blur-sm px-3 py-1.5 text-xs text-white/90">
                      {refundState === 'requested'
                        ? t('refundRequests.pending')
                        : refundState === 'approved' || refundState === 'refund_pending'
                          ? t('refundRequests.approved')
                          : refundState === 'refund_failed'
                            ? t('refundRequests.refundFailed')
                            : t('subscriptionHistory.statusRefunded')}
                    </span>
                  );
                }
                return (
                  <button
                    onClick={() => setLeaveConfirmOpen(true)}
                    className="flex items-center gap-1.5 rounded-full bg-black/10 backdrop-blur-sm px-3 py-1.5 text-xs text-white/90 hover:bg-rose-500/40 hover:text-white transition-colors"
                    title={t('course.leaveSubject')}
                  >
                    <LogOut className="h-3.5 w-3.5" />
                    {t('course.leave')}
                  </button>
                );
              })()}

              {/* Join code pill badge — teachers only */}
              {role === 'teacher' && subject.join_code && (
                <button
                  onClick={handleCopyCode}
                  className="group flex items-center gap-1.5 rounded-full bg-black/15 backdrop-blur-sm px-3 py-1.5 text-xs font-medium text-white transition-all hover:bg-black/25 active:scale-95"
                >
                  <Hash className="h-3 w-3 opacity-70" />
                  <span className="font-mono tracking-wider text-xs font-semibold">{subject.join_code}</span>
                  <span className="mx-1 h-3 w-px bg-white/30" />
                  {copiedCode ? (
                    <motion.span
                      initial={{ scale: 0.5, opacity: 0 }}
                      animate={{ scale: 1, opacity: 1 }}
                      className="flex items-center gap-1 text-xs"
                    >
                      <Check className="h-3.5 w-3.5" />
                      {t('course.copied')}
                    </motion.span>
                  ) : (
                    <Copy className="h-3.5 w-3.5 opacity-70 transition-opacity group-hover:opacity-100" />
                  )}
                </button>
              )}

              {/* Teachers list (students only) — clickable to open profile */}
              {role === 'student' && teacherName && teacherId && (
                <div className="flex items-center gap-1.5 flex-wrap justify-end">
                  <User className="h-3.5 w-3.5 opacity-70 text-white/70 shrink-0" />
                  <button
                    type="button"
                    onClick={() => openProfile(teacherId)}
                    className="rounded-full bg-black/10 backdrop-blur-sm px-2.5 py-1 text-xs text-white/90 hover:bg-black/20 hover:text-white transition-colors"
                  >
                    {teacherName}
                  </button>
                  {coTeachers.map((ct) => {
                    const ctName = formatNameWithTitle(
                      ct.teacher_name || t('roles.teacher'),
                      'teacher',
                      ct.teacher_title_id,
                      ct.teacher_gender,
                      t
                    );
                    return (
                      <button
                        key={ct.id}
                        type="button"
                        onClick={() => openProfile(ct.teacher_id)}
                        className="rounded-full bg-black/10 backdrop-blur-sm px-2.5 py-1 text-xs text-white/90 hover:bg-black/20 hover:text-white transition-colors"
                      >
                        {ctName}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* Bottom row: subject info */}
          <div className="mt-auto">
            <div className="min-w-0">
              <h1 className="text-2xl md:text-3xl font-bold text-white truncate leading-tight">
                {subject.name}
              </h1>
              {subject.description && (
                <p
                  onClick={() => setDescExpanded(!descExpanded)}
                  className={`mt-1 text-white/75 text-sm md:text-base max-w-lg md:max-w-xl cursor-pointer transition-all ${
                    descExpanded ? 'whitespace-normal' : 'truncate'
                  }`}
                  title={descExpanded ? undefined : subject.description}
                >
                  {subject.description}
                </p>
              )}
              {/* Level & Sub-level badges (+ v217 content term chip, always shown) */}
              {(
                <div className="mt-2 flex items-center gap-2 flex-wrap">
                  <span className="inline-flex items-center gap-1 rounded-full bg-white/20 backdrop-blur-sm border border-white/25 px-2.5 py-0.5 text-xs text-white font-medium">
                    {subject.term_label?.trim() || t('course.termFallback')}
                  </span>
                  {subject.category_id && (() => {
                    const cat = categories.find(c => c.id === subject.category_id);
                    if (!cat) return null;
                    const catColor = cat.color || '#0369A1';
                    return (
                      <span className="inline-flex items-center gap-1 rounded-full backdrop-blur-sm border border-white/25 px-2.5 py-0.5 text-xs text-white font-medium" style={{ backgroundColor: `${catColor}40` }}>
                        <Tag className="h-3 w-3" />
                        {getCategoryName(cat)}
                      </span>
                    );
                  })()}
                  {subject.level && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-white/20 backdrop-blur-sm border border-white/25 px-2.5 py-0.5 text-xs text-white font-medium">
                      <GraduationCap className="h-3 w-3" />
                      {translateLevel(subject.level)}
                    </span>
                  )}
                  {subject.sub_level && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-white/20 backdrop-blur-sm border border-white/25 px-2.5 py-0.5 text-xs text-white font-medium">
                      <Calendar className="h-3 w-3" />
                      {translateSubLevel(subject.sub_level)}
                    </span>
                  )}
                  {subject.is_paused && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/40 backdrop-blur-sm border border-amber-300/40 px-2.5 py-0.5 text-xs text-amber-100 font-semibold dark:border-border dark:bg-white/10 dark:border dark:border-border">
                      <Pause className="h-3 w-3" />
                      {t('course.paused')}
                    </span>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* ============================================ */}
      {/* STICKY PILL TAB NAVIGATION                   */}
      {/* ============================================ */}
      <div className="sticky top-0 z-10 -mt-3 bg-background/95 backdrop-blur-md border-b border-border/60 shadow-sm">
        <div className="relative flex items-center gap-1 md:gap-1.5 px-2 md:px-4 py-2 md:py-3 overflow-x-auto scrollbar-none lg:flex-wrap lg:overflow-x-visible">
          {availableTabs.map((tab) => {
            const isActive = courseTab === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => setCourseTab(tab.id)}
                title={t(tab.labelKey)}
                className={`
                  relative flex items-center justify-center gap-1.5 rounded-full py-2 text-sm font-medium whitespace-nowrap transition-all duration-200 active:scale-95
                  ${isActive ? 'px-3' : 'px-2.5 lg:px-3'}
                  ${
                    isActive
                      ? 'text-white shadow-md'
                      : 'text-muted-foreground border border-border/60 hover:text-foreground hover:border-foreground/20 hover:bg-muted/50'
                  }
                `}
                style={
                  isActive
                    ? { backgroundColor: subjectColor, boxShadow: `0 2px 8px ${subjectColor}40` }
                    : undefined
                }
              >
                <span className={isActive ? 'text-white' : ''}>{tab.icon}</span>
                {/* Show label on: active tab (all sizes), or non-active on large screens */}
                <span className={`${isActive ? 'inline' : 'hidden lg:inline'}`}>{t(tab.labelKey)}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* ============================================ */}
      {/* MOBILE ACTIVE TAB INDICATOR (small screens only) — REMOVED: tabs now show active label inline */}
      {/* ============================================ */}

      {/* ============================================ */}
      {/* TAB CONTENT (no AnimatePresence for performance) */}
      {/* ============================================ */}
      <div className="mt-4 relative">
        {/* Paused overlay for students — blocks all content access */}
        {role === 'student' && subject.is_paused && (
          <div className="absolute inset-0 z-30 flex items-center justify-center bg-background/90 backdrop-blur-md rounded-2xl">
            <div className="text-center px-6 py-8 max-w-sm">
              <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-2xl bg-amber-100 dark:bg-white/10">
                <Pause className="h-8 w-8 text-amber-600 dark:text-foreground" />
              </div>
              <h3 className="text-lg font-bold text-foreground mb-1">
                {subject.name}
              </h3>
              <p className="text-sm font-semibold text-amber-700 dark:text-foreground mb-2">
                {t('course.pausedOverlay')}
              </p>
              <p className="text-sm text-muted-foreground leading-relaxed">
                {t('course.pausedOverlayDesc')}
              </p>
            </div>
          </div>
        )}

        {/* v130: Student suspension overlay — blocks content when student
            is suspended from THIS course by teacher/agent */}
        {role === 'student' && studentSuspended && !subject.is_paused && (
          <div className="absolute inset-0 z-30 flex items-center justify-center bg-background/90 backdrop-blur-md rounded-2xl">
            <div className="text-center px-6 py-8 max-w-sm">
              <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-2xl bg-rose-100 dark:bg-rose-500/15">
                <Pause className="h-8 w-8 text-rose-600 dark:text-rose-300" />
              </div>
              <h3 className="text-lg font-bold text-foreground mb-1">
                {subject.name}
              </h3>
              <p className="text-sm font-semibold text-rose-700 dark:text-rose-300 mb-2">
                {t('coursePage.suspendedFromSubject')}
              </p>
              <p className="text-sm text-muted-foreground leading-relaxed mb-3">
                {t('coursePage.suspendedNoAccess')}
              </p>
              {suspensionReason && (
                <p className="text-xs text-muted-foreground bg-muted/50 rounded-md px-3 py-2 mb-2">
                  {t('coursePage.reasonLabel')}{suspensionReason}
                </p>
              )}
              {suspensionExpiresAt && (
                <p className="text-xs text-amber-600 dark:text-foreground">
                  {t('coursePage.suspensionExpires')}{new Date(suspensionExpiresAt).toLocaleString(locale === 'ar' ? 'ar-EG' : 'en-US', { dateStyle: 'medium', timeStyle: 'short' })}
                </p>
              )}
              {!suspensionExpiresAt && (
                <p className="text-xs text-muted-foreground">
                  {t('coursePage.indefiniteSuspension')}
                </p>
              )}
            </div>
          </div>
        )}
        {renderTabContent()}
      </div>

      {/* ============================================ */}
      {/* EDIT SUBJECT MODAL                           */}
      {/* ============================================ */}
      <AnimatePresence>
        {editModalOpen && (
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
              onClick={() => !savingSubject && setEditModalOpen(false)}
            />

            {/* Modal content */}
            <motion.div
              variants={modalContentVariants}
              initial="hidden"
              animate="visible"
              exit="exit"
              className="relative w-full max-w-md max-h-[90vh] rounded-2xl border bg-background shadow-2xl overflow-hidden flex flex-col"
              dir={direction}
            >
              {/* Modal gradient header — sticky */}
              <div
                className="shrink-0 px-6 pt-6 pb-4 border-b"
                style={{
                  background: `linear-gradient(135deg, ${hexToRgba(editColor, 0.12)} 0%, transparent 100%)`,
                }}
              >
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <div
                      className="flex h-10 w-10 items-center justify-center rounded-xl text-white font-bold shadow-sm"
                      style={{ backgroundColor: editColor }}
                    >
                      <Pencil className="h-5 w-5" />
                    </div>
                    <div>
                      <h3 className="text-lg font-bold text-foreground">{t('course.editSubject')}</h3>
                      <p className="text-xs text-muted-foreground">{t('course.editSubjectDesc')}</p>
                    </div>
                  </div>
                  <button
                    onClick={() => !savingSubject && setEditModalOpen(false)}
                    className="flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted transition-colors"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>

              {/* Scrollable body */}
              <div className="overflow-y-auto custom-scrollbar px-6 pb-6 pt-5 space-y-5">
                {/* Subject name */}
                <div className="space-y-2">
                  <label className="text-sm font-semibold text-foreground">
                    {t('course.subjectName')} <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="text"
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    placeholder={t('course.subjectNamePlaceholder')}
                    className="w-full rounded-xl border bg-background px-4 py-2.5 text-sm text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-sky-600/30 focus:border-sky-600 transition-all"
                    dir={direction}
                    disabled={savingSubject}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !savingSubject) handleSaveSubject();
                    }}
                  />
                </div>

                {/* Content term (v217) */}
                <div className="space-y-2">
                  <label className="text-sm font-semibold text-foreground">
                    {t('course.termLabel')}
                  </label>
                  <input
                    type="text"
                    value={editTerm}
                    onChange={(e) => setEditTerm(e.target.value)}
                    placeholder={t('course.termLabelPlaceholder')}
                    className="w-full rounded-xl border bg-background px-4 py-2.5 text-sm text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-sky-600/30 focus:border-sky-600 transition-all"
                    dir={direction}
                    disabled={savingSubject}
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
                  value={editDesc}
                    onChange={(e) => setEditDesc(e.target.value)}
                    placeholder={t('course.subjectDescPlaceholder')}
                    rows={3}
                    className="w-full rounded-xl border bg-background px-4 py-2.5 text-sm text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-sky-600/30 focus:border-sky-600 transition-all resize-none"
                    dir={direction}
                    disabled={savingSubject}
                  />
                </div>

                {/* الفرقة (السنة الدراسية) & المستوى الدراسي */}
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-2">
                    <label className="text-sm font-semibold text-foreground">
                      {t('course.academicYear')}
                    </label>
                    <select
                      value={editLevel}
                      onChange={(e) => setEditLevel(e.target.value)}
                      className="w-full rounded-xl border bg-background px-3 py-2.5 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-sky-600/30 focus:border-sky-600 transition-all appearance-none cursor-pointer"
                      dir={direction}
                      disabled={savingSubject}
                    >
                      <option value="">{t('course.noYear')}</option>
                      {LEVEL_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>{opt.label}</option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-2">
                    <label className="text-sm font-semibold text-foreground">
                      {t('course.studyLevel')}
                    </label>
                    <select
                      value={editSubLevel}
                      onChange={(e) => setEditSubLevel(e.target.value)}
                      className="w-full rounded-xl border bg-background px-3 py-2.5 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-sky-600/30 focus:border-sky-600 transition-all appearance-none cursor-pointer"
                      dir={direction}
                      disabled={savingSubject}
                    >
                      <option value="">{t('course.noTerm')}</option>
                      {SUB_LEVEL_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>{opt.label}</option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* v69/v70: course monthly subscription price (only teachers can edit) */}
                {role === 'teacher' && (
                  <div className="space-y-2">
                    <label className="text-sm font-semibold text-foreground">
                      {t('coursePage.monthlyFee')}
                    </label>
                    {/* While the course has plans, this number does nothing: the plans price it.
                        It is disabled and explained rather than hidden, so nobody wonders where it went. */}
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={editPrice}
                      onChange={(e) => setEditPrice(e.target.value)}
                      placeholder={t('coursePage.freePlaceholder')}
                      className="w-full rounded-xl border bg-background px-3 py-2.5 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-sky-600/30 focus:border-sky-600 transition-all disabled:cursor-not-allowed disabled:opacity-60"
                      dir="ltr"
                      disabled={savingSubject || editorPlans.length > 0}
                    />
                    <p className="text-xs text-muted-foreground">
                      {editorPlans.length > 0 ? t('coursePage.legacyPriceUnused') : t('coursePage.feeNote')}
                    </p>
                    {(() => {
                      // The truth, read-only: what a student is charged today.
                      const active = editorPlans.filter((p) => p.is_active !== false);
                      if (editorPlans.length === 0) {
                        return (
                          <p className="text-xs font-medium text-muted-foreground">
                            {t('coursePage.effectivePriceNoPlans')}
                          </p>
                        );
                      }
                      if (active.length === 0) {
                        return (
                          <p className="text-xs font-medium text-amber-700 dark:text-foreground">
                            {t('coursePage.effectivePriceNoActivePlan')}
                          </p>
                        );
                      }
                      // The plan the teacher marked, else the first active one — the same rule the
                      // card and checkout use (resolveCoursePrice).
                      const plan = active.find((p) => p.is_default === true) ?? active[0];
                      const label = plan.period_label || t('subscriptionPlans.periodCustom');
                      return (
                        <p className="text-xs font-medium text-sky-800 dark:text-foreground">
                          {t('coursePage.effectivePrice', {
                            plan: `${label} — ${plan.duration_days} ${t('coursePage.days')}`,
                            price: `${Number(plan.price).toFixed(2)} ${subject.currency ?? 'EGP'}`,
                          })}
                        </p>
                      );
                    })()}
                  </div>
                )}

                {/* v113: Subscription plans (monthly/term/yearly) */}
                {role === 'teacher' && (
                  <SubscriptionPlansSection
                    subjectId={subject.id}
                    subjectName={subject.name}
                    defaultPrice={subject.price ?? 0}
                    currency={subject.currency ?? 'EGP'}
                    onPlansChange={setEditorPlans}
                  />
                )}

                {/* Category selector */}
                {role === 'teacher' && (
                  <div className="space-y-2">
                    <label className="text-sm font-semibold text-foreground">
                      {t('subjects.category')}
                    </label>
                    <select
                      value={editCategory}
                      onChange={(e) => setEditCategory(e.target.value)}
                      className="w-full rounded-xl border bg-background px-3 py-2.5 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-sky-600/30 focus:border-sky-600 transition-all appearance-none cursor-pointer"
                      dir={direction}
                      disabled={savingSubject}
                    >
                      <option value="">{t('subjects.withoutCategory')}</option>
                      {categories.map((cat) => (
                        <option key={cat.id} value={cat.id}>{getCategoryName(cat)}</option>
                      ))}
                    </select>
                  </div>
                )}

                {/* Color picker */}
                <div className="space-y-2.5">
                  <label className="text-sm font-semibold text-foreground">
                      {t('course.subjectColor')}
                  </label>
                  <div className="flex items-center gap-2.5 flex-wrap">
                    {SUBJECT_COLORS.map((color) => (
                      <button
                        key={color}
                        type="button"
                        onClick={() => setEditColor(color)}
                        disabled={savingSubject}
                        className="relative flex h-9 w-9 items-center justify-center rounded-full transition-all duration-200 hover:scale-110 active:scale-95"
                        style={{
                          backgroundColor: color,
                          boxShadow:
                            editColor === color
                              ? `0 0 0 3px ${hexToRgba(color, 0.3)}, 0 2px 8px ${hexToRgba(color, 0.3)}`
                              : 'none',
                        }}
                      >
                        {editColor === color && (
                          <Check className="h-4 w-4 text-white" strokeWidth={3} />
                        )}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Thumbnail picker */}
                <div className="space-y-2">
                  <label className="text-sm font-semibold text-foreground">
                    {t('course.coursePage')}
                  </label>
                  <input
                    ref={editThumbRef}
                    type="file"
                    accept="image/*"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      setEditThumb(file || null);
                    }}
                    className="w-full rounded-xl border border-dashed border-muted-foreground/30 bg-muted/30 px-3 py-2.5 text-sm text-foreground file:me-3 file:rounded-lg file:border-0 file:px-3 file:py-1.5 file:text-xs file:font-medium file:cursor-pointer file:transition-colors"
                    disabled={savingSubject}
                  />
                  {/* Current or new thumbnail preview */}
                  {(editThumb || subject?.thumbnail_url) && (
                    <div className="flex items-center gap-3 rounded-xl border bg-muted/30 p-2.5">
                      <div className="h-12 w-12 shrink-0 overflow-hidden rounded-lg bg-muted">
                        <img loading="lazy" decoding="async"
                          src={editThumb ? URL.createObjectURL(editThumb) : fileServeUrl(subject!.thumbnail_url!)}
                          alt={t('course.coursePage')}
                          className="h-full w-full object-cover"
                        />
                      </div>
                      <div className="min-w-0 flex-1">
                        {editThumb ? (
                          <>
                            <p className="text-xs font-medium text-foreground truncate">{editThumb.name}</p>
                            <p className="text-[11px] text-muted-foreground">{(editThumb.size / 1024).toFixed(1)} KB</p>
                          </>
                        ) : (
                          <p className="text-xs text-muted-foreground">{t('course.currentImage')}</p>
                        )}
                      </div>
                      {editThumb && (
                        <button
                          onClick={() => { setEditThumb(null); if (editThumbRef.current) editThumbRef.current.value = ''; }}
                          className="shrink-0 rounded-md p-1 text-muted-foreground hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-900/20 transition-colors dark:hover:text-rose-300"
                          disabled={savingSubject}
                        >
                          <X className="h-4 w-4" />
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {/* Save button */}
                <button
                  onClick={handleSaveSubject}
                  disabled={savingSubject || !editName.trim()}
                  className="w-full flex items-center justify-center gap-2 rounded-xl py-2.5 text-sm font-semibold text-white transition-all duration-200 disabled:opacity-50 disabled:cursor-not-allowed hover:opacity-90 active:scale-[0.98]"
                  style={{
                    backgroundColor: editColor,
                    boxShadow: `0 2px 12px ${hexToRgba(editColor, 0.35)}`,
                  }}
                >
                  {savingSubject ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      {t('common.saving')}
                    </>
                  ) : (
                    <>
                      <Check className="h-4 w-4" />
                      {t('common.saveChanges')}
                    </>
                  )}
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ============================================ */}
      {/* DELETE CONFIRM DIALOG                        */}
      {/* ============================================ */}
      <AnimatePresence>
        {deleteConfirmOpen && (
          <motion.div
            className="fixed inset-0 z-50 flex items-center justify-center p-4"
            variants={modalOverlayVariants}
            initial="hidden"
            animate="visible"
            exit="exit"
          >
            <motion.div
              className="absolute inset-0 bg-black/40 backdrop-blur-sm"
              onClick={() => !deletingSubject && setDeleteConfirmOpen(false)}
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
                <h3 className="text-lg font-bold text-foreground mb-2">{t('course.deleteSubject')}</h3>
                <p className="text-sm text-muted-foreground mb-6">
                  {t('course.deleteSubjectConfirm', { name: subject.name })}
                </p>
                <div className="flex items-center gap-3 w-full">
                  <button
                    onClick={handleDeleteSubject}
                    disabled={deletingSubject}
                    className="flex-1 flex items-center justify-center gap-2 rounded-xl bg-rose-600 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-rose-700 disabled:opacity-60 dark:bg-rose-500/20 dark:backdrop-blur-md dark:border dark:border-rose-500/30 dark:text-rose-300"
                  >
                    {deletingSubject ? (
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
                    onClick={() => setDeleteConfirmOpen(false)}
                    disabled={deletingSubject}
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

      {/* ============================================ */}
      {/* LEAVE COURSE CONFIRM DIALOG (student only)   */}
      {/* ============================================ */}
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
              onClick={() => !leavingCourse && setLeaveConfirmOpen(false)}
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
                  <LogOut className="h-7 w-7 text-rose-600 dark:text-rose-300" />
                </div>
                <h3 className="text-lg font-bold text-foreground mb-2">{t('course.leaveSubject')}</h3>
                <p className="text-sm text-muted-foreground mb-2">
                  {t('course.leaveSubjectConfirm', { name: subject.name })}
                </p>
                <p className="text-xs text-muted-foreground/70 mb-6">
                  {t('course.leaveSubjectWarning')}
                </p>
                <div className="flex items-center gap-3 w-full">
                  <button
                    onClick={handleLeaveCourse}
                    disabled={leavingCourse}
                    className="flex-1 flex items-center justify-center gap-2 rounded-xl bg-rose-600 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-rose-700 disabled:opacity-60 dark:bg-rose-500/20 dark:backdrop-blur-md dark:border dark:border-rose-500/30 dark:text-rose-300"
                  >
                    {leavingCourse ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        {t('course.leaving')}
                      </>
                    ) : (
                      <>
                        <LogOut className="h-4 w-4" />
                        {t('course.yesLeave')}
                      </>
                    )}
                  </button>
                  <button
                    onClick={() => setLeaveConfirmOpen(false)}
                    disabled={leavingCourse}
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
    </motion.div>
  );
}

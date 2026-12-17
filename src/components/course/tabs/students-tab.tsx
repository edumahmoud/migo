'use client';

import { useState, useEffect, useCallback } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Users,
  Search,
  UserPlus,
  UserMinus,
  Loader2,
  X,
  Trash2,
  Clock,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  Check,
  UserCheck,
  UserX,
  BarChart3,
  Award,
  ClipboardList,
  Ban,
  Gift,
} from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { getCachedAuthHeaders, initAuthCacheListener } from '@/lib/client-auth';
import { escapePostgrestIlike } from '@/lib/api-security';
import { toast } from 'sonner';
import type { UserProfile, Subject } from '@/lib/types';
import { averageGradePercent, toSubmissions } from '@/lib/student-performance';
import StudentProfileModal from '@/components/course/tabs/student-profile-modal';
import StudentSuspendDialog from '@/components/course/tabs/student-suspend-dialog';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import UserAvatar from '@/components/shared/user-avatar';
import UserLink from '@/components/shared/user-link';
import { useTranslations } from '@/i18n/use-translations';
import MascotLoader from '@/components/shared/mascot-loader';

// -------------------------------------------------------
// Props
// -------------------------------------------------------
interface StudentsTabProps {
  profile: UserProfile;
  role: 'teacher' | 'student';
  subjectId: string;
  subject: Subject;
  teacherName: string;
}

// -------------------------------------------------------
// Extended type for pending requests
// -------------------------------------------------------
interface PendingStudent extends UserProfile {
  enrollment_status?: string;
  enrollment_date?: string;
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

// -------------------------------------------------------
// Confirmation Dialog Component
// -------------------------------------------------------
function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel,
  cancelLabel,
  onConfirm,
  onCancel,
  variant = 'danger',
}: {
  open: boolean;
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
  variant?: 'danger' | 'warning';
}) {
  const { t, direction } = useTranslations();
  if (!open) return null;
  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, pointerEvents: 'none' as const }}
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
        >
          <motion.div
            className="absolute inset-0 bg-black/40 backdrop-blur-sm"
            onClick={onCancel}
          />
          <motion.div
            initial={{ scale: 0.9, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            exit={{ scale: 0.9, opacity: 0, pointerEvents: 'none' as const }}
            transition={{ type: 'spring', duration: 0.4 }}
            className="relative w-full max-w-sm rounded-2xl border bg-background shadow-2xl p-6"
            dir={direction}
          >
            <div className="flex flex-col items-center text-center">
              <div className={`flex h-14 w-14 items-center justify-center rounded-full mb-4 ${
                variant === 'danger' ? 'bg-rose-100 dark:bg-rose-500/15' : 'bg-amber-100 dark:bg-white/10'
              }`}>
                {variant === 'danger' ? (
                  <Trash2 className="h-7 w-7 text-rose-600 dark:text-rose-300" />
                ) : (
                  <AlertTriangle className="h-7 w-7 text-amber-600 dark:text-foreground" />
                )}
              </div>
              <h3 className="text-lg font-bold text-foreground mb-2">{title}</h3>
              <p className="text-sm text-muted-foreground mb-6">{message}</p>
              <div className="flex items-center gap-3 w-full">
                <button
                  onClick={onConfirm}
                  className={`flex-1 rounded-xl px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition-colors ${
                    variant === 'danger'
                      ? 'bg-rose-600 hover:bg-rose-700 dark:bg-rose-500/20 dark:backdrop-blur-md dark:border dark:border-rose-500/30'
                      : 'bg-amber-600 hover:bg-amber-700 dark:bg-white/10 dark:border dark:border-border'
                  }`}
                >
                  {confirmLabel}
                </button>
                <button
                  onClick={onCancel}
                  className="flex-1 rounded-xl border px-4 py-2.5 text-sm font-semibold text-muted-foreground hover:bg-muted transition-colors"
                >
                  {cancelLabel}
                </button>
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

// -------------------------------------------------------
// Main Component
// -------------------------------------------------------
export default function StudentsTab({ profile, subjectId, subject }: StudentsTabProps) {
  const { t, direction, locale } = useTranslations();
  const role = profile.role;
  // Students state
  const [students, setStudents] = useState<UserProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [addingId, setAddingId] = useState<string | null>(null);
  const [selectedStudentId, setSelectedStudentId] = useState<string | null>(null);
  const [profileModalOpen, setProfileModalOpen] = useState(false);

  // Pending requests state
  const [pendingRequests, setPendingRequests] = useState<PendingStudent[]>([]);
  const [suspendStudentId, setSuspendStudentId] = useState<string | null>(null);
  const [suspendStudentName, setSuspendStudentName] = useState<string>('');
  const [loadingPending, setLoadingPending] = useState(false);
  const [processingId, setProcessingId] = useState<string | null>(null);
  const [bulkProcessing, setBulkProcessing] = useState(false);
  const [pendingPanelOpen, setPendingPanelOpen] = useState(false);

  // Search for adding new students
  const [addSearchQuery, setAddSearchQuery] = useState('');
  const [addSearchResults, setAddSearchResults] = useState<UserProfile[]>([]);
  // The teacher chooses how long the seat lasts, exactly like an admin grant.
  const [addDurationUnit, setAddDurationUnit] = useState<'month' | 'year' | 'days'>('month');
  const [addDurationDays, setAddDurationDays] = useState('30');
  const [addSearching, setAddSearching] = useState(false);
  const [addModalOpen, setAddModalOpen] = useState(false);
  // The student picked in the dialog; the confirm button stays disabled until one is chosen.
  const [addSelectedId, setAddSelectedId] = useState<string | null>(null);

  // Search within enrolled students
  const [enrolledSearchQuery, setEnrolledSearchQuery] = useState('');

  // Bulk selection state
  const [selectedStudentIds, setSelectedStudentIds] = useState<Set<string>>(new Set());

  // Confirmation dialogs state
  const [removeConfirmId, setRemoveConfirmId] = useState<string | null>(null);
  const [bulkDeleteConfirmOpen, setBulkDeleteConfirmOpen] = useState(false);
  const [acceptAllConfirmOpen, setAcceptAllConfirmOpen] = useState(false);
  const [rejectAllConfirmOpen, setRejectAllConfirmOpen] = useState(false);

  // Status column detection
  const [statusColumnExists, setStatusColumnExists] = useState(true);

  // Admin grants on this course: the seat is unpaid and it ends on a date.
  const [grants, setGrants] = useState<Record<string, { expires: string | null }>>({});

  // Performance modal state
  const [performanceStudentId, setPerformanceStudentId] = useState<string | null>(null);
  const [performanceData, setPerformanceData] = useState<{
    avgGrade: number | null;
    submissions: { assignmentName: string; grade: number; total: number; submittedAt: string }[];
    attendance: { present: number; total: number; percentage: number };
  } | null>(null);
  const [loadingPerformance, setLoadingPerformance] = useState(false);

  // -------------------------------------------------------
  // Fetch pending enrollment requests
  // -------------------------------------------------------
  const fetchPendingRequests = useCallback(async (showLoading = true) => {
    if (showLoading) setLoadingPending(true);
    try {
      const { data, error } = await supabase
        .from('subject_students')
        .select('student_id, status, created_at')
        .eq('subject_id', subjectId)
        .eq('status', 'pending');

      if (error) {
        setStatusColumnExists(false);
        setPendingRequests([]);
        return;
      }

      if (data && data.length > 0) {
        const rows = data as Array<Record<string, unknown>>;
        const ids = Array.from(new Set(rows.map((d) => d.student_id as string).filter(Boolean)));
        const { data: profiles } = ids.length
          ? await supabase.from('users_safe').select('*').in('id', ids)
          : { data: [] as UserProfile[] };
        const byId = new Map<string, UserProfile>();
        for (const p of (profiles ?? []) as UserProfile[]) {
          if (p?.id) byId.set(p.id, p);
        }
        const pendingStudents: PendingStudent[] = rows
          .map((d) => {
            const profile = byId.get(d.student_id as string);
            if (!profile) return null;
            return {
              ...profile,
              enrollment_status: d.status as string,
              enrollment_date: d.created_at as string,
            } as PendingStudent;
          })
          .filter((p): p is PendingStudent => Boolean(p));
        setPendingRequests(pendingStudents);
      } else {
        setPendingRequests([]);
      }
    } catch {
      setStatusColumnExists(false);
      setPendingRequests([]);
    } finally {
      setLoadingPending(false);
    }
  }, [subjectId]);

  // -------------------------------------------------------
  // Fetch enrolled (approved) students
  // v116: fetch ALL students — approved + pending enrollments + pending orders.
  // Before this fix: only status='approved' showed → students who just
  // subscribed (pending order, not yet activated) were invisible →
  // "لا يوجد طلاب مسجلون" even though the student HAD subscribed.
  const fetchStudents = useCallback(async (showLoading = true) => {
    if (showLoading) setLoading(true);
    try {
      // 1. Fetch ALL subject_students rows (any status).
      const { data: enrollments, error: enrollErr } = await supabase
        .from('subject_students')
        .select('student_id, status, enrollment_method, grant_expires_at')
        .eq('subject_id', subjectId);

      if (enrollErr) {
        console.error('Error fetching enrollments:', enrollErr);
      }

      // Profiles come from users_safe, never from an embedded users!student_id
      // join: public.users.email/phone are not granted to `authenticated`, so
      // the embedded select fails with 403 (42501) and the whole roster renders
      // empty even though the subject_students row exists.
      const enrolledIds = Array.from(
        new Set(
          ((enrollments ?? []) as Array<Record<string, unknown>>)
            .map((e) => e.student_id as string)
            .filter(Boolean)
        )
      );
      const { data: enrolledProfiles, error: profilesErr } = enrolledIds.length
        ? await supabase.from('users_safe').select('*').in('id', enrolledIds)
        : { data: [] as UserProfile[], error: null };
      if (profilesErr) {
        console.error('Error fetching student profiles:', profilesErr);
      }
      const profileById = new Map<string, UserProfile>();
      for (const p of (enrolledProfiles ?? []) as UserProfile[]) {
        if (p?.id) profileById.set(p.id, p);
      }

      const seenStudentIds = new Set<string>();
      const studentsData: UserProfile[] = [];
      const grantMap: Record<string, { expires: string | null }> = {};
      for (const e of (enrollments ?? []) as Array<Record<string, unknown>>) {
        const student = profileById.get(e.student_id as string) ?? null;
        if (student && student.id && !seenStudentIds.has(student.id)) {
          seenStudentIds.add(student.id);
          studentsData.push(student);
        }
        if (student?.id && e.grant_expires_at) {
          grantMap[student.id] = { expires: (e.grant_expires_at as string | null) ?? null };
        }
      }
      setGrants(grantMap);

      // 2. ALSO fetch pending orders — students who subscribed via the
      //    payment flow but don't have a subject_students row yet.
      const { data: pendingOrders, error: ordersErr } = await supabase
        .from('orders')
        .select('student_id')
        .eq('subject_id', subjectId)
        .eq('status', 'pending');

      if (ordersErr) {
        console.error('Error fetching pending orders:', ordersErr);
      }

      const orderStudentIds = Array.from(
        new Set(
          ((pendingOrders ?? []) as Array<Record<string, unknown>>)
            .map((o) => o.student_id as string)
            .filter((id) => Boolean(id) && !seenStudentIds.has(id))
        )
      );
      const { data: orderProfiles, error: orderProfilesErr } = orderStudentIds.length
        ? await supabase.from('users_safe').select('*').in('id', orderStudentIds)
        : { data: [] as UserProfile[], error: null };
      if (orderProfilesErr) {
        console.error('Error fetching pending student profiles:', orderProfilesErr);
      }

      for (const student of (orderProfiles ?? []) as UserProfile[]) {
        if (student && student.id && !seenStudentIds.has(student.id)) {
          seenStudentIds.add(student.id);
          studentsData.push(student);
        }
      }

      setStudents(studentsData);
    } catch (err) {
      console.error('Fetch students error:', err);
      setStudents([]);
    } finally {
      setLoading(false);
    }
  }, [subjectId]);

  // Initial fetch
  useEffect(() => {
    fetchPendingRequests();
    fetchStudents();
  }, [fetchPendingRequests, fetchStudents]);

  // -------------------------------------------------------
  // Realtime subscriptions for enrollment and score changes
  // -------------------------------------------------------
  useEffect(() => {
    const channel = supabase
      .channel(`students-tab-${subjectId}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'subject_students', filter: `subject_id=eq.${subjectId}` }, () => {
        fetchStudents(false);
        fetchPendingRequests(false);
      })
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'subject_students', filter: `subject_id=eq.${subjectId}` }, () => {
        fetchStudents(false);
        fetchPendingRequests(false);
      })
      .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'subject_students', filter: `subject_id=eq.${subjectId}` }, () => {
        fetchStudents(false);
        fetchPendingRequests(false);
      })
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'scores', filter: `subject_id=eq.${subjectId}` }, () => {
        fetchStudents(false);
      })
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'scores', filter: `subject_id=eq.${subjectId}` }, () => {
        fetchStudents(false);
      })
      .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'scores', filter: `subject_id=eq.${subjectId}` }, () => {
        fetchStudents(false);
      })
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [subjectId, fetchStudents, fetchPendingRequests]);

  // -------------------------------------------------------
  // Search for students to add
  // -------------------------------------------------------
  const handleAddSearch = useCallback(async (query: string) => {
    setAddSearchQuery(query);
    if (!query.trim()) {
      setAddSearchResults([]);
      return;
    }
    setAddSearching(true);
    try {
      const safeQuery = escapePostgrestIlike(query.trim());
      const { data, error } = await supabase
        .from('users_safe')
        .select('*')
        .eq('role', 'student')
        .or(`name.ilike.%${safeQuery}%,student_code.ilike.%${safeQuery}%,email.ilike.%${safeQuery}%`)
        .limit(10);
      if (error) {
        console.error('Error searching:', error);
        setAddSearchResults([]);
      } else {
        const enrolledIds = new Set(students.map((s) => s.id));
        const pendingIds = new Set(pendingRequests.map((s) => s.id));
        setAddSearchResults(((data as UserProfile[]) || []).filter((s) => !enrolledIds.has(s.id) && !pendingIds.has(s.id)));
      }
    } catch (err) {
      console.error('Search error:', err);
      setAddSearchResults([]);
    } finally {
      setAddSearching(false);
    }
  }, [students, pendingRequests]);

  // ─── Keep auth cache fresh ───
  useEffect(() => {
    initAuthCacheListener();
  }, []);

  // -------------------------------------------------------
  // Add student (via API)
  // -------------------------------------------------------
  const handleAdd = async (studentId: string) => {
    setAddingId(studentId);
    try {
      const res = await fetch('/api/enrollment', {
        method: 'POST',
        headers: await getCachedAuthHeaders(),
        body: JSON.stringify({
          action: 'add',
          subjectId,
          studentId,
          duration: addDurationUnit === 'days'
            ? { unit: 'days', days: Number(addDurationDays) || 30 }
            : { unit: addDurationUnit },
        }),
      });
      const data = await res.json();
      if (!res.ok || data.error) {
        toast.error(data.error || t('studentsTab.toastAddFailed'));
      } else {
        toast.success(t('studentsTab.toastStudentAdded'));
        setAddSearchResults((prev) => prev.filter((s) => s.id !== studentId));
        setAddSelectedId(null);
        setAddSearchQuery('');
        setAddModalOpen(false);
        fetchStudents();
      }
    } catch {
      toast.error(t('common.errorUnexpected'));
    } finally {
      setAddingId(null);
    }
  };

  // -------------------------------------------------------
  // Remove student (via API, after confirmation)
  // -------------------------------------------------------
  const handleRemove = async (studentId: string) => {
    setRemovingId(studentId);
    try {
      const res = await fetch('/api/enrollment', {
        method: 'POST',
        headers: await getCachedAuthHeaders(),
        body: JSON.stringify({ action: 'remove', subjectId, studentId }),
      });
      const data = await res.json();
      if (!res.ok || data.error) {
        toast.error(data.error || t('studentsTab.toastRemoveFailed'));
      } else {
        toast.success(t('studentsTab.toastStudentRemoved'));
        fetchStudents();
        setSelectedStudentIds((prev) => {
          const next = new Set(prev);
          next.delete(studentId);
          return next;
        });
      }
    } catch {
      toast.error(t('common.errorUnexpected'));
    } finally {
      setRemovingId(null);
      setRemoveConfirmId(null);
    }
  };

  // -------------------------------------------------------
  // Approve individual pending request (via API)
  // -------------------------------------------------------
  const handleApproveRequest = async (studentId: string) => {
    setProcessingId(studentId);
    try {
      const res = await fetch('/api/enrollment', {
        method: 'POST',
        headers: await getCachedAuthHeaders(),
        body: JSON.stringify({ action: 'approve', subjectId, studentId }),
      });
      const data = await res.json();
      if (!res.ok || data.error) {
        toast.error(data.error || t('studentsTab.toastApproveFailed'));
      } else {
        toast.success(t('studentsTab.toastStudentAccepted'));
        setPendingRequests((prev) => prev.filter((s) => s.id !== studentId));
        fetchStudents();
      }
    } catch {
      toast.error(t('common.errorUnexpected'));
    } finally {
      setProcessingId(null);
    }
  };

  // -------------------------------------------------------
  // Reject individual pending request (via API)
  // -------------------------------------------------------
  const handleRejectRequest = async (studentId: string) => {
    setProcessingId(studentId);
    try {
      const res = await fetch('/api/enrollment', {
        method: 'POST',
        headers: await getCachedAuthHeaders(),
        body: JSON.stringify({ action: 'reject', subjectId, studentId }),
      });
      const data = await res.json();
      if (!res.ok || data.error) {
        toast.error(data.error || t('studentsTab.toastRejectFailed'));
      } else {
        toast.success(t('studentsTab.toastRequestRejected'));
        setPendingRequests((prev) => prev.filter((s) => s.id !== studentId));
      }
    } catch {
      toast.error(t('common.errorUnexpected'));
    } finally {
      setProcessingId(null);
    }
  };

  // -------------------------------------------------------
  // Accept all pending requests (via API)
  // -------------------------------------------------------
  const handleAcceptAll = async () => {
    setBulkProcessing(true);
    try {
      const res = await fetch('/api/enrollment', {
        method: 'POST',
        headers: await getCachedAuthHeaders(),
        body: JSON.stringify({ action: 'approveAll', subjectId }),
      });
      const data = await res.json();
      if (!res.ok || data.error) {
        toast.error(data.error || t('studentsTab.toastAcceptAllFailed'));
      } else {
        toast.success(data.message || t('studentsTab.toastAcceptAllSuccess', { count: pendingRequests.length }));
        setPendingRequests([]);
        fetchStudents();
      }
    } catch {
      toast.error(t('common.errorUnexpected'));
    } finally {
      setBulkProcessing(false);
      setAcceptAllConfirmOpen(false);
    }
  };

  // -------------------------------------------------------
  // Reject all pending requests (via API)
  // -------------------------------------------------------
  const handleRejectAll = async () => {
    setBulkProcessing(true);
    try {
      const res = await fetch('/api/enrollment', {
        method: 'POST',
        headers: await getCachedAuthHeaders(),
        body: JSON.stringify({ action: 'rejectAll', subjectId }),
      });
      const data = await res.json();
      if (!res.ok || data.error) {
        toast.error(data.error || t('studentsTab.toastRejectAllFailed'));
      } else {
        toast.success(data.message || t('studentsTab.toastRejectAllSuccess', { count: pendingRequests.length }));
        setPendingRequests([]);
      }
    } catch {
      toast.error(t('common.errorUnexpected'));
    } finally {
      setBulkProcessing(false);
      setRejectAllConfirmOpen(false);
    }
  };

  // -------------------------------------------------------
  // Bulk delete selected students (via API)
  // -------------------------------------------------------
  const handleBulkDelete = async () => {
    setBulkProcessing(true);
    try {
      let successCount = 0;
      let errorCount = 0;
      for (const studentId of selectedStudentIds) {
        const res = await fetch('/api/enrollment', {
          method: 'POST',
          headers: await getCachedAuthHeaders(),
          body: JSON.stringify({ action: 'remove', subjectId, studentId }),
        });
        const data = await res.json();
        if (!res.ok || data.error) errorCount++;
        else successCount++;
      }
      if (errorCount === 0) {
        toast.success(t('studentsTab.toastBulkDeleteSuccess', { count: successCount }));
      } else {
        toast.error(t('studentsTab.toastBulkDeletePartial', { success: successCount, failed: errorCount }));
      }
      setSelectedStudentIds(new Set());
      fetchStudents();
    } catch {
      toast.error(t('common.errorUnexpected'));
    } finally {
      setBulkProcessing(false);
      setBulkDeleteConfirmOpen(false);
    }
  };

  // -------------------------------------------------------
  // Toggle student selection
  // -------------------------------------------------------
  const toggleStudentSelection = (studentId: string) => {
    setSelectedStudentIds((prev) => {
      const next = new Set(prev);
      if (next.has(studentId)) next.delete(studentId);
      else next.add(studentId);
      return next;
    });
  };

  const toggleSelectAll = () => {
    const filtered = filteredStudents;
    if (selectedStudentIds.size === filtered.length && filtered.length > 0) {
      setSelectedStudentIds(new Set());
    } else {
      setSelectedStudentIds(new Set(filtered.map((s) => s.id)));
    }
  };

  // -------------------------------------------------------
  // Open student profile
  // -------------------------------------------------------
  const handleOpenProfile = (studentId: string) => {
    setSelectedStudentId(studentId);
    setProfileModalOpen(true);
  };

  // -------------------------------------------------------
  // Format date helper
  // -------------------------------------------------------
  const formatDate = (dateStr?: string) => {
    if (!dateStr) return '';
    try {
      return new Date(dateStr).toLocaleDateString(locale, {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
      });
    } catch {
      return dateStr;
    }
  };

  // -------------------------------------------------------
  // Fetch student performance
  // -------------------------------------------------------
  const fetchStudentPerformance = async (studentId: string) => {
    setLoadingPerformance(true);
    try {
      // Fetch this student's scores for this subject's quizzes.
      // `scores` is the table the platform grades into; it has no subject_id, so
      // the subject's quizzes are the link. (This used to query `quiz_scores`,
      // a table that does not exist, which is why the average was always "—".)
      const { data: subjectQuizzes, error: quizzesError } = await supabase
        .from('quizzes')
        .select('id')
        .eq('subject_id', subjectId);
      if (quizzesError) {
        console.error('[students-tab] subject quizzes lookup failed:', quizzesError.message);
      }
      const quizIds = (subjectQuizzes ?? []).map((q: { id: string }) => q.id);
      const { data: scores, error: scoresError } = quizIds.length > 0
        ? await supabase
            .from('scores')
            .select('score, total, quiz_title, completed_at')
            .eq('student_id', studentId)
            .in('quiz_id', quizIds)
            .order('completed_at', { ascending: false })
        : { data: [] as Array<{ score: number; total: number; quiz_title: string | null; completed_at: string | null }>, error: null };
      if (scoresError) {
        console.error('[students-tab] scores lookup failed:', scoresError.message);
      }

      // Fetch attendance for this student in this subject
      const { data: attendance } = await supabase
        .from('attendance_records')
        .select('id')
        .eq('student_id', studentId);

      // Get total sessions for this subject
      const { data: sessions } = await supabase
        .from('attendance_sessions')
        .select('id')
        .eq('subject_id', subjectId);

      const totalSessions = sessions?.length || 0;
      const presentCount = attendance?.length || 0;
      const attendancePercentage = totalSessions > 0 ? Math.round((presentCount / totalSessions) * 100) : 0;

      setPerformanceData({
        avgGrade: averageGradePercent(scores),
        submissions: toSubmissions(scores, t('studentsTab.quiz')),
        attendance: {
          present: presentCount,
          total: totalSessions,
          percentage: attendancePercentage,
        },
      });
    } catch (err) {
      console.error('Error fetching performance:', err);
    } finally {
      setLoadingPerformance(false);
    }
  };

  // -------------------------------------------------------
  // Refetch when the page comes back into view.
  // A tab left open in the background can miss realtime events (the socket
  // sleeps or drops), so a new enrollment stayed invisible until the teacher
  // refreshed the page by hand and the list read "لا يوجد طلاب مسجلون".
  // -------------------------------------------------------
  useEffect(() => {
    const refetchIfVisible = () => {
      if (document.visibilityState === 'visible') {
        fetchStudents(false);
        fetchPendingRequests(false);
      }
    };
    document.addEventListener('visibilitychange', refetchIfVisible);
    window.addEventListener('focus', refetchIfVisible);
    return () => {
      document.removeEventListener('visibilitychange', refetchIfVisible);
      window.removeEventListener('focus', refetchIfVisible);
    };
  }, [fetchStudents, fetchPendingRequests]);

  // -------------------------------------------------------
  // Filter enrolled students by search
  // -------------------------------------------------------
  const filteredStudents = enrolledSearchQuery.trim()
    ? students.filter((s) =>
        s.name.toLowerCase().includes(enrolledSearchQuery.trim().toLowerCase()) ||
        (s.student_code || '').toLowerCase().includes(enrolledSearchQuery.trim().toLowerCase()) ||
        (s.username || '').toLowerCase().includes(enrolledSearchQuery.trim().toLowerCase())
      )
    : students;

  // -------------------------------------------------------
  // Render
  // -------------------------------------------------------
  return (
    <motion.div variants={containerVariants} initial="hidden" animate="visible" className="space-y-4">
      {/* Header */}
      <motion.div variants={itemVariants} className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h3 className="text-xl font-bold text-foreground">{t('course.students')}</h3>
          <p className="text-muted-foreground text-sm mt-1">{t('studentsTab.enrolledCount', { count: students.length })}</p>
        </div>
        <div className="flex items-center gap-2">
          {/* Pending Requests Side Button - always visible */}
          {statusColumnExists && (
            <button
              onClick={() => setPendingPanelOpen(true)}
              className="relative flex items-center gap-2 rounded-xl border border-amber-200/70 bg-gradient-to-b from-amber-50 to-orange-50/50 px-3.5 py-2 text-sm font-medium text-amber-700 dark:text-foreground hover:from-amber-100 hover:to-orange-100/60 shadow-sm shadow-amber-100/30 hover:shadow-md hover:shadow-amber-100/40 transition-all duration-200 active:scale-[0.97] dark:shadow-md dark:shadow-black/20 dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border"
            >
              <UserPlus className="h-4 w-4" />
              <span>{t('studentsTab.joinRequests')}</span>
              {pendingRequests.length > 0 ? (
                <span className="flex h-5 min-w-[20px] items-center justify-center rounded-full bg-amber-500 px-1.5 text-[10px] font-bold text-white shadow-sm shadow-amber-300/50 dark:shadow-md dark:shadow-black/20 dark:bg-white/15 dark:border dark:border-border dark:border dark:border-border dark:text-foreground">
                  {pendingRequests.length}
                </span>
              ) : (
                <span className="flex h-5 min-w-[20px] items-center justify-center rounded-full bg-amber-200/80 px-1.5 text-[10px] font-bold text-amber-600 dark:text-foreground dark:bg-white/15 dark:border dark:border-border dark:bg-white/15 dark:border dark:border-border dark:border dark:border-border">
                  0
                </span>
              )}
            </button>
          )}
          {/* Add student button */}
          <button
            onClick={() => {
              setAddSelectedId(null);
              setAddSearchQuery('');
              setAddSearchResults([]);
              setAddModalOpen(true);
            }}
            className="flex items-center gap-2 rounded-xl border border-sky-200 dark:border-border bg-sky-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm px-3 py-2 text-sm font-medium text-sky-800 dark:text-foreground hover:bg-sky-100 transition-colors"
          >
            <UserPlus className="h-4 w-4" />
            {t('studentsTab.addStudent')}
          </button>
        </div>
      </motion.div>

      {/* Add student dialog */}
      <Dialog
        open={addModalOpen}
        onOpenChange={(open) => {
          setAddModalOpen(open);
          if (!open) {
            setAddSelectedId(null);
            setAddSearchQuery('');
            setAddSearchResults([]);
          }
        }}
      >
        <DialogContent className="sm:max-w-lg" dir={direction}>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <UserPlus className="h-4 w-4 text-sky-700 dark:text-foreground" />
              {t('studentsTab.addNewStudent')}
            </DialogTitle>
            <DialogDescription>{t('studentsTab.addNewStudentDesc')}</DialogDescription>
          </DialogHeader>

          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <label className="text-xs font-medium text-muted-foreground" htmlFor="add-duration-unit">
                {t('pendingEnrollments.grant.durationLabel')}
              </label>
              <select
                id="add-duration-unit"
                value={addDurationUnit}
                onChange={(e) => setAddDurationUnit(e.target.value as 'month' | 'year' | 'days')}
                className="rounded-lg border bg-background px-2.5 py-1.5 text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-sky-600/30 focus:border-sky-600"
              >
                <option value="month">{t('pendingEnrollments.grant.durationMonth')}</option>
                <option value="year">{t('pendingEnrollments.grant.durationYear')}</option>
                <option value="days">{t('pendingEnrollments.grant.durationCustom')}</option>
              </select>
              {addDurationUnit === 'days' && (
                <input
                  type="number"
                  min={1}
                  max={3650}
                  value={addDurationDays}
                  onChange={(e) => setAddDurationDays(e.target.value)}
                  aria-label={t('pendingEnrollments.grant.durationDaysLabel')}
                  className="w-20 rounded-lg border bg-background px-2 py-1.5 text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-sky-600/30 focus:border-sky-600"
                />
              )}
            </div>
            <div className="relative">
              <Search className="absolute end-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <input
                type="text"
                value={addSearchQuery}
                onChange={(e) => handleAddSearch(e.target.value)}
                placeholder={t('studentsTab.searchStudent')}
                className="w-full rounded-lg border bg-background pe-9 ps-3 py-2.5 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-sky-600/30 focus:border-sky-600 transition-colors"
                dir={direction}
                autoFocus
              />
            </div>
            {addSearchQuery.trim() ? (
              <div className="rounded-lg border bg-background overflow-hidden max-h-60 overflow-y-auto">
                {addSearching ? (
                  <div className="flex items-center justify-center py-6">
                    <Loader2 className="h-5 w-5 animate-spin text-sky-700 dark:text-foreground" />
                  </div>
                ) : addSearchResults.length === 0 ? (
                  <div className="p-4 text-center text-muted-foreground text-sm">{t('studentsTab.noResults')}</div>
                ) : (
                  <div className="divide-y">
                    {addSearchResults.map((student) => {
                      const selected = addSelectedId === student.id;
                      return (
                        <button
                          key={student.id}
                          type="button"
                          onClick={() => setAddSelectedId(student.id)}
                          aria-pressed={selected}
                          className={`flex w-full items-center justify-between gap-2 p-3 text-start transition-colors ${
                            selected ? 'bg-sky-50 dark:bg-white/10' : 'hover:bg-muted/50'
                          }`}
                        >
                          <UserLink
                            userId={student.id}
                            name={student.name}
                            avatarUrl={student.avatar_url}
                            role="student"
                            gender={student.gender}
                            size="sm"
                            showAvatar={true}
                            showUsername={false}
                          />
                          {selected && <Check className="h-4 w-4 text-sky-700 dark:text-foreground" />}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">{t('studentsTab.addSelectHint')}</p>
            )}
          </div>

          <DialogFooter className="gap-2 sm:justify-start">
            <button
              type="button"
              onClick={() => {
                setAddModalOpen(false);
                setAddSelectedId(null);
                setAddSearchQuery('');
                setAddSearchResults([]);
              }}
              className="rounded-lg border bg-background px-4 py-2 text-sm font-medium text-foreground hover:bg-muted transition-colors"
            >
              {t('common.cancel')}
            </button>
            <button
              type="button"
              onClick={() => { if (addSelectedId) handleAdd(addSelectedId); }}
              disabled={!addSelectedId || !!addingId}
              className="flex items-center gap-1.5 rounded-lg bg-sky-700 px-4 py-2 text-sm font-medium text-white shadow-sm hover:bg-sky-800 disabled:opacity-60 transition-colors dark:bg-sky-700 dark:text-white"
            >
              {addingId ? <Loader2 className="h-4 w-4 animate-spin" /> : <UserPlus className="h-4 w-4" />}
              {t('studentsTab.addConfirm')}
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Enrolled students search */}
      {students.length > 0 && (
        <motion.div variants={itemVariants} className="relative">
          <Search className="absolute end-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <input
            type="text"
            value={enrolledSearchQuery}
            onChange={(e) => setEnrolledSearchQuery(e.target.value)}
            placeholder={t('studentsTab.searchEnrolled')}
            className="w-full rounded-lg border bg-background pe-9 ps-3 py-2.5 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-sky-600/30 focus:border-sky-600 transition-colors"
            dir={direction}
          />
        </motion.div>
      )}

      {/* Students list */}
      {loading ? (
        <div className="flex items-center justify-center py-16">
          <MascotLoader kind="book" size={96} />
        </div>
      ) : students.length === 0 ? (
        <motion.div
          variants={itemVariants}
          className="flex flex-col items-center justify-center rounded-xl border border-dashed border-sky-300 dark:border-border bg-sky-50/30 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm py-16"
        >
          <div className="flex h-16 w-16 items-center justify-center rounded-full bg-sky-100 dark:bg-white/15 dark:border dark:border-border mb-4">
            <Users className="h-8 w-8 text-sky-700 dark:text-foreground" />
          </div>
          <p className="text-lg font-semibold text-foreground mb-1">{t('studentsTab.noStudentsEnrolled')}</p>
          <p className="text-sm text-muted-foreground">{t('studentsTab.searchToAdd')}</p>
        </motion.div>
      ) : filteredStudents.length === 0 ? (
        <motion.div
          variants={itemVariants}
          className="flex flex-col items-center justify-center rounded-xl border border-dashed border-sky-300 dark:border-border bg-sky-50/30 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm py-12"
        >
          <Search className="h-8 w-8 text-muted-foreground mb-3" />
          <p className="text-sm text-muted-foreground">{t('studentsTab.noMatchingResults')}</p>
        </motion.div>
      ) : (
        <motion.div variants={containerVariants} className="rounded-xl border bg-card shadow-sm overflow-hidden">
          {/* Table header */}
          <div className="hidden md:grid grid-cols-12 gap-2 px-4 py-3 bg-muted/50 text-xs font-semibold text-muted-foreground items-center">
            <div className="col-span-1 flex items-center justify-center">
              <button
                onClick={toggleSelectAll}
                className={`flex h-5 w-5 items-center justify-center rounded-md border transition-colors ${
                  selectedStudentIds.size === filteredStudents.length && filteredStudents.length > 0
                    ? 'bg-sky-700 border-sky-700 text-white dark:bg-sky-700 dark:text-white'
                    : 'border-muted-foreground/30 hover:border-sky-600'
                }`}
              >
                {selectedStudentIds.size === filteredStudents.length && filteredStudents.length > 0 && <Check className="h-3 w-3" />}
              </button>
            </div>
            <div className="col-span-5">{t('studentsTab.student')}</div>
            <div className="col-span-4">{t('studentsTab.studentCode')}</div>
            <div className="col-span-2">{t('studentsTab.actions')}</div>
          </div>
          <div className="divide-y max-h-[500px] overflow-y-auto">
            {filteredStudents.map((student, index) => (
              <motion.div
                key={student.id}
                variants={itemVariants}
                className={`px-4 py-3 md:grid md:grid-cols-12 md:gap-2 md:items-center space-y-2 md:space-y-0 transition-colors ${
                  selectedStudentIds.has(student.id) ? 'bg-sky-50/30 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm' : 'hover:bg-muted/30'
                }`}
              >
                <div className="col-span-1 flex items-center justify-center">
                  <button
                    onClick={() => toggleStudentSelection(student.id)}
                    className={`flex h-5 w-5 items-center justify-center rounded-md border transition-colors ${
                      selectedStudentIds.has(student.id)
                        ? 'bg-sky-700 border-sky-700 text-white dark:bg-sky-700 dark:text-white'
                        : 'border-muted-foreground/30 hover:border-sky-600'
                    }`}
                  >
                    {selectedStudentIds.has(student.id) && <Check className="h-3 w-3" />}
                  </button>
                </div>
                <div className="col-span-5">
                  <UserLink
                    userId={student.id}
                    name={student.name}
                    avatarUrl={student.avatar_url}
                    role="student"
                    gender={student.gender}
                    size="sm"
                    showAvatar={true}
                    showUsername={false}
                  />
                  {grants[student.id] && (
                    <span className="mt-1 inline-flex items-center gap-1 rounded-full border border-sky-200 bg-sky-50 px-2 py-0.5 text-[11px] font-medium text-sky-700 dark:border-border dark:bg-white/10 dark:text-foreground">
                      <Gift className="h-3 w-3 shrink-0" />
                      {t('studentsTab.grantBadge')}
                      {grants[student.id].expires
                        ? ` · ${t('subjectsSection.grantUntil', { date: new Date(grants[student.id].expires as string).toLocaleDateString('ar-EG') })}`
                        : ''}
                    </span>
                  )}
                </div>
                <div className="col-span-4 text-sm text-muted-foreground truncate flex items-center gap-1">
                  <ClipboardList className="h-3 w-3 shrink-0" />
                  <span className="truncate">{student.student_code || student.username || '—'}</span>
                </div>
                <div className="col-span-2 flex items-center gap-1">
                  <button
                    onClick={() => {
                      setPerformanceStudentId(student.id);
                      fetchStudentPerformance(student.id);
                    }}
                    className="touch-target flex items-center justify-center rounded-md text-muted-foreground hover:bg-sky-50 hover:text-sky-700 transition-colors dark:hover:bg-sky-500/15 dark:hover:text-foreground dark:bg-white/10 dark:border dark:border-border"
                    title={t('studentsTab.performance')}
                  >
                    <BarChart3 className="h-3.5 w-3.5" />
                  </button>
                  <button
                    onClick={() => handleOpenProfile(student.id)}
                    className="touch-target flex items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
                    title={t('studentsTab.profile')}
                  >
                    <Users className="h-3.5 w-3.5" />
                  </button>
                  {role === 'teacher' && (
                    <button
                      onClick={() => {
                        setSuspendStudentId(student.id);
                        setSuspendStudentName(student.name ?? student.student_code ?? '—');
                      }}
                      className="touch-target flex items-center justify-center rounded-md text-muted-foreground hover:bg-amber-50 hover:text-amber-600 transition-colors dark:hover:bg-amber-500/15 dark:hover:text-foreground dark:bg-white/10 dark:border dark:border-border"
                      title={t('suspendDialog.title')}
                    >
                      <Ban className="h-3.5 w-3.5" />
                    </button>
                  )}
                  <button
                    onClick={() => setRemoveConfirmId(student.id)}
                    disabled={removingId === student.id}
                    className="touch-target flex items-center justify-center rounded-md text-muted-foreground hover:bg-rose-50 hover:text-rose-600 transition-colors dark:hover:bg-rose-500/15 dark:hover:text-rose-300"
                    title={t('studentsTab.remove')}
                  >
                    {removingId === student.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <UserMinus className="h-3.5 w-3.5" />}
                  </button>
                </div>
              </motion.div>
            ))}
          </div>
          {/* Footer with count */}
          {enrolledSearchQuery.trim() && filteredStudents.length !== students.length && (
            <div className="px-4 py-2 border-t bg-muted/30 text-xs text-muted-foreground text-center">
              {t('studentsTab.showingOf', { shown: filteredStudents.length, total: students.length })}
            </div>
          )}
        </motion.div>
      )}

      {/* ============================================================ */}
      {/* Floating Action Bar for Bulk Selection                        */}
      {/* ============================================================ */}
      <AnimatePresence>
        {selectedStudentIds.size > 0 && (
          <motion.div
            initial={{ y: 80, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: 80, opacity: 0, pointerEvents: 'none' as const }}
            transition={{ type: 'spring', stiffness: 300, damping: 25 }}
            className="fixed bottom-20 left-3 right-3 sm:left-auto sm:right-auto sm:bottom-6 sm:start-1/2 sm:-translate-x-1/2 sm:w-auto z-40 flex items-center gap-3 rounded-2xl border bg-background/95 backdrop-blur-md shadow-2xl px-4 py-2.5 sm:px-5 sm:py-3 overflow-x-auto"
            dir={direction}
          >
            <div className="flex items-center gap-2">
              <div className="flex h-8 w-8 items-center justify-center rounded-full bg-sky-100 dark:bg-white/15 dark:border dark:border-border text-sky-800 dark:text-foreground">
                <span className="text-xs font-bold">{selectedStudentIds.size}</span>
              </div>
              <span className="text-sm font-semibold text-foreground">{t('studentsTab.selectedStudents')}</span>
            </div>
            <div className="h-6 w-px bg-border" />
            <button
              onClick={toggleSelectAll}
              className="flex items-center gap-1 rounded-lg border px-3 py-1.5 text-xs font-medium text-muted-foreground hover:bg-muted transition-colors"
            >
              {selectedStudentIds.size === students.length ? t('studentsTab.deselectAll') : t('studentsTab.selectAll')}
            </button>
            <button
              onClick={() => setBulkDeleteConfirmOpen(true)}
              disabled={bulkProcessing}
              className="flex items-center gap-1.5 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white shadow-sm hover:bg-rose-700 disabled:opacity-60 transition-colors dark:bg-rose-500/20 dark:backdrop-blur-md dark:border dark:border-rose-500/30 dark:text-rose-300"
            >
              {bulkProcessing ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Trash2 className="h-3 w-3" />
              )}
              {t('studentsTab.deleteSelected', { count: selectedStudentIds.size })}
            </button>
            <button
              onClick={() => setSelectedStudentIds(new Set())}
              className="touch-target flex items-center justify-center rounded-md text-muted-foreground hover:bg-muted transition-colors"
            >
              <X className="h-4 w-4" />
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ============================================================ */}
      {/* Confirmation Dialogs                                          */}
      {/* ============================================================ */}

      <ConfirmDialog
        open={removeConfirmId !== null}
        title={t('studentsTab.removeStudentTitle')}
        message={removeConfirmId ? t('studentsTab.removeStudentConfirm', { name: students.find(s => s.id === removeConfirmId)?.name || '' }) : ''}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.cancel')}
        onConfirm={() => { if (removeConfirmId) handleRemove(removeConfirmId); }}
        onCancel={() => setRemoveConfirmId(null)}
        variant="danger"
      />

      <ConfirmDialog
        open={bulkDeleteConfirmOpen}
        title={t('studentsTab.removeStudentsTitle')}
        message={t('studentsTab.removeStudentsConfirm', { count: selectedStudentIds.size })}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.cancel')}
        onConfirm={handleBulkDelete}
        onCancel={() => setBulkDeleteConfirmOpen(false)}
        variant="danger"
      />

      <ConfirmDialog
        open={acceptAllConfirmOpen}
        title={t('studentsTab.acceptAllTitle')}
        message={t('studentsTab.acceptAllConfirm', { count: pendingRequests.length })}
        confirmLabel={t('studentsTab.acceptAllLabel', { count: pendingRequests.length })}
        cancelLabel={t('common.cancel')}
        onConfirm={handleAcceptAll}
        onCancel={() => setAcceptAllConfirmOpen(false)}
        variant="warning"
      />

      <ConfirmDialog
        open={rejectAllConfirmOpen}
        title={t('studentsTab.rejectAllTitle')}
        message={t('studentsTab.rejectAllConfirm', { count: pendingRequests.length })}
        confirmLabel={t('studentsTab.rejectAllLabel', { count: pendingRequests.length })}
        cancelLabel={t('common.cancel')}
        onConfirm={handleRejectAll}
        onCancel={() => setRejectAllConfirmOpen(false)}
        variant="danger"
      />

      {/* v115: Suspend / Activate dialog (teacher only) */}
      {role === 'teacher' && (
        <StudentSuspendDialog
          open={suspendStudentId !== null}
          studentId={suspendStudentId}
          studentName={suspendStudentName}
          subjectId={subjectId}
          subjectName={subject.name}
          onClose={() => setSuspendStudentId(null)}
        />
      )}

      {/* Student Performance Modal */}
      <AnimatePresence>
        {performanceStudentId && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, pointerEvents: 'none' as const }}
            className="fixed inset-0 z-50 flex items-center justify-center p-4"
            onClick={() => { setPerformanceStudentId(null); setPerformanceData(null); }}
          >
            <motion.div className="absolute inset-0 bg-black/40 backdrop-blur-sm" />
            <motion.div
              initial={{ scale: 0.9, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.9, opacity: 0, pointerEvents: 'none' as const }}
              transition={{ type: 'spring', duration: 0.4 }}
              onClick={(e) => e.stopPropagation()}
              className="relative w-full max-w-md rounded-2xl border bg-background shadow-2xl max-h-[80vh] overflow-y-auto"
              dir={direction}
            >
              {/* Header */}
              <div className="flex items-center justify-between border-b p-5">
                <div className="flex items-center gap-3">
                  <BarChart3 className="h-5 w-5 text-sky-700 dark:text-foreground" />
                  <h3 className="text-lg font-bold text-foreground">{t('studentsTab.performance')}</h3>
                </div>
                <button
                  onClick={() => { setPerformanceStudentId(null); setPerformanceData(null); }}
                  className="touch-target flex items-center justify-center rounded-md text-muted-foreground hover:bg-muted transition-colors"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {/* Content */}
              <div className="p-5 space-y-5">
                {loadingPerformance ? (
                  <div className="flex items-center justify-center py-10">
                    <MascotLoader kind="book" size={96} />
                  </div>
                ) : performanceData ? (
                  <>
                    {/* Average Grade */}
                    <div className="flex items-center gap-4 p-4 rounded-xl bg-muted/50">
                      <div className="flex h-12 w-12 items-center justify-center rounded-full bg-sky-100 dark:bg-white/15 dark:border dark:border-border">
                        <Award className="h-6 w-6 text-sky-700 dark:text-foreground" />
                      </div>
                      <div className="flex-1">
                        <p className="text-xs text-muted-foreground">{t('studentsTab.avgGrade')}</p>
                        <p className="text-2xl font-bold text-foreground">
                          {performanceData.avgGrade !== null ? `${performanceData.avgGrade}%` : '—'}
                        </p>
                      </div>
                    </div>

                    {/* Attendance */}
                    <div className="flex items-center gap-4 p-4 rounded-xl bg-muted/50">
                      <div className="flex h-12 w-12 items-center justify-center rounded-full bg-teal-100 dark:bg-white/15 dark:border dark:border-border">
                        <UserCheck className="h-6 w-6 text-teal-600 dark:text-foreground" />
                      </div>
                      <div className="flex-1">
                        <p className="text-xs text-muted-foreground">{t('studentsTab.attendance')}</p>
                        <p className="text-lg font-bold text-foreground">
                          {performanceData.attendance.present} / {performanceData.attendance.total}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {t('studentsTab.attendanceRate', { rate: performanceData.attendance.percentage })}
                        </p>
                      </div>
                      {/* Progress bar for attendance */}
                      <div className="w-20">
                        <div className="h-2 rounded-full bg-muted">
                          <div
                            className={`h-2 rounded-full transition-all ${
                              performanceData.attendance.percentage >= 75 ? 'bg-sky-600 dark:bg-white/10 dark:border dark:border-border' :
                              performanceData.attendance.percentage >= 50 ? 'bg-amber-500 dark:bg-white/10 dark:border dark:border-border' : 'bg-rose-500 dark:bg-rose-500/20 dark:backdrop-blur-md dark:border dark:border-rose-500/30'
                            }`}
                            style={{ width: `${performanceData.attendance.percentage}%` }}
                          />
                        </div>
                      </div>
                    </div>

                    {/* Submissions by task */}
                    <div>
                      <h4 className="text-sm font-semibold text-foreground mb-3 flex items-center gap-2">
                        <ClipboardList className="h-4 w-4 text-amber-600 dark:text-foreground" />
                        {t('studentsTab.submissions', { count: performanceData.submissions.length })}
                      </h4>
                      {performanceData.submissions.length === 0 ? (
                        <p className="text-sm text-muted-foreground text-center py-4">{t('studentsTab.noSubmissions')}</p>
                      ) : (
                        <div className="space-y-2 max-h-48 overflow-y-auto">
                          {performanceData.submissions.map((sub, i) => {
                            const pct = sub.total > 0 ? Math.round((sub.grade / sub.total) * 100) : 0;
                            return (
                              <div key={i} className="flex items-center gap-3 rounded-lg border p-3">
                                <div className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
                                  pct >= 75 ? 'bg-sky-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm' : pct >= 50 ? 'bg-amber-50 dark:bg-white/10' : 'bg-rose-50 dark:bg-rose-500/15'
                                }`}>
                                  <span className={`text-xs font-bold ${
                                    pct >= 75 ? 'text-sky-700 dark:text-foreground' : pct >= 50 ? 'text-amber-600 dark:text-foreground' : 'text-rose-600 dark:text-rose-300'
                                  }`}>{pct}%</span>
                                </div>
                                <div className="flex-1 min-w-0">
                                  <p className="text-sm font-medium text-foreground truncate">{sub.assignmentName}</p>
                                  <p className="text-xs text-muted-foreground">{sub.grade}/{sub.total}</p>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </>
                ) : (
                  <p className="text-center text-muted-foreground py-4">{t('studentsTab.noData')}</p>
                )}
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Student Profile Modal */}
      {selectedStudentId && (
        <StudentProfileModal
          studentId={selectedStudentId}
          subjectId={subjectId}
          open={profileModalOpen}
          onClose={() => { setProfileModalOpen(false); setSelectedStudentId(null); }}
        />
      )}

      {/* ============================================================ */}
      {/* Centered Modal for Pending Requests (gentle appearance)      */}
      {/* ============================================================ */}
      <AnimatePresence>
        {pendingPanelOpen && (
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
              onClick={() => setPendingPanelOpen(false)}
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
              {/* Modal Header - warm gradient */}
              <div className="shrink-0 px-6 pt-6 pb-5 bg-gradient-to-b from-amber-50/60 via-sky-50/30 to-transparent dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3.5">
                    <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-sky-100 to-teal-100 shadow-sm shadow-sky-200/50 dark:shadow-md dark:shadow-black/20 dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border">
                      <UserPlus className="h-5.5 w-5.5 text-sky-700 dark:text-foreground" />
                    </div>
                    <div>
                      <h3 className="text-lg font-bold text-foreground">{t('studentsTab.joinRequests')}</h3>
                      <p className="text-xs text-muted-foreground mt-0.5">
                        {pendingRequests.length > 0
                          ? t('studentsTab.pendingReview', { count: pendingRequests.length })
                          : t('studentsTab.noPendingRequests')}
                      </p>
                    </div>
                  </div>
                  <button
                    onClick={() => setPendingPanelOpen(false)}
                    className="flex h-9 w-9 items-center justify-center rounded-xl text-muted-foreground hover:bg-white/60 hover:text-foreground transition-all duration-200"
                  >
                    <X className="h-4.5 w-4.5" />
                  </button>
                </div>
                {/* Bulk actions */}
                {pendingRequests.length > 1 && (
                  <motion.div
                    initial={{ opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.3, delay: 0.15 }}
                    className="flex items-center gap-2.5 mt-5"
                  >
                    <button
                      onClick={() => setAcceptAllConfirmOpen(true)}
                      disabled={bulkProcessing}
                      className="flex items-center gap-2 rounded-xl bg-sky-700/90 px-4 py-2.5 text-xs font-semibold text-white shadow-sm shadow-sky-200/50 hover:bg-sky-700 hover:shadow-md hover:shadow-sky-200/60 transition-all duration-200 disabled:opacity-50 disabled:shadow-none dark:shadow-md dark:shadow-black/20 dark:bg-sky-700 dark:text-white"
                    >
                      {bulkProcessing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
                      {t('studentsTab.acceptAllLabel', { count: pendingRequests.length })}
                    </button>
                    <button
                      onClick={() => setRejectAllConfirmOpen(true)}
                      disabled={bulkProcessing}
                      className="flex items-center gap-2 rounded-xl border border-rose-200/80 bg-white/80 px-4 py-2.5 text-xs font-semibold text-rose-500 hover:bg-rose-50 hover:border-rose-300 transition-all duration-200 disabled:opacity-50 dark:border-rose-500/30 dark:hover:bg-rose-500/15 dark:hover:border-rose-500/30"
                    >
                      {bulkProcessing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <XCircle className="h-4 w-4" />}
                      {t('common.rejectAll')}
                    </button>
                  </motion.div>
                )}
              </div>

              {/* Soft divider */}
              <div className="shrink-0 mx-6 h-px bg-gradient-to-l from-transparent via-border to-transparent" />

              {/* Pending Requests List */}
              <div className="flex-1 overflow-y-auto px-5 py-4 scrollbar-thin">
                {loadingPending ? (
                  <div className="flex flex-col items-center justify-center py-16">
                    <div className="relative">
                      <div className="h-12 w-12 rounded-full border-2 border-sky-200 dark:border-border border-t-sky-600 animate-spin" />
                    </div>
                    <p className="text-sm text-muted-foreground mt-4">{t('studentsTab.loadingRequests')}</p>
                  </div>
                ) : pendingRequests.length === 0 ? (
                  <motion.div
                    initial={{ opacity: 0, scale: 0.95 }}
                    animate={{ opacity: 1, scale: 1 }}
                    transition={{ duration: 0.35, delay: 0.1 }}
                    className="flex flex-col items-center justify-center py-14"
                  >
                    <div className="flex h-20 w-20 items-center justify-center rounded-3xl bg-gradient-to-br from-sky-50 to-teal-50 border border-sky-100/50 mb-5 shadow-sm dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border">
                      <CheckCircle2 className="h-10 w-10 text-sky-400" />
                    </div>
                    <p className="text-base font-semibold text-foreground mb-1.5">{t('studentsTab.allSet')}</p>
                    <p className="text-sm text-muted-foreground text-center leading-relaxed">
                      {t('studentsTab.noPendingJoinRequests')}
                      <br />
                      {t('studentsTab.whenStudentRequests')}
                    </p>
                  </motion.div>
                ) : (
                  <div className="space-y-3">
                    {pendingRequests.map((student, index) => (
                      <motion.div
                        key={student.id}
                        initial={{ opacity: 0, y: 12, scale: 0.97 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        exit={{ opacity: 0, y: -8, scale: 0.97, transition: { duration: 0.2 } }}
                        transition={{ duration: 0.35, delay: 0.08 + index * 0.07, ease: [0.25, 0.46, 0.45, 0.94] }}
                        className="group rounded-2xl border border-border/60 bg-card/80 p-4 shadow-sm hover:shadow-md hover:border-sky-200/50 transition-all duration-250"
                      >
                        <div className="flex items-center gap-3.5 mb-3.5">
                          <UserLink
                            userId={student.id}
                            name={student.name || t('common.user')}
                            avatarUrl={student.avatar_url}
                            role="student"
                            gender={student.gender}
                            size="md"
                            showAvatar={true}
                            showUsername={false}
                            className="flex-1 min-w-0"
                          />
                        </div>
                        <div className="flex items-center gap-2.5">
                          <button
                            onClick={() => handleApproveRequest(student.id)}
                            disabled={processingId === student.id}
                            className="flex-1 flex items-center justify-center gap-2 rounded-xl bg-sky-700/90 px-3 py-2.5 text-xs font-bold text-white shadow-sm shadow-sky-200/50 hover:bg-sky-700 hover:shadow-md hover:shadow-sky-200/60 active:scale-[0.98] disabled:opacity-50 disabled:shadow-none transition-all duration-200 dark:shadow-md dark:shadow-black/20 dark:bg-sky-700 dark:text-white"
                          >
                            {processingId === student.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <UserCheck className="h-4 w-4" />}
                            {t('common.accept')}
                          </button>
                          <button
                            onClick={() => handleRejectRequest(student.id)}
                            disabled={processingId === student.id}
                            className="flex-1 flex items-center justify-center gap-2 rounded-xl border border-rose-200/80 bg-white/80 px-3 py-2.5 text-xs font-bold text-rose-500 hover:bg-rose-50 hover:border-rose-300 active:scale-[0.98] disabled:opacity-50 transition-all duration-200 dark:border-rose-500/30 dark:hover:bg-rose-500/15 dark:hover:border-rose-500/30"
                          >
                            {processingId === student.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <UserX className="h-4 w-4" />}
                            {t('common.reject')}
                          </button>
                        </div>
                      </motion.div>
                    ))}
                  </div>
                )}
              </div>

              {/* Soft footer */}
              {pendingRequests.length > 0 && (
                <div className="shrink-0 px-6 py-3 bg-muted/20 border-t border-border/30">
                  <p className="text-[11px] text-muted-foreground/60 text-center">
                    {t('studentsTab.pressAcceptToAdd')}
                  </p>
                </div>
              )}
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.div>
  );
}

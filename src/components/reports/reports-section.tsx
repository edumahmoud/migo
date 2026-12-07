'use client';

import { tr } from '@/lib/tr';
import { fileServeUrl } from '@/lib/serve-url';
import { useState, useEffect, useCallback, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  ShieldAlert,
  Loader2,
  ChevronLeft,
  Send,
  ArrowRightLeft,
  CheckCircle2,
  XCircle,
  RotateCcw,
  MessageSquare,
  AlertTriangle,
  Flag,
  Mail,
  User,
  BarChart3,
  Trash2,
  Ban,
  Bell,
  ChevronDown,
  ChevronUp,
  Users,
  Eye,
  FileText,
  Inbox,
  Calendar,
  Clock,
  Search,
  Hash,
  ImagePlus,
  Archive,
  X,
} from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { useAppStore } from '@/stores/app-store';
import { toast } from 'sonner';
import UserAvatar, { formatNameWithTitle } from '@/components/shared/user-avatar';
import type { Report, ReportResponse, ReportMessage, ReportStatus, ReportTargetType, ReportResponseAction, UserProfile } from '@/lib/types';
import { useTranslations } from '@/i18n/use-translations';
import MascotLoader from '@/components/shared/mascot-loader';

// -------------------------------------------------------
// Animation variants
// -------------------------------------------------------
const containerVariants = {
  hidden: { opacity: 0 },
  visible: { opacity: 1, transition: { staggerChildren: 0.04 } },
};
const itemVariants = {
  hidden: { opacity: 0, y: 16 },
  visible: { opacity: 1, y: 0, transition: { duration: 0.35, ease: 'easeOut' as const } },
};

// -------------------------------------------------------
// Report reason options
// -------------------------------------------------------
const REPORT_REASONS: { value: string; labelKey: string }[] = [
  { value: 'inappropriateContent', labelKey: 'reports.reasons.inappropriateContent' },
  { value: 'harassment', labelKey: 'reports.reasons.harassment' },
  { value: 'spam', labelKey: 'reports.reasons.spam' },
  { value: 'cheating', labelKey: 'reports.reasons.cheating' },
  { value: 'impersonation', labelKey: 'reports.reasons.impersonation' },
  { value: 'other', labelKey: 'reports.reasons.other' },
];

/** Map an English reason value to its translated label */
function getReasonLabel(value: string, t: (key: string) => string): string {
  const supportLabels: Record<string, [string, string]> = {
    support_question: ['دعم: استفسار', 'Support: question'],
    support_bug: ['دعم: مشكلة في التطبيق', 'Support: app problem'],
    support_payment: ['دعم: مشكلة في الدفع', 'Support: payment problem'],
    support_account: ['دعم: مشكلة في الحساب', 'Support: account problem'],
  };
  if (supportLabels[value]) return tr(supportLabels[value][0], supportLabels[value][1]);
  if (value === 'impersonation') return tr('حساب مزيف / انتحال شخصية', 'Fake account / impersonation');
  const reason = REPORT_REASONS.find((r) => r.value === value);
  return reason ? t(reason.labelKey) : value;
}

// -------------------------------------------------------
// Status badge
// -------------------------------------------------------
function StatusBadge({ status, t }: { status: ReportStatus; t: (key: string) => string }) {
  const config: Record<ReportStatus, { label: string; className: string }> = {
    pending: { label: t('reports.status.pending'), className: 'bg-amber-100 dark:bg-amber-500/15 text-amber-700 dark:text-foreground border-amber-200 dark:border-amber-500/30' },
    in_progress: { label: t('reports.status.in_progress'), className: 'bg-sky-100 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-sky-700 dark:text-foreground border-sky-200 dark:border-border' },
    resolved: { label: t('reports.status.resolved'), className: 'bg-teal-100 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-teal-700 dark:text-foreground border-teal-200 dark:border-border' },
    dismissed: { label: t('reports.status.dismissed'), className: 'bg-gray-100 dark:bg-gray-800/40 text-gray-600 dark:text-gray-500 border-gray-200 dark:border-gray-800/60' },
  };
  const c = config[status] || config.pending;
  return (
    <span className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium border ${c.className}`}>
      {status === 'pending' && <AlertTriangle className="h-3 w-3" />}
      {status === 'in_progress' && <Loader2 className="h-3 w-3" />}
      {status === 'resolved' && <CheckCircle2 className="h-3 w-3" />}
      {status === 'dismissed' && <XCircle className="h-3 w-3" />}
      {c.label}
    </span>
  );
}

// -------------------------------------------------------
// Target type label
// -------------------------------------------------------
function getTargetTypeLabel(type: ReportTargetType, t: (key: string) => string): string {
  if (type === 'support') return tr('طلب دعم', 'Support request');
  return t(`reports.targetType.${type}`) || type;
}

// -------------------------------------------------------
// Props
// -------------------------------------------------------
interface ReportsSectionProps {
  profile: UserProfile;
  role: 'student' | 'teacher' | 'admin' | 'superadmin';
}

// -------------------------------------------------------
// Main Component
// -------------------------------------------------------
function RoleBadge({ role, t }: { role?: string | null; t: (key: string) => string }) {
  if (!role || !['superadmin', 'admin', 'supervisor', 'registration_agent', 'teacher', 'student'].includes(role)) return null;
  return <span className="px-1.5 py-0.5 rounded-full bg-muted text-[10px] font-medium text-foreground">{t('roles.' + role)}</span>;
}

export default function ReportsSection({ profile, role }: ReportsSectionProps) {
  const { t, direction } = useTranslations();
  const { setReportsUnreadCount, openProfile, pendingReportId, setPendingReportId } = useAppStore();

  // Whether the current user has staff privileges (not student)
  const isStaff = role === 'teacher' || role === 'admin' || role === 'superadmin';
  const isAdmin = role === 'admin' || role === 'superadmin';

  // State
  const [reports, setReports] = useState<Report[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedReport, setSelectedReport] = useState<Report | null>(null);
  const [responses, setResponses] = useState<ReportResponse[]>([]);
  const [messages, setMessages] = useState<ReportMessage[]>([]);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [statusFilter, setStatusFilter] = useState<ReportStatus | 'all' | 'forwarded'>('all');
  const [viewMode, setViewMode] = useState<'assigned' | 'submitted' | 'all' | 'archive'>(isAdmin ? 'all' : 'submitted');
  const [replyText, setReplyText] = useState('');
  const [objectionText, setObjectionText] = useState('');
  const [objectionSending, setObjectionSending] = useState(false);
  const [forwardToId, setForwardToId] = useState('');
  const [availableForwardUsers, setAvailableForwardUsers] = useState<UserProfile[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [showClearConfirm, setShowClearConfirm] = useState(false);
  const [showActionsLog, setShowActionsLog] = useState(true);
  const [messageToReporter, setMessageToReporter] = useState('');
  const [messageToReported, setMessageToReported] = useState('');
  const [showMessageReporter, setShowMessageReporter] = useState(false);
  const [showMessageReported, setShowMessageReported] = useState(false);
  const [activeTab, setActiveTab] = useState<'reports' | 'inbox' | 'against'>('reports');
  const [inboxMessages, setInboxMessages] = useState<any[]>([]);
  const [inboxFilter, setInboxFilter] = useState<'new' | 'replied' | 'all'>('new');
  const [loadingInbox, setLoadingInbox] = useState(false);
  const [replyingTo, setReplyingTo] = useState<string | null>(null);
  const [replyContent, setReplyContent] = useState('');
  const [replyAttachments, setReplyAttachments] = useState<any[]>([]);
  const [replyUploading, setReplyUploading] = useState(false);
  const [replySending, setReplySending] = useState(false);
  const replyFileInputRef = useRef<HTMLInputElement>(null);
  const [banModalOpen, setBanModalOpen] = useState(false);
  const [banDuration, setBanDuration] = useState<'permanent' | '1day' | '1week' | '1month' | 'custom'>('permanent');
  const [banCustomDate, setBanCustomDate] = useState('');
  const [banReason, setBanReason] = useState('');
  const [searchReportNumber, setSearchReportNumber] = useState('');
  const [searching, setSearching] = useState(false);
  const [againstReports, setAgainstReports] = useState<Report[]>([]);
  const [loadingAgainst, setLoadingAgainst] = useState(false);
  const [confirmAction, setConfirmAction] = useState<ReportResponseAction | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [historyView, setHistoryView] = useState<{ type: 'against' | 'filed'; userName: string; loading: boolean; rows: any[]; hidden: number } | null>(null);
  const [targetUserStats, setTargetUserStats] = useState<{total_filed: number, total_against: number, total_reporters: number} | null>(null);

  // -------------------------------------------------------
  // Fetch reports
  // -------------------------------------------------------
  const fetchReports = useCallback(async () => {
    setLoading(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) return;

      const params = new URLSearchParams();
      if (statusFilter !== 'all') {
        params.set('status', statusFilter);
      }
      if (isAdmin || viewMode === 'archive') params.set('view', viewMode);

      const res = await fetch(`/api/reports?${params.toString()}`, {
        headers: { Authorization: `Bearer ${session.access_token}` },
      });
      const result = await res.json();
      if (result.success) {
        setReports(result.data || []);
      } else {
        console.error('[Reports] API error:', result.error);
        toast.error(result.error || t('reports.fetchReportsFailed'));
      }
    } catch (err) {
      console.error('[Reports] Fetch error:', err);
    } finally {
      setLoading(false);
    }
  }, [statusFilter, viewMode, isAdmin]);

  // -------------------------------------------------------
  // Fetch reports count (for badge)
  // -------------------------------------------------------
  const fetchReportsCount = useCallback(async () => {
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) return;

      const res = await fetch('/api/reports/count', {
        headers: { Authorization: `Bearer ${session.access_token}` },
      });
      const result = await res.json();
      if (result.success && result.data) {
        setReportsUnreadCount(result.data.count);
      }
    } catch {
      // Silently fail
    }
  }, [setReportsUnreadCount]);

  // -------------------------------------------------------
  // Fetch available forward targets (only for staff)
  // -------------------------------------------------------
  const fetchForwardTargets = useCallback(async () => {
    if (role === 'student') return; // Students never forward
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) return;

      if (role === 'teacher') {
        // Strategy 1: Try the dedicated API endpoint first
        try {
          const res = await fetch(`/api/teacher-supervisor?teacher_id=${profile.id}`, {
            headers: { Authorization: `Bearer ${session.access_token}` },
          });
          const result = await res.json();
          if (result.success && result.data && result.data.length > 0) {
            const supervisors = result.data
              .map((link: any) => link.supervisor)
              .filter((u: any) => u && (u.role === 'admin' || u.role === 'superadmin'));
            if (supervisors.length > 0) {
              setAvailableForwardUsers(supervisors);
              return;
            }
          }
        } catch { /* API may fail, try direct query */ }

        // Strategy 2: Direct Supabase query for linked supervisors
        const { data: links } = await supabase
          .from('teacher_supervisor_links')
          .select('supervisor_id')
          .eq('teacher_id', profile.id);

        const supervisorIds = (links || []).map((l: any) => l.supervisor_id);

        if (supervisorIds.length > 0) {
          const { data: supervisors } = await supabase
            .from('users_safe')
            .select('id, name, email, avatar_url, role, gender, title_id, created_at, updated_at')
            .in('id', supervisorIds);
          if (supervisors && supervisors.length > 0) {
            setAvailableForwardUsers(supervisors.filter((u: any) => u.role === 'admin' || u.role === 'superadmin') as unknown as UserProfile[]);
            return;
          }
        }

        // Strategy 3: Fallback — fetch all admins directly from users table
        const { data: admins } = await supabase
          .from('users_safe')
          .select('id, name, email, avatar_url, role, gender, title_id, created_at, updated_at')
          .in('role', ['admin', 'superadmin'])
          .limit(20);
        if (admins && admins.length > 0) {
          setAvailableForwardUsers(admins as unknown as UserProfile[]);
          return;
        }
      } else if (role === 'admin') {
        // Admin (مشرف) can forward to other admins and superadmins
        const { data: staff } = await supabase
          .from('users_safe')
          .select('id, name, email, avatar_url, role, gender, title_id, created_at, updated_at')
          .in('role', ['admin', 'superadmin'])
          .neq('id', profile.id)  // Exclude self
          .limit(20);
        if (staff && staff.length > 0) {
          setAvailableForwardUsers(staff as unknown as UserProfile[]);
          return;
        }
      }
    } catch {
      // Silently fail
    }
  }, [role, profile.id]);

  useEffect(() => {
    fetchReports();
    // Skip count fetch for admin/superadmin — no badge needed
    if (!isAdmin) fetchReportsCount();
    if (isStaff) fetchForwardTargets();
  }, [fetchReports, fetchReportsCount, fetchForwardTargets, isStaff, isAdmin]);

  // ─── Auto-select pending report from notification click ───
  useEffect(() => {
    if (pendingReportId) {
      fetchReportDetail(pendingReportId);
      setPendingReportId(null); // Clear after consuming
    }
  }, [pendingReportId, setPendingReportId]);

  // -------------------------------------------------------
  // Realtime subscription for reports
  // -------------------------------------------------------
  useEffect(() => {
    const channel = supabase
      .channel('reports-realtime')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'reports' }, () => {
        fetchReports();
        fetchReportsCount();
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'report_responses' }, () => {
        if (selectedReport) {
          fetchReportDetail(selectedReport.id, false);
        }
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'report_messages' }, () => {
        if (selectedReport) {
          fetchReportDetail(selectedReport.id, false);
        }
        // Refresh inbox if on inbox tab
        if (activeTab === 'inbox') {
          fetchInboxMessages();
        }
      })
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [fetchReports, fetchReportsCount, selectedReport, activeTab]);

  // -------------------------------------------------------
  // Fetch report detail
  // -------------------------------------------------------
  const fetchReportDetail = async (reportId: string, showLoading = true) => {
    if (showLoading) {
      const cachedReport = reports.find(r => r.id === reportId);
      if (cachedReport) {
        setSelectedReport(cachedReport);
        setResponses([]);
        setMessages([]);
      }
      setLoadingDetail(true);
    }
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) return;

      const res = await fetch(`/api/reports/${reportId}`, {
        headers: { Authorization: `Bearer ${session.access_token}` },
      });
      const result = await res.json();
      if (result.success && result.data) {
        setSelectedReport(result.data);
        setResponses(result.data.responses || []);
        setMessages(result.data.messages || []);

        // Fetch user stats for the target user
        if (result.data?.target_user?.id) {
          try {
            const statsRes = await fetch(`/api/reports/user-stats?user_id=${result.data.target_user.id}`, {
              headers: { Authorization: `Bearer ${session.access_token}` },
            });
            const statsResult = await statsRes.json();
            if (statsResult.success) {
              setTargetUserStats(statsResult.data);
            }
          } catch {}
        } else {
          setTargetUserStats(null);
        }
      }
    } catch {
      toast.error(t('reports.fetchDetailFailed'));
    } finally {
      if (showLoading) setLoadingDetail(false);
    }
  };

  // -------------------------------------------------------
  // Fetch inbox messages (messages where current user is recipient)
  // Uses the API endpoint (server-side, bypasses RLS) instead of
  // direct client-side Supabase query which may fail due to RLS.
  // -------------------------------------------------------
  const fetchInboxMessages = useCallback(async () => {
    setLoadingInbox(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) return;

      const res = await fetch('/api/reports/inbox', {
        headers: { Authorization: `Bearer ${session.access_token}` },
      });
      const result = await res.json();
      if (result.success && result.data) {
        setInboxMessages(result.data);
      } else if (result.error) {
        console.error('[Reports Inbox] API error:', result.error);
      }
    } catch (err) {
      console.error('[Reports Inbox] Fetch error:', err);
    } finally {
      setLoadingInbox(false);
    }
  }, []);

  useEffect(() => {
    if (activeTab === 'inbox') {
      fetchInboxMessages();
    }
  }, [activeTab, fetchInboxMessages]);

  // -------------------------------------------------------
  // Fetch against reports (reports where current user is the target)
  // -------------------------------------------------------
  const fetchAgainstReports = useCallback(async () => {
    setLoadingAgainst(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) return;

      const res = await fetch('/api/reports/against', {
        headers: { Authorization: `Bearer ${session.access_token}` },
      });
      const result = await res.json();
      if (result.success) {
        setAgainstReports(result.data || []);
      } else {
        console.error('[Reports Against] API error:', result.error);
      }
    } catch (err) {
      console.error('[Reports Against] Fetch error:', err);
    } finally {
      setLoadingAgainst(false);
    }
  }, []);

  useEffect(() => {
    if (activeTab === 'against') {
      fetchAgainstReports();
    }
  }, [activeTab, fetchAgainstReports]);

  // -------------------------------------------------------
  // Handle reply file upload for inbox messages
  // -------------------------------------------------------
  const handleReplyFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files) return;

    const remaining = 3 - replyAttachments.length;
    if (remaining <= 0) {
      toast.error(t('reports.maxImages'));
      return;
    }

    const filesToUpload = Array.from(files).slice(0, remaining);
    setReplyUploading(true);

    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) return;

      for (const file of filesToUpload) {
        const formData = new FormData();
        formData.append('file', file);

        const res = await fetch('/api/reports/upload-evidence', {
          method: 'POST',
          headers: { Authorization: `Bearer ${session.access_token}` },
          body: formData,
        });

        const result = await res.json();
        if (result.success) {
          setReplyAttachments((prev) => [...prev, result.data]);
        } else {
          toast.error(result.error || t('reports.imageUploadFailed'));
        }
      }
    } catch {
      toast.error(t('reports.imageUploadError'));
    } finally {
      setReplyUploading(false);
      if (replyFileInputRef.current) replyFileInputRef.current.value = '';
    }
  };

  // -------------------------------------------------------
  // Handle sending reply to inbox message
  // -------------------------------------------------------
  const handleSendReply = async (reportId: string, replyToId?: string) => {
    if (!replyContent.trim() && replyAttachments.length === 0) {
      toast.error(t('reports.replyRequired'));
      return;
    }

    setReplySending(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) return;

      const res = await fetch('/api/reports/messages', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${session.access_token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          report_id: reportId,
          reply_to: replyToId,
          content: replyContent.trim(),
          attachments: replyAttachments.length > 0 ? replyAttachments : undefined,
        }),
      });

      const result = await res.json();
      if (result.success) {
        toast.success(t('reports.replySent'));
        setReplyingTo(null);
        setReplyContent('');
        setReplyAttachments([]);
        fetchInboxMessages(); // Refresh inbox
      } else {
        toast.error(result.error || t('reports.replyFailed'));
      }
    } catch {
      toast.error(t('common.errorUnexpected'));
    } finally {
      setReplySending(false);
    }
  };

  // -------------------------------------------------------
  // Search reports by report number
  // -------------------------------------------------------
  const handleSearchByNumber = useCallback(async () => {
    const term = searchReportNumber.trim();
    if (!term) {
      fetchReports();
      return;
    }
    setSearching(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) return;

      const params = new URLSearchParams();
      params.set('report_number', term);
      if (statusFilter !== 'all') params.set('status', statusFilter);
      if (isAdmin || viewMode === 'archive') params.set('view', viewMode);

      const res = await fetch(`/api/reports?${params.toString()}`, {
        headers: { Authorization: `Bearer ${session.access_token}` },
      });
      const result = await res.json();
      if (result.success) {
        setReports(result.data || []);
      } else {
        toast.error(result.error || t('reports.searchFailed'));
      }
    } catch {
      toast.error(t('reports.searchError'));
    } finally {
      setSearching(false);
    }
  }, [searchReportNumber, statusFilter, viewMode, isAdmin, fetchReports]);

  // Clear search and reload
  const clearSearch = useCallback(() => {
    setSearchReportNumber('');
    fetchReports();
  }, [fetchReports]);

  // -------------------------------------------------------
  // Clear completed reports (resolved/dismissed)
  // -------------------------------------------------------
  const handleClearCompleted = async () => {
    setClearing(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) return;

      const res = await fetch('/api/reports?mode=all', {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${session.access_token}` },
      });
      const result = await res.json();
      if (result.success) {
        toast.success(t('reports.clearedCompleted'));
        setShowClearConfirm(false);
        fetchReports();
        fetchReportsCount();
      } else {
        toast.error(result.error || t('reports.clearFailed'));
      }
    } catch {
      toast.error(t('common.errorUnexpected'));
    } finally {
      setClearing(false);
    }
  };

  // -------------------------------------------------------
  // Delete a single completed report
  // -------------------------------------------------------
  const handleArchiveAction = async (reportId: string, action: 'archive' | 'restore') => {
    setSubmitting(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) return;
      const res = await fetch(`/api/reports/${reportId}`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${session.access_token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const result = await res.json();
      if (result.success) {
        toast.success(action === 'archive' ? tr('تمت أرشفة الشكوى', 'Complaint archived') : tr('تمت استعادة الشكوى', 'Complaint restored'));
        setSelectedReport(null);
        setResponses([]);
        setMessages([]);
        fetchReports();
        fetchReportsCount();
      } else {
        toast.error(result.error || tr('تعذر تنفيذ العملية', 'Operation failed'));
      }
    } catch {
      toast.error(t('common.errorUnexpected'));
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteReport = async (reportId: string) => {
    setSubmitting(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) return;

      const res = await fetch(`/api/reports?id=${reportId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${session.access_token}` },
      });
      const result = await res.json();
      if (result.success) {
        toast.success(t('reports.deletedReport'));
        setSelectedReport(null);
        setResponses([]);
        setMessages([]);
        fetchReports();
        fetchReportsCount();
      } else {
        toast.error(result.error || t('reports.deleteFailed'));
      }
    } catch {
      toast.error(t('common.errorUnexpected'));
    } finally {
      setSubmitting(false);
    }
  };

  // -------------------------------------------------------
  // Handle action (reply, forward, resolve, dismiss, reopen, block, warn, message_reporter, message_reported)
  // -------------------------------------------------------
  const submitObjection = async () => {
    if (!selectedReport) return;
    const text = objectionText.trim();
    if (text.length < 5) {
      toast.error(tr('اكتب نص الاعتراض (5 أحرف على الأقل)', 'Write your objection (at least 5 characters)'));
      return;
    }
    setObjectionSending(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) return;
      const res = await fetch(`/api/reports/${selectedReport.id}`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${session.access_token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'objection', content: text }),
      });
      const result = await res.json();
      if (result.success) {
        toast.success(tr('تم تسجيل اعتراضك', 'Your objection was recorded'));
        setObjectionText('');
      } else {
        toast.error(result.error || t('reports.actionFailed'));
      }
      fetchReportDetail(selectedReport.id, false);
    } catch {
      toast.error(t('common.errorUnexpected'));
    } finally {
      setObjectionSending(false);
    }
  };

  const handleAction = async (action: ReportResponseAction) => {
    if (!selectedReport) return;
    if (action === 'reply' && !replyText.trim()) {
      toast.error(t('reports.replyRequiredShort'));
      return;
    }
    if (action === 'forward' && !forwardToId) {
      toast.error(t('reports.selectForwardUser'));
      return;
    }
    if (action === 'message_reporter' && !messageToReporter.trim()) {
      toast.error(t('reports.writeReporterMessage'));
      return;
    }
    if (action === 'message_reported' && !messageToReported.trim()) {
      toast.error(t('reports.writeAccusedMessage'));
      return;
    }

    setSubmitting(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) return;

      const body: Record<string, unknown> = { action };
      if (action === 'reply') body.content = replyText.trim();
      if (action === 'forward') body.forwarded_to = forwardToId;
      if (action === 'warn') body.content = t('reports.warn');
      if (action === 'block') body.content = t('reports.blockUser');
      if (action === 'return') body.content = t('reports.returnToTeacher');
      if (action === 'message_reporter') body.message_content = messageToReporter.trim();
      if (action === 'message_reported') body.message_content = messageToReported.trim();

      const res = await fetch(`/api/reports/${selectedReport.id}`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${session.access_token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      });

      const result = await res.json();
      if (result.success) {
        const actionLabels: Record<string, string> = {
          reply: t('reports.replySent'),
          forward: t('reports.forwardedToAdmin'),
          resolve: t('reports.status.resolved'),
          dismiss: t('reports.status.dismissed'),
          reopen: t('reports.reopened'),
          block: t('reports.userBlocked'),
          warn: t('reports.userWarned'),
          message_reporter: t('reports.messageToReporter'),
          message_reported: t('reports.messageToAccused'),
          return: t('reports.returnToTeacher'),
        };
        toast.success(actionLabels[action] || t('reports.actionSuccess'));
        setReplyText('');
        setForwardToId('');
        setMessageToReporter('');
        setMessageToReported('');
        setShowMessageReporter(false);
        setShowMessageReported(false);
        const isMessageAction = action === 'message_reporter' || action === 'message_reported';
        fetchReportDetail(selectedReport.id, !isMessageAction);
        fetchReports();
        fetchReportsCount();
      } else {
        toast.error(result.error || t('reports.actionFailed'));
      }
    } catch {
      toast.error(t('common.errorUnexpected'));
    } finally {
      setSubmitting(false);
    }
  };

  // -------------------------------------------------------
  // Format date
  // -------------------------------------------------------
  const formatDate = (dateStr: string) => {
    try {
      return new Date(dateStr).toLocaleDateString('ar-SA', {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
    } catch {
      return dateStr;
    }
  };

  // -------------------------------------------------------
  // Action helpers
  // -------------------------------------------------------
  const getActionIcon = (action: string) => {
    switch (action) {
      case 'reply': return <MessageSquare className="h-3.5 w-3.5" />;
      case 'forward': return <ArrowRightLeft className="h-3.5 w-3.5" />;
      case 'resolve': return <CheckCircle2 className="h-3.5 w-3.5" />;
      case 'dismiss': return <XCircle className="h-3.5 w-3.5" />;
      case 'reopen': return <RotateCcw className="h-3.5 w-3.5" />;
      case 'block': return <Ban className="h-3.5 w-3.5" />;
      case 'warn': return <AlertTriangle className="h-3.5 w-3.5" />;
      case 'return': return <RotateCcw className="h-3.5 w-3.5" />;
      case 'objection': return <AlertTriangle className="h-3.5 w-3.5" />;
      case 'message_reporter':
      case 'message_reported': return <Mail className="h-3.5 w-3.5" />;
      default: return null;
    }
  };

  const getActionLabel = (action: string) => {
    switch (action) {
      case 'reply': return t('reports.reply');
      case 'forward': return t('reports.forward');
      case 'resolve': return t('reports.resolve');
      case 'dismiss': return t('reports.dismiss');
      case 'reopen': return t('reports.reopenReport');
      case 'block': return t('reports.blockUser');
      case 'warn': return t('reports.warn');
      case 'return': return t('reports.returnToTeacher');
      case 'objection': return tr('اعتراض من المشكو منه', 'Objection by the reported person');
      case 'message_reporter': return t('reports.messageToReporter');
      case 'message_reported': return t('reports.messageToAccused');
      default: return action;
    }
  };

  const getActionColor = (action: string) => {
    switch (action) {
      case 'reply': return 'text-sky-600 dark:text-foreground';
      case 'forward': return 'text-amber-600 dark:text-foreground';
      case 'resolve': return 'text-teal-600 dark:text-foreground';
      case 'dismiss': return 'text-gray-600 dark:text-gray-500';
      case 'reopen': return 'text-rose-600 dark:text-rose-300';
      case 'block': return 'text-red-600 dark:text-rose-300';
      case 'warn': return 'text-orange-600 dark:text-foreground';
      case 'return': return 'text-violet-600 dark:text-foreground';
      case 'objection': return 'text-fuchsia-600 dark:text-foreground';
      case 'message_reporter':
      case 'message_reported': return 'text-sky-600 dark:text-foreground';
      default: return 'text-muted-foreground';
    }
  };

  // -------------------------------------------------------
  // UserLink helper — clickable user name that opens profile
  // -------------------------------------------------------
  const UserLink = ({ userId, name }: { userId: string; name: string }) => !userId ? (
    <span className="text-sm font-medium">{name}</span>
  ) : (
    <button
      onClick={(e) => { e.stopPropagation(); openProfile(userId); }}
      className="text-sm font-medium text-sky-700 dark:text-foreground hover:underline"
    >
      {name}
    </button>
  );

  // -------------------------------------------------------
  // Role label helper
  // -------------------------------------------------------
  const getRoleLabel = (r?: string | null) => {
    switch (r) {
      case 'student': return t('roles.student');
      case 'teacher': return t('roles.teacher');
      case 'admin': return t('roles.admin');
      case 'superadmin': return t('roles.superadmin');
      default: return r || '';
    }
  };

  // -------------------------------------------------------
  // Status filter options (forwarded only for staff)
  // -------------------------------------------------------
  const statusFilterOptions: { id: ReportStatus | 'all' | 'forwarded'; label: string }[] = [
    { id: 'all', label: t('common.filter') },
    { id: 'pending', label: t('reports.status.pending') },
    { id: 'in_progress', label: t('reports.status.in_progress') },
    ...(isStaff ? [{ id: 'forwarded' as const, label: t('reports.status.forwarded') }] : []),
    { id: 'resolved', label: t('reports.status.resolved') },
    { id: 'dismissed', label: t('reports.status.dismissed') },
  ];

  // -------------------------------------------------------
  // Render: Report list
  // -------------------------------------------------------
  const renderReportList = () => (
    <motion.div variants={containerVariants} initial="hidden" animate="visible" className="space-y-4">
      {/* Header */}
      <motion.div variants={itemVariants}>
        <h2 className="text-base font-bold text-foreground">
          {role === 'student' ? t('reports.myReports') : isAdmin ? t('reports.manageReports') : t('reports.reportsTitle')}
        </h2>
      </motion.div>

      {/* Clear completed + info */}
      {viewMode === 'archive' && (isAdmin || role === 'teacher') && reports.length > 0 && (
        <motion.div variants={itemVariants} className="flex items-center justify-between gap-3 rounded-lg border border-border bg-card px-3 py-1.5">
          <p className="text-[11px] text-muted-foreground">
            {tr('الشكاوى المؤرشفة مخفية عن كل الحسابات. الحذف يدوي من هنا فقط.', 'Archived complaints are hidden from all accounts. Deleting is manual and only from here.')}
          </p>
          <div className="flex items-center gap-2">
            {!showClearConfirm ? (
              <button
                onClick={() => setShowClearConfirm(true)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-900/20 transition-colors dark:text-rose-300"
              >
                <Trash2 className="h-3.5 w-3.5" />
                {t('reports.clearCompleted')}
              </button>
            ) : (
              <div className="flex items-center gap-2">
                <span className="text-xs text-muted-foreground">{t('reports.deleteAllCompletedConfirm')}</span>
                <button
                  onClick={handleClearCompleted}
                  disabled={clearing}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-600 text-white text-xs font-medium hover:bg-rose-700 disabled:opacity-50 transition-colors dark:bg-rose-500/20 dark:backdrop-blur-md dark:border dark:border-rose-500/30 dark:text-rose-300"
                >
                  {clearing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                  {t('common.confirm')}
                </button>
              </div>
            )}
          </div>
        </motion.div>
      )}

      {/* Filters */}
      <motion.div variants={itemVariants} className="flex flex-wrap items-center gap-3">
        {/* View mode (admin only) */}
        {isAdmin && (
          <div className="flex items-center gap-1 rounded-lg border border-border bg-card p-1">
            {[
              { id: 'all' as const, label: t('reports.allReports') },
              { id: 'assigned' as const, label: t('reports.assignedToMe') },
              { id: 'submitted' as const, label: t('reports.submittedByMe') },
              { id: 'archive' as const, label: tr('الأرشيف', 'Archive') },
            ].map((mode) => (
              <button
                key={mode.id}
                onClick={() => setViewMode(mode.id)}
                className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
                  viewMode === mode.id
                    ? 'bg-sky-700 text-white dark:bg-white/10 dark:border dark:border-border dark:text-foreground'
                    : 'text-muted-foreground hover:bg-muted'
                }`}
              >
                {mode.label}
              </button>
            ))}
          </div>
        )}

        {/* Teacher: switch between the normal list and his own archive */}
        {!isAdmin && role === 'teacher' && (
          <div className="flex items-center gap-1 rounded-lg border border-border bg-card p-1">
            {[
              { id: 'submitted' as const, label: tr('الشكاوى', 'Complaints') },
              { id: 'archive' as const, label: tr('الأرشيف', 'Archive') },
            ].map((mode) => (
              <button
                key={mode.id}
                onClick={() => setViewMode(mode.id)}
                className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
                  viewMode === mode.id ? 'bg-sky-700 text-white dark:bg-white/10 dark:border dark:border-border dark:text-foreground' : 'text-muted-foreground hover:bg-muted'
                }`}
              >
                {mode.label}
              </button>
            ))}
          </div>
        )}

        {/* Status filter — forwarded option only for staff */}
        <div className="flex items-center gap-1 rounded-lg border border-border bg-card p-1 overflow-x-auto max-w-full">
          {statusFilterOptions.map((s) => (
            <button
              key={s.id}
              onClick={() => setStatusFilter(s.id)}
              className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                statusFilter === s.id
                  ? 'bg-sky-700 text-white dark:bg-white/10 dark:border dark:border-border dark:text-foreground'
                  : 'text-muted-foreground hover:bg-muted'
              }`}
            >
              {s.label}
            </button>
          ))}
        </div>

        {/* Search by report number */}
        <div className="flex items-center gap-2 rounded-lg border border-border bg-card p-1.5 flex-1 min-w-[200px] max-w-xs">
          <Search className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
          <input
            type="text"
            value={searchReportNumber}
            onChange={(e) => setSearchReportNumber(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') handleSearchByNumber(); }}
            placeholder={t('reports.searchPlaceholder')}
            className="flex-1 bg-transparent text-xs outline-none placeholder:text-muted-foreground min-w-0"
          />
          {searchReportNumber && (
            <button
              onClick={clearSearch}
              className="text-muted-foreground hover:text-foreground text-xs shrink-0"
            >
              ✕
            </button>
          )}
          <button
            onClick={handleSearchByNumber}
            disabled={searching}
            className="shrink-0 px-2 py-1 rounded-md bg-sky-700 text-white text-xs font-medium hover:bg-sky-800 disabled:opacity-50 transition-colors dark:bg-white/10 dark:border dark:border-border dark:text-foreground"
          >
            {searching ? <Loader2 className="h-3 w-3 animate-spin" /> : t('reports.search')}
          </button>
        </div>
      </motion.div>

      {/* Reports list */}
      {loading ? (
        <div className="flex items-center justify-center py-16">
          <MascotLoader kind="ai" size={96} />
        </div>
      ) : reports.length === 0 ? (
        <motion.div variants={itemVariants} className="text-center py-8">
          <ShieldAlert className="h-10 w-10 mx-auto text-muted-foreground/30" />
          <p className="mt-4 text-muted-foreground">{t('reports.noReports')}</p>
        </motion.div>
      ) : (
        <div className="space-y-2">
          {reports.map((report) => (
            <motion.button
              key={report.id}
              variants={itemVariants}
              onClick={() => fetchReportDetail(report.id)}
              className={`w-full text-start rounded-xl border p-3 transition-all hover:shadow-md ${
                selectedReport?.id === report.id
                  ? 'border-sky-300 dark:border-border bg-sky-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm'
                  : 'border-border bg-card hover:border-sky-200 dark:hover:border-sky-900/60'
              }`}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 mb-1.5">
                    <StatusBadge status={report.status} t={t} />
                    {(report.reopen_count ?? 0) > 0 && (
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-violet-100 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-violet-700 dark:text-foreground border border-violet-200 dark:border-border">
                        <RotateCcw className="h-2.5 w-2.5" />
                        {t('reports.reopened')}
                      </span>
                    )}
                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-mono font-medium bg-sky-100 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-sky-700 dark:text-foreground">
                      <Hash className="h-2.5 w-2.5" />
                      {report.report_number}
                    </span>
                    {report.target_type !== 'user' && <span className="text-xs text-muted-foreground">{getTargetTypeLabel(report.target_type, t)}</span>}
                    {(report.reporter_count ?? 0) > 1 && isStaff && (
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-rose-100 dark:bg-rose-500/15 text-rose-600 dark:text-rose-300">
                        <Users className="h-3 w-3" />
                        {report.reporter_count} {t('reports.reporterCountBadge')}
                      </span>
                    )}
                  </div>
                  <p className="text-sm font-medium text-foreground truncate">{getReasonLabel(report.reason, t)}</p>
                  {report.description && (
                    <p className="text-xs text-muted-foreground mt-1 line-clamp-2">{report.description}</p>
                  )}
                  <div className="flex items-center gap-3 mt-2 text-xs text-muted-foreground">
                    <span>{t('reports.reporter')}: {report.reporter ? <UserLink userId={report.reporter.id} name={report.reporter.name || t('reports.unknown')} /> : t('reports.unknown')}</span>
                    {report.target_user && (
                      <span className="flex items-center gap-1"><span className="font-bold text-rose-600 dark:text-rose-300">{t('reports.against')}</span> <UserLink userId={report.target_user.id} name={report.target_user.name} /></span>
                    )}
                    {report.assigned_user && isStaff && (
                      <span>{t('reports.assignedTo')}: {report.assigned_user.name}</span>
                    )}
                    <span>{formatDate(report.created_at)}</span>
                  </div>
                </div>
                <ChevronLeft className="h-5 w-5 text-muted-foreground shrink-0" />
              </div>
            </motion.button>
          ))}
        </div>
      )}
    </motion.div>
  );

  // -------------------------------------------------------
  // Render: Target User Info Card
  // -------------------------------------------------------
  const openHistory = async (type: 'against' | 'filed', userId: string, userName: string) => {
    setHistoryView({ type, userName, loading: true, rows: [], hidden: 0 });
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) return;
      const res = await fetch(`/api/reports/user-history?user_id=${userId}&type=${type}`, {
        headers: { Authorization: `Bearer ${session.access_token}` },
      });
      const result = await res.json();
      if (result.success) {
        setHistoryView({ type, userName, loading: false, rows: result.data.rows || [], hidden: result.data.hidden_count || 0 });
      } else {
        setHistoryView(null);
        toast.error(result.error || tr('تعذر تحميل السجل', 'Could not load the history'));
      }
    } catch {
      setHistoryView(null);
      toast.error(tr('تعذر تحميل السجل', 'Could not load the history'));
    }
  };

  const renderHistoryModal = () => {
    if (!historyView) return null;
    const h = historyView;
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50" onClick={() => setHistoryView(null)}>
        <div className="bg-card rounded-2xl border border-border p-4 w-full max-w-lg mx-4 shadow-xl max-h-[80vh] flex flex-col" onClick={(e) => e.stopPropagation()}>
          <div className="flex items-center justify-between gap-2 mb-3">
            <h3 className="text-base font-bold text-foreground">
              {h.type === 'against'
                ? tr(`الشكاوى المقدمة ضد ${h.userName}`, `Complaints against ${h.userName}`)
                : tr(`الشكاوى التي قدمها ${h.userName}`, `Complaints filed by ${h.userName}`)}
            </h3>
            <button type="button" className="text-muted-foreground hover:text-foreground" onClick={() => setHistoryView(null)}>
              <XCircle className="h-5 w-5" />
            </button>
          </div>
          <div className="overflow-y-auto space-y-2">
            {h.loading ? (
              <p className="text-sm text-muted-foreground text-center py-6">{tr('جار التحميل...', 'Loading...')}</p>
            ) : h.rows.length === 0 ? (
              <p className="text-sm text-muted-foreground text-center py-6">{tr('لا توجد شكاوى', 'No complaints')}</p>
            ) : h.rows.map((r: any) => (
              <button
                key={r.id}
                type="button"
                disabled={!r.full}
                onClick={() => { setHistoryView(null); fetchReportDetail(r.id, true); }}
                className="w-full text-start rounded-xl border border-border p-3 hover:bg-muted/50 disabled:cursor-default disabled:hover:bg-transparent"
              >
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className="text-xs font-mono text-muted-foreground">{r.report_number}{r.archived ? ` · ${tr('مؤرشفة', 'Archived')}` : ''}</span>
                  <StatusBadge status={r.status} t={t} />
                </div>
                <div className="text-sm font-semibold text-foreground mt-1">{getReasonLabel(r.reason, t)}</div>
                <div className="text-xs text-muted-foreground mt-0.5">{formatDate(r.created_at)}</div>
                {r.full ? (
                  <div className="mt-1 space-y-0.5">
                    {h.type === 'against' && r.reporter_name ? (
                      <div className="text-xs text-muted-foreground">{tr('الشاكي', 'Reporter')}: {r.reporter_name}</div>
                    ) : null}
                    {h.type === 'filed' && r.target_name ? (
                      <div className="text-xs text-muted-foreground">{tr('المشكو منه', 'Reported')}: {r.target_name}</div>
                    ) : null}
                    {r.description ? <div className="text-xs text-foreground line-clamp-2">{r.description}</div> : null}
                    <div className="mt-1.5 border-s-2 border-border ps-2 space-y-0.5">
                      <div className="text-[11px] font-semibold text-muted-foreground">{tr('الإجراءات المتخذة', 'Actions taken')}</div>
                      {(r.actions || []).length === 0 ? (
                        <div className="text-[11px] text-muted-foreground">{tr('لا توجد إجراءات بعد', 'No actions yet')}</div>
                      ) : (r.actions || []).map((a: any, i: number) => {
                        const labels: Record<string, [string, string]> = {
                          reply: ['رد', 'Reply'], forward: ['تحويل', 'Forwarded'], resolve: ['حل الشكوى', 'Resolved'],
                          dismiss: ['رفض الشكوى', 'Dismissed'], reopen: ['إعادة فتح', 'Reopened'], warn: ['تحذير', 'Warning'],
                          block: ['حظر', 'Block'], return: ['إرجاع', 'Returned'], objection: ['اعتراض', 'Objection'],
                          note: ['ملاحظة', 'Note'], assign: ['إسناد', 'Assigned'],
                        };
                        const l = labels[a.action];
                        return (
                          <div key={i} className="text-[11px] text-foreground">
                            <span className="font-semibold">{l ? tr(l[0], l[1]) : a.action}</span>
                            {a.by ? <span className="text-muted-foreground"> · {a.by}</span> : null}
                            <span className="text-muted-foreground"> · {formatDate(a.at)}</span>
                            {a.note ? <div className="text-muted-foreground line-clamp-1">{a.note}</div> : null}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ) : (
                  <div className="text-xs text-muted-foreground mt-1">{tr('ملخص فقط، التفاصيل لغير المعين', 'Summary only: details are limited to the assigned handler')}</div>
                )}
              </button>
            ))}
            {h.hidden > 0 ? (
              <p className="text-xs text-muted-foreground text-center">{tr(`${h.hidden} شكوى خارج نطاق صلاحياتك`, `${h.hidden} complaint(s) outside your scope`)}</p>
            ) : null}
          </div>
        </div>
      </div>
    );
  };

  const renderTargetUserInfo = () => {
    const report = selectedReport;
    if (!report?.target_user) return null;
    // The accused sees no card about themselves.
    if (report.target_user.id === profile.id) return null;

    const tu = report.target_user;
    const reporterCount = report.reporter_count || 1;

    return (
      <div className="rounded-xl border border-rose-200 dark:border-rose-500/30 bg-rose-50/50 dark:bg-rose-500/15 p-3">
        <div className="flex items-center gap-2 flex-wrap">
          <Flag className="h-3.5 w-3.5 text-rose-500 shrink-0" />
          <span className="text-xs font-semibold text-muted-foreground">{t('reports.accused')}:</span>
          <UserAvatar name={tu.name} avatarUrl={tu.avatar_url} size="sm" />
          <span className="text-sm font-semibold text-foreground">
            <UserLink userId={tu.id} name={formatNameWithTitle(tu.name, tu.role, tu.title_id, tu.gender, t)} /> <RoleBadge role={tu.role} t={t} />
          </span>
          <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
            <Mail className="h-3 w-3" />
            {tu.email}
          </span>
        </div>
        {isStaff ? (
          <div className="flex flex-wrap items-center gap-1.5 mt-2 text-xs">
            <button type="button" onClick={() => openHistory('against', tu.id, tu.name)} className="inline-flex items-center gap-1 rounded-full bg-background/80 px-2 py-0.5 text-rose-600 dark:text-rose-300 underline-offset-2 hover:underline">
              <BarChart3 className="h-3 w-3" />
              <b>{targetUserStats?.total_against ?? tu.report_count ?? 0}</b>
              <span className="text-muted-foreground">{t('reports.complaintCount')}</span>
            </button>
            <span className="inline-flex items-center gap-1 rounded-full bg-background/80 px-2 py-0.5 text-amber-600 dark:text-foreground">
              <Users className="h-3 w-3" />
              <b>{targetUserStats?.total_reporters ?? reporterCount}</b>
              <span className="text-muted-foreground">{t('reports.reporterCountBadge')}</span>
            </span>
            <button type="button" onClick={() => openHistory('filed', tu.id, tu.name)} className="inline-flex items-center gap-1 rounded-full bg-background/80 px-2 py-0.5 text-sky-600 dark:text-foreground underline-offset-2 hover:underline">
              <Flag className="h-3 w-3" />
              <b>{targetUserStats?.total_filed ?? 0}</b>
              <span className="text-muted-foreground">{t('reports.filedReports')}</span>
            </button>
          </div>
        ) : null}
      </div>
    );
  };

  // -------------------------------------------------------
  // Render: Target Content (reported comment/message)
  // -------------------------------------------------------
  const renderTargetContent = () => {
    const report = selectedReport;
    if (!report?.target_content) return null;

    return (
      <div className="rounded-xl border border-amber-200 dark:border-amber-500/30 bg-amber-50/50 dark:bg-amber-500/15 p-3">
        <div className="flex items-center gap-2 mb-1.5">
          <FileText className="h-4 w-4 text-amber-500" />
          <h4 className="text-sm font-semibold text-foreground">
            {t('reports.accusedContent', { type: getTargetTypeLabel(report.target_type, t) })}
          </h4>
        </div>
        <p className="text-sm text-foreground whitespace-pre-wrap bg-background/60 dark:bg-background/40 rounded-lg p-3 border border-border">
          {report.target_content}
        </p>
      </div>
    );
  };

  // -------------------------------------------------------
  // Render: Actions log (collapsible)
  // -------------------------------------------------------
  const renderActionsLog = () => {
    const report = selectedReport;
    if (!report) return null;

    // The action log lists actions and notes only. Private messages (including warnings and auto notices) live in the inbox.
    const allActions = [
      ...responses.filter(r => r.action !== 'message_reporter' && r.action !== 'message_reported').map(r => ({
        type: 'response' as const,
        date: r.created_at,
        data: r,
      })),
    ].sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());

    // Filter actions: messages only visible to the sender; students see limited actions
    const filteredActions = allActions.filter(item => {
      // What each role may see is decided by the server (GET /api/reports/[id]).
      return true;
    });

    if (filteredActions.length === 0) return null;

    return (
      <div className="rounded-xl border border-border bg-card p-3">
        <button
          onClick={() => setShowActionsLog(!showActionsLog)}
          className="flex items-center justify-between w-full text-start"
        >
          <div className="flex items-center gap-2">
            <Eye className="h-4 w-4 text-muted-foreground" />
            <h4 className="text-sm font-semibold text-foreground">{t('reports.actionLog')}</h4>
            <span className="text-xs text-muted-foreground">({filteredActions.length})</span>
          </div>
          {showActionsLog ? (
            <ChevronUp className="h-4 w-4 text-muted-foreground" />
          ) : (
            <ChevronDown className="h-4 w-4 text-muted-foreground" />
          )}
        </button>

        <AnimatePresence>
          {showActionsLog && (
            <motion.div
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: 'auto', opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={{ duration: 0.2 }}
              className="overflow-hidden"
            >
              <div className="space-y-2 mt-2 max-h-80 overflow-y-auto">
                {filteredActions.map((item) => {
                  if (item.type === 'response') {
                    const resp = item.data as ReportResponse;
                    const studentActionLabel = role === 'student'
                      ? (resp.action === 'forward' ? t('reports.forwardedToAdmin')
                        : resp.action === 'block' ? t('reports.userBlocked')
                        : resp.action === 'warn' ? t('reports.userWarned')
                        : resp.action === 'resolve' ? t('reports.status.resolved')
                        : resp.action === 'dismiss' ? t('reports.status.dismissed')
                        : getActionLabel(resp.action))
                      : getActionLabel(resp.action);
                    return (
                      <div
                        key={resp.id}
                        className="rounded-lg border border-border bg-background p-2.5"
                      >
                        <div className="flex items-center justify-between gap-2 mb-1">
                          <div className="flex items-center gap-2">
                            {resp.responder && <UserAvatar name={resp.responder.name} avatarUrl={resp.responder.avatar_url} size="sm" />}
                            <span className="text-sm font-medium">
                              {resp.responder ? <><UserLink userId={resp.responder.id} name={formatNameWithTitle(resp.responder.name, resp.responder.role, resp.responder.title_id, resp.responder.gender, t)} /> <RoleBadge role={resp.responder.role} t={t} /></> : t('common.user')}
                            </span>
                            {(() => {
                              const ar = resp.actor_role || resp.responder?.role;
                              const txt = ar === 'reporter' ? tr('الشاكي', 'Reporter')
                                : ar === 'reported' ? tr('المشكو منه', 'Reported person')
                                : ar === 'student' ? tr('طالب', 'Student')
                                : ar === 'teacher' ? tr('معلم', 'Teacher')
                                : ar === 'admin' ? tr('مشرف', 'Admin')
                                : ar === 'superadmin' ? tr('مدير', 'Super admin') : null;
                              return txt ? <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] text-muted-foreground">{txt}</span> : null;
                            })()}
                            <span className={`inline-flex items-center gap-1 text-xs font-medium ${getActionColor(resp.action)}`}>
                              {getActionIcon(resp.action)}
                              {studentActionLabel}
                            </span>
                          </div>
                          <span className="text-xs text-muted-foreground">{formatDate(resp.created_at)}</span>
                        </div>
                        {resp.content && (
                          <p className="text-sm text-foreground whitespace-pre-wrap mt-1 ms-10">{resp.content}</p>
                        )}
                        {resp.forwarded_to_user && (
                          <div className="flex items-center gap-2 mt-2 ms-10 text-xs text-amber-600 dark:text-foreground">
                            <ArrowRightLeft className="h-3.5 w-3.5" />
                            <span>{t('reports.forwardReport', { to: formatNameWithTitle(resp.forwarded_to_user.name, resp.forwarded_to_user.role, resp.forwarded_to_user.title_id, resp.forwarded_to_user.gender, t) })}</span>
                          </div>
                        )}
                      </div>
                    );
                  }
                  return null;
                })}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    );
  };

  // -------------------------------------------------------
  // Render: Report detail
  // -------------------------------------------------------
  const renderReportDetail = () => {
    if (!selectedReport) return null;
    const isActive = selectedReport.status === 'pending' || selectedReport.status === 'in_progress';
    const isAssignedToMe = selectedReport.assigned_to === profile.id;
    const isReporter = selectedReport.reporter_id === profile.id;
    const canTakeAction = isActive && (isAssignedToMe || isAdmin);
    // Reopen count display
    const isReopened = (selectedReport.reopen_count ?? 0) > 0;

    return (
      <motion.div
        initial={{ opacity: 0, x: 20 }}
        animate={{ opacity: 1, x: 0 }}
        exit={{ opacity: 0, x: -20 }}
        className="space-y-3 pb-28 md:pb-0"
      >
        {/* Back button */}
        <button
          onClick={() => { setSelectedReport(null); setResponses([]); setMessages([]); }}
          className="flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground transition-colors"
        >
          <ChevronLeft className="h-4 w-4 rotate-180" />
          {t('reports.backToList')}
        </button>

        {/* ─── Report Header Card ─── */}
        <div className="rounded-xl border border-border bg-card p-3 space-y-2">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-mono font-bold bg-sky-100 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-sky-700 dark:text-foreground">
              <Hash className="h-3 w-3" />
              {selectedReport.report_number}
            </span>
            <StatusBadge status={selectedReport.status} t={t} />
            {isReopened && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium bg-violet-100 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-violet-700 dark:text-foreground border border-violet-200 dark:border-border">
                <RotateCcw className="h-3 w-3" />
                {t('reports.reopened')}
              </span>
            )}
            {selectedReport.target_type !== 'user' && (
              <span className="text-xs text-muted-foreground bg-muted px-2 py-0.5 rounded-full">
                {getTargetTypeLabel(selectedReport.target_type, t)}
              </span>
            )}
            <span className="text-sm font-bold text-foreground">{getReasonLabel(selectedReport.reason, t)}</span>
            {isStaff && (selectedReport.reporter_count ?? 0) > 1 && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium bg-rose-100 dark:bg-rose-500/15 text-rose-600 dark:text-rose-300">
                <Users className="h-3 w-3" />
                {selectedReport.reporter_count} {t('reports.reporterCountBadge')}
              </span>
            )}
          </div>

          <div className="flex items-center gap-3 text-xs text-muted-foreground flex-wrap">
            {(selectedReport as any).accused_view ? null : selectedReport.reporter ? (
              <div className="flex items-center gap-1.5">
                <span className="text-muted-foreground">{t('reports.reporter')}:</span>
                <UserAvatar name={selectedReport.reporter.name} avatarUrl={selectedReport.reporter.avatar_url} size="sm" />
                <UserLink userId={selectedReport.reporter.id} name={formatNameWithTitle(selectedReport.reporter.name, selectedReport.reporter.role, selectedReport.reporter.title_id, selectedReport.reporter.gender, t)} />
                <RoleBadge role={selectedReport.reporter.role} t={t} />
              </div>
            ) : (
              <span>{t('reports.reporter')}: {t('reports.unknown')}</span>
            )}
            {selectedReport.target_user && (
              <>
                <span className="text-border">|</span>
                <div className="flex items-center gap-1.5">
                  <span className="font-bold text-rose-600 dark:text-rose-300">{t('reports.against')}</span>
                  <UserAvatar name={selectedReport.target_user.name} avatarUrl={selectedReport.target_user.avatar_url} size="sm" />
                  <UserLink userId={selectedReport.target_user.id} name={formatNameWithTitle(selectedReport.target_user.name, selectedReport.target_user.role, selectedReport.target_user.title_id, selectedReport.target_user.gender, t)} />
                  <RoleBadge role={selectedReport.target_user.role} t={t} />
                </div>
              </>
            )}
            <span className="text-border">|</span>
            {(selectedReport as any).accused_view ? null : selectedReport.assigned_user ? (
              <div className="flex items-center gap-1.5">
                <span className="text-muted-foreground">{t('reports.assignedTo')}:</span>
                <UserAvatar name={selectedReport.assigned_user.name} avatarUrl={selectedReport.assigned_user.avatar_url} size="sm" />
                <UserLink userId={selectedReport.assigned_user.id} name={formatNameWithTitle(selectedReport.assigned_user.name, selectedReport.assigned_user.role, selectedReport.assigned_user.title_id, selectedReport.assigned_user.gender, t)} />
                <RoleBadge role={selectedReport.assigned_user.role} t={t} />
              </div>
            ) : (
              <span>{t('reports.notAssigned')}</span>
            )}
            <span className="text-border">|</span>
            <span className="flex items-center gap-1">
              <Calendar className="h-3 w-3" />
              {formatDate(selectedReport.created_at)}
            </span>
          </div>

          {selectedReport.description && (
            <p className="text-xs text-muted-foreground whitespace-pre-wrap break-words bg-muted/50 rounded-lg p-2.5">{selectedReport.description}</p>
          )}

          {/* Report attachments */}
          {selectedReport.attachments && Array.isArray(selectedReport.attachments) && selectedReport.attachments.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {selectedReport.attachments.map((att: any, i: number) => (
                <a key={i} href={fileServeUrl(att.url)} target="_blank" rel="noopener noreferrer" className="block">
                  <div className="rounded-lg overflow-hidden border border-border h-16 w-16 hover:opacity-80 transition-opacity">
                    <img loading="lazy" decoding="async" src={fileServeUrl(att.url)} alt={att.name || `${t('common.preview')} ${i+1}`} className="h-full w-full object-cover" />
                  </div>
                </a>
              ))}
            </div>
          )}
        </div>

        {selectedReport.target_user?.id === profile.id && !isReporter && !isAssignedToMe && !isAdmin && (
          <div className="rounded-xl border border-border bg-muted/40 p-3 text-xs text-muted-foreground">
            <p className="font-medium text-foreground mb-1">
              {selectedReport.status === 'resolved' ? t('reports.accusedStatusResolved') : selectedReport.status === 'dismissed' ? t('reports.accusedStatusDismissed') : selectedReport.status === 'in_progress' ? t('reports.accusedStatusInProgress') : t('reports.accusedStatusPending')}
            </p>
            {messages.some((m: any) => m.message_type === 'warning') && <p className="mb-1 text-orange-700 dark:text-foreground">{t('reports.accusedWarned')}</p>}
            <p>{t('reports.accusedViewNote')}</p>
          </div>
        )}

        {(selectedReport as any).accused_view && (
          <div className="rounded-xl border border-fuchsia-200 dark:border-border bg-fuchsia-50/40 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm p-3 space-y-2">
            <p className="text-sm font-semibold text-foreground">{tr('اعتراض', 'Objection')}</p>
            {(selectedReport as any).has_objection ? (
              <p className="text-xs text-muted-foreground">{tr('قدّمت اعتراضا على هذه الشكوى وتم تسجيله في سجل الإجراءات. لا يمكن تقديم أكثر من اعتراض واحد.', 'You already filed an objection on this complaint and it is recorded in the activity log. Only one objection is allowed.')}</p>
            ) : (
              <>
                <p className="text-xs text-muted-foreground">{tr('يمكنك تقديم اعتراض واحد فقط على هذه الشكوى. سيظهر في سجل الإجراءات.', 'You can file only one objection on this complaint. It will appear in the activity log.')}</p>
                <textarea
                  value={objectionText}
                  onChange={(e) => setObjectionText(e.target.value)}
                  maxLength={2000}
                  rows={3}
                  placeholder={tr('اكتب اعتراضك هنا...', 'Write your objection here...')}
                  className="w-full rounded-lg border border-border bg-background p-2 text-sm"
                />
                <button
                  onClick={submitObjection}
                  disabled={objectionSending || objectionText.trim().length < 5}
                  className="px-4 py-2 rounded-lg bg-fuchsia-600 text-white text-sm font-medium hover:bg-fuchsia-700 disabled:opacity-50 dark:bg-white/10 dark:border dark:border-border dark:text-foreground"
                >
                  {objectionSending ? <Loader2 className="h-4 w-4 animate-spin" /> : tr('إرسال الاعتراض', 'Submit objection')}
                </button>
              </>
            )}
          </div>
        )}

        {/* Target User Info */}
        {renderTargetUserInfo()}

        {/* Target Content */}
        {renderTargetContent()}

        {/* Actions Log */}
        {renderActionsLog()}

        {/* ─── The reporter can add a note to the complaint (answers the handler or an objection) ─── */}
        {isReporter && !canTakeAction && isActive && (
          <div className="rounded-xl border border-border bg-card p-4 space-y-2">
            <h4 className="text-sm font-semibold text-foreground flex items-center gap-2">
              <MessageSquare className="h-4 w-4" />
              {tr('أضف ملحوظة أو رد على الشكوى', 'Add a note or reply on the complaint')}
            </h4>
            <textarea
              value={replyText}
              onChange={(e) => setReplyText(e.target.value)}
              placeholder={t('reports.replyPlaceholder')}
              rows={3}
              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm resize-none focus:outline-none focus:ring-2 focus:ring-sky-500"
            />
            <button
              onClick={() => handleAction('reply')}
              disabled={submitting || !replyText.trim()}
              className="flex items-center gap-2 px-4 py-2 rounded-lg bg-sky-700 text-white text-sm font-medium hover:bg-sky-800 disabled:opacity-50 transition-colors dark:bg-white/10 dark:border dark:border-border dark:text-foreground"
            >
              <Send className="h-4 w-4" />
              {t('reports.reply')}
            </button>
          </div>
        )}

        {/* ─── Action Panel (only for staff who can take action) ─── */}
        {canTakeAction && (
          <div className="rounded-xl border border-border bg-card p-4 space-y-4">
            <h4 className="text-sm font-semibold text-foreground flex items-center gap-2">
              <MessageSquare className="h-4 w-4" />
              {t('reports.actions')}
            </h4>

            {/* ── Section 1: Reply ── */}
            <div className="space-y-2">
              <textarea
                value={replyText}
                onChange={(e) => setReplyText(e.target.value)}
                placeholder={t('reports.replyPlaceholder')}
                rows={3}
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm resize-none focus:outline-none focus:ring-2 focus:ring-sky-500"
              />
              <div className="flex flex-wrap gap-2">
                <button
                  onClick={() => handleAction('reply')}
                  disabled={submitting || !replyText.trim()}
                  className="flex items-center gap-2 px-4 py-2 rounded-lg bg-sky-700 text-white text-sm font-medium hover:bg-sky-800 disabled:opacity-50 transition-colors dark:bg-white/10 dark:border dark:border-border dark:text-foreground"
                >
                  <Send className="h-4 w-4" />
                  {t('reports.reply')}
                </button>
              </div>
            </div>

            {/* ── Section 2: Terminal Actions (Resolve / Dismiss) ── */}
            <div className="flex flex-wrap gap-2 pt-3 border-t border-border">
              <button
                onClick={() => handleAction('resolve')}
                disabled={submitting}
                className="flex items-center gap-2 px-4 py-2 rounded-lg bg-teal-600 text-white text-sm font-medium hover:bg-teal-700 disabled:opacity-50 transition-colors dark:bg-white/10 dark:border dark:border-border dark:text-foreground"
              >
                <CheckCircle2 className="h-4 w-4" />
                {t('reports.resolve')}
              </button>
              <button
                onClick={() => handleAction('dismiss')}
                disabled={submitting}
                className="flex items-center gap-2 px-4 py-2 rounded-lg bg-gray-500 text-white text-sm font-medium hover:bg-gray-600 disabled:opacity-50 transition-colors"
              >
                <XCircle className="h-4 w-4" />
                {t('reports.dismiss')}
              </button>
            </div>

            {/* ── Section 3: Disciplinary (Warn / Block) — only for staff ── */}
            {isStaff && (
              <div className="flex flex-wrap gap-2 pt-3 border-t border-border">
                <button
                  onClick={() => handleAction('warn')}
                  disabled={submitting}
                  className="flex items-center gap-2 px-4 py-2 rounded-lg bg-orange-500 text-white text-sm font-medium hover:bg-orange-600 disabled:opacity-50 transition-colors dark:bg-white/10 dark:border dark:border-border dark:text-foreground"
                >
                  <AlertTriangle className="h-4 w-4" />
                  {t('reports.warn')}
                </button>
                {isAdmin && (
                  <button
                    onClick={() => setBanModalOpen(true)}
                    disabled={submitting}
                    className="flex items-center gap-2 px-4 py-2 rounded-lg bg-red-700 text-white text-sm font-medium hover:bg-red-800 disabled:opacity-50 transition-colors dark:bg-rose-500/20 dark:backdrop-blur-md dark:border dark:border-rose-500/30 dark:text-rose-300"
                  >
                    <Ban className="h-4 w-4" />
                    {t('reports.blockUser')}
                  </button>
                )}
              </div>
            )}

            {/* ── Section 4: Forward — only for staff, disabled if already forwarded ── */}
            {isStaff && availableForwardUsers.length > 0 && (
              <div className="space-y-2 pt-3 border-t border-border">
                <label className="text-xs font-medium text-muted-foreground">
                  {t('reports.forwardReport', { to: role === 'teacher' ? t('roles.admin') : isStaff ? t('reports.actionLog') : '' })}
                </label>
                <div className="flex items-center gap-2">
                  <select
                    value={forwardToId}
                    onChange={(e) => setForwardToId(e.target.value)}
                    className="flex-1 rounded-lg border border-border bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-sky-500"
                  >
                    <option value="">{t('reports.selectUser')}</option>
                    {availableForwardUsers.map((u) => (
                      <option key={u.id} value={u.id}>{u.name} ({getRoleLabel(u.role)})</option>
                    ))}
                  </select>
                  <button
                    onClick={() => setConfirmAction('forward')}
                    disabled={submitting || !forwardToId}
                    className="flex items-center gap-2 px-4 py-2 rounded-lg bg-amber-600 text-white text-sm font-medium hover:bg-amber-700 disabled:opacity-50 transition-colors whitespace-nowrap dark:bg-white/10 dark:border dark:border-border dark:text-foreground"
                  >
                    <ArrowRightLeft className="h-4 w-4" />
                    {t('reports.forward')}
                  </button>
                </div>
              </div>
            )}

            {/* ── Section 5: Communication (Message Reporter / Reported) ── */}
            <div className="space-y-3 pt-3 border-t border-border">
              {/* Send message to reporter */}
              <div className="space-y-2">
                <button
                  onClick={() => { setShowMessageReporter(!showMessageReporter); setShowMessageReported(false); }}
                  className="flex items-center gap-2 text-sm font-medium text-sky-700 dark:text-foreground hover:underline"
                >
                  <Mail className="h-4 w-4" />
                  {t('reports.sendMessageReporter')}
                </button>
                <AnimatePresence>
                  {showMessageReporter && (
                    <motion.div
                      initial={{ height: 0, opacity: 0 }}
                      animate={{ height: 'auto', opacity: 1 }}
                      exit={{ height: 0, opacity: 0 }}
                      className="overflow-hidden"
                    >
                      <div className="space-y-2 pt-2">
                        <textarea
                          value={messageToReporter}
                          onChange={(e) => setMessageToReporter(e.target.value)}
                          placeholder={t('reports.reporterMessagePlaceholder')}
                          rows={3}
                          className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm resize-none focus:outline-none focus:ring-2 focus:ring-sky-500"
                        />
                        <button
                          onClick={() => handleAction('message_reporter')}
                          disabled={submitting || !messageToReporter.trim()}
                          className="flex items-center gap-2 px-4 py-2 rounded-lg bg-sky-700 text-white text-sm font-medium hover:bg-sky-800 disabled:opacity-50 transition-colors dark:bg-white/10 dark:border dark:border-border dark:text-foreground"
                        >
                          {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                          {t('reports.sendToReporter')}
                        </button>
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>

              {/* Send message to reported user */}
              <div className="space-y-2">
                <button
                  onClick={() => { setShowMessageReported(!showMessageReported); setShowMessageReporter(false); }}
                  className="flex items-center gap-2 text-sm font-medium text-rose-700 dark:text-rose-300 hover:underline"
                >
                  <Bell className="h-4 w-4" />
                  {t('reports.sendMessageAccused')}
                </button>
                <AnimatePresence>
                  {showMessageReported && (
                    <motion.div
                      initial={{ height: 0, opacity: 0 }}
                      animate={{ height: 'auto', opacity: 1 }}
                      exit={{ height: 0, opacity: 0 }}
                      className="overflow-hidden"
                    >
                      <div className="space-y-2 pt-2">
                        <div className="rounded-lg bg-muted/50 border border-border p-3 text-xs text-muted-foreground space-y-1">
                          <p>{t('reports.accusedMessageNotice')}</p>
                          <p>• {t('reports.reportType')}: {getReasonLabel(selectedReport.reason, t)}</p>
                          {selectedReport.target_type !== 'user' && <p>• {t('reports.contentType')}: {getTargetTypeLabel(selectedReport.target_type, t)}</p>}
                          {selectedReport.target_content && (
                            <p>• {t('reports.accusedContentLabel')}: {selectedReport.target_content.substring(0, 80)}...</p>
                          )}
                          <p>• {t('reports.reportDate')}: {formatDate(selectedReport.created_at)}</p>
                          <p>• {t('reports.actionsTaken')}: {responses.filter(r => ['block', 'warn', 'resolve'].includes(r.action)).map(r => getActionLabel(r.action)).join(t('common.listSeparator')) || t('reports.none')}</p>
                        </div>
                        <textarea
                          value={messageToReported}
                          onChange={(e) => setMessageToReported(e.target.value)}
                          placeholder={t('reports.accusedMessagePlaceholder')}
                          rows={3}
                          className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm resize-none focus:outline-none focus:ring-2 focus:ring-sky-500"
                        />
                        <button
                          onClick={() => handleAction('message_reported')}
                          disabled={submitting || !messageToReported.trim()}
                          className="flex items-center gap-2 px-4 py-2 rounded-lg bg-rose-700 text-white text-sm font-medium hover:bg-rose-800 disabled:opacity-50 transition-colors dark:bg-rose-500/20 dark:backdrop-blur-md dark:border dark:border-rose-500/30 dark:text-rose-300"
                        >
                          {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                          {t('reports.sendToAccused')}
                        </button>
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            </div>

            {/* ── Section 6: Return to teacher — only for admin, only if forwarded ── */}
            {isAdmin && responses.some(r => r.action === 'forward') && (
              <div className="pt-3 border-t border-border">
                <button
                  onClick={() => setConfirmAction('return')}
                  disabled={submitting}
                  className="flex items-center gap-2 px-4 py-2 rounded-lg bg-violet-600 text-white text-sm font-medium hover:bg-violet-700 disabled:opacity-50 transition-colors dark:bg-white/10 dark:border dark:border-border dark:text-foreground"
                >
                  <RotateCcw className="h-4 w-4" />
                  {t('reports.returnToTeacher')}
                </button>
              </div>
            )}
          </div>
        )}

        {/* Reporter can reopen */}
        {selectedReport.status === 'resolved' && isReporter && (
          <button
            onClick={() => handleAction('reopen')}
            disabled={submitting}
            className="flex items-center gap-2 px-4 py-2 rounded-lg bg-rose-600 text-white text-sm font-medium hover:bg-rose-700 disabled:opacity-50 transition-colors dark:bg-rose-500/20 dark:backdrop-blur-md dark:border dark:border-rose-500/30 dark:text-rose-300"
          >
            <RotateCcw className="h-4 w-4" />
            {t('reports.reopenReport')}
          </button>
        )}

        {/* Manual archive / restore (supervisor or superadmin) */}
        {(isAdmin || (role === 'teacher' && isAssignedToMe)) && (selectedReport as any).archived_at && (
          <div className="pt-2">
            <button
              onClick={() => handleArchiveAction(selectedReport.id, 'restore')}
              disabled={submitting}
              className="flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-600 text-white text-sm font-medium hover:bg-emerald-700 disabled:opacity-50 transition-colors dark:bg-white/10 dark:border dark:border-border dark:text-foreground"
            >
              <RotateCcw className="h-4 w-4" />
              {tr('استعادة من الأرشيف', 'Restore from archive')}
            </button>
          </div>
        )}
        {(isAdmin || (role === 'teacher' && isAssignedToMe)) && !(selectedReport as any).archived_at && (selectedReport.status === 'resolved' || selectedReport.status === 'dismissed') && (
          <div className="pt-2">
            <button
              onClick={() => handleArchiveAction(selectedReport.id, 'archive')}
              disabled={submitting}
              className="flex items-center gap-2 px-4 py-2 rounded-lg bg-slate-600 text-white text-sm font-medium hover:bg-slate-700 disabled:opacity-50 transition-colors"
            >
              <Archive className="h-4 w-4" />
              {tr('أرشفة الشكوى', 'Archive complaint')}
            </button>
          </div>
        )}

        {/* Delete is manual and only from the archive */}
        {(isAdmin || (role === 'teacher' && isAssignedToMe)) && (selectedReport as any).archived_at && (
          <div className="pt-2">
            <button
              onClick={() => setConfirmDeleteId(selectedReport.id)}
              disabled={submitting}
              className="flex items-center gap-2 px-4 py-2 rounded-lg text-rose-600 border border-rose-200 dark:border-rose-500/30 text-sm font-medium hover:bg-rose-50 dark:hover:bg-rose-900/20 disabled:opacity-50 transition-colors dark:text-rose-300"
            >
              {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
              {t('reports.deleteReport')}
            </button>
          </div>
        )}
      </motion.div>
    );
  };

  // -------------------------------------------------------
  // Handle ban confirm
  // -------------------------------------------------------
  const handleBanConfirm = async () => {
    if (!selectedReport) return;
    const targetUser = selectedReport.target_user;
    if (!targetUser) {
      toast.error(t('reports.targetNotFound'));
      return;
    }

    if (banDuration === 'custom') {
      const when = banCustomDate ? new Date(banCustomDate) : null;
      if (!when || isNaN(when.getTime()) || when.getTime() <= Date.now()) {
        toast.error(tr('اختر تاريخ ووقت انتهاء الحظر في المستقبل', 'Pick a ban end date and time in the future'));
        return;
      }
    }

    setSubmitting(true);
    setBanModalOpen(false);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) return;

      let banUntil: string | null = null;
      if (banDuration === '1day') {
        banUntil = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
      } else if (banDuration === '1week') {
        banUntil = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
      } else if (banDuration === '1month') {
        banUntil = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
      } else if (banDuration === 'custom' && banCustomDate) {
        banUntil = new Date(banCustomDate).toISOString();
      }

      const banRes = await fetch('/api/admin/ban-user', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${session.access_token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          userId: targetUser.id,
          reason: banReason || t('reports.banDueToReport'),
          banUntil,
          bannedBy: profile.id,
        }),
      });
      const banResult = await banRes.json();

      if (banResult.success) {
        const blockBody: Record<string, unknown> = { action: 'block', content: t('reports.blockUser') };
        await fetch(`/api/reports/${selectedReport.id}`, {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${session.access_token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(blockBody),
        });
        toast.success(t('reports.banUserSuccess'));
        setBanDuration('permanent');
        setBanCustomDate('');
        setBanReason('');
        fetchReportDetail(selectedReport.id, false);
        fetchReports();
        fetchReportsCount();
      } else {
        toast.error(banResult.error || t('reports.banUserFailed'));
      }
    } catch {
      toast.error(t('reports.banError'));
    } finally {
      setSubmitting(false);
    }
  };

  // -------------------------------------------------------
  // Render: Inbox tab — proper message cards
  // -------------------------------------------------------
  const renderInbox = () => (
    <motion.div variants={containerVariants} initial="hidden" animate="visible" className="space-y-4">
      <motion.div variants={itemVariants}>
        <h2 className="text-base font-bold text-foreground">{t('reports.inboxTitle')}</h2>
      </motion.div>

      <div className="flex items-center gap-2 flex-wrap">
        {([['new', tr('الجديدة', 'New'), inboxMessages.filter((m: any) => !m.replied).length], ['replied', tr('تم الرد عليها', 'Replied'), inboxMessages.filter((m: any) => m.replied).length], ['all', tr('الكل', 'All'), inboxMessages.length]] as const).map(([k, label, n]) => (
          <button
            key={k}
            onClick={() => setInboxFilter(k)}
            className={`px-3 py-1.5 rounded-full text-xs font-medium border transition-colors ${inboxFilter === k ? 'bg-sky-600 text-white border-sky-600 dark:bg-white/10 dark:border dark:border-border dark:text-foreground' : 'bg-card text-muted-foreground border-border hover:text-foreground'}`}
          >
            {label} ({n})
          </button>
        ))}
      </div>

      {loadingInbox ? (
        <div className="flex items-center justify-center py-16">
          <MascotLoader kind="ai" size={96} />
        </div>
      ) : inboxMessages.length === 0 ? (
        <motion.div variants={itemVariants} className="text-center py-8">
          <Inbox className="h-10 w-10 mx-auto text-muted-foreground/30" />
          <p className="mt-4 text-muted-foreground">{t('reports.noInboxMessages')}</p>
        </motion.div>
      ) : (
        <div className="space-y-3 max-h-[70vh] overflow-y-auto">
          {inboxMessages.filter((m: any) => inboxFilter === 'all' || (inboxFilter === 'replied' ? m.replied : !m.replied)).length === 0 && (
            <p className="text-sm text-muted-foreground text-center py-8">{inboxFilter === 'replied' ? tr('لا توجد رسائل تم الرد عليها', 'No replied messages') : tr('لا توجد رسائل جديدة', 'No new messages')}</p>
          )}
          {inboxMessages.filter((m: any) => inboxFilter === 'all' || (inboxFilter === 'replied' ? m.replied : !m.replied)).map((msg: any) => {
            const isWarning = msg.message_type === 'warning';
            return (
            <motion.div
              key={msg.id}
              variants={itemVariants}
              className={`rounded-xl border p-3 hover:shadow-sm transition-shadow ${
                isWarning
                  ? 'border-orange-300 dark:border-amber-500/30 bg-orange-50 dark:bg-amber-500/15'
                  : 'border-border bg-card'
              }`}
            >
              {/* Message header with sender info */}
              <div className="flex items-start gap-3">
                <div className="shrink-0">
                  {isWarning ? (
                    <div className="h-8 w-8 rounded-full bg-orange-200 dark:bg-white/15 dark:border dark:border-border flex items-center justify-center">
                      <AlertTriangle className="h-5 w-5 text-orange-600 dark:text-foreground" />
                    </div>
                  ) : msg.sender ? (
                    <UserAvatar name={msg.sender.name} avatarUrl={msg.sender.avatar_url} size="sm" />
                  ) : (
                    <div className="h-8 w-8 rounded-full bg-muted flex items-center justify-center">
                      <User className="h-5 w-5 text-muted-foreground" />
                    </div>
                  )}
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-sm font-semibold text-foreground">
                      {isWarning ? (
                        t('reports.officialWarning')
                      ) : msg.is_auto ? (
                        tr('إشعار تلقائي من المنصة (موجه إليك)', 'Automatic platform notice (addressed to you)')
                      ) : msg.sender ? (
                        <UserLink userId={msg.sender.id} name={formatNameWithTitle(msg.sender.name, msg.sender.role, msg.sender.title_id, msg.sender.gender, t)} />
                      ) : t('common.user')}
                    </span>
                    <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium ${
                      isWarning
                        ? 'bg-orange-200 dark:bg-amber-500/15 text-orange-700 dark:text-foreground'
                        : msg.recipient_role === 'reporter'
                          ? 'bg-sky-100 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-sky-700 dark:text-foreground'
                          : msg.recipient_role === 'reported'
                            ? 'bg-rose-100 dark:bg-rose-500/15 text-rose-700 dark:text-rose-300'
                            : 'bg-amber-100 dark:bg-amber-500/15 text-amber-700 dark:text-foreground'
                    }`}>
                      {isWarning ? (
                        <><AlertTriangle className="h-3 w-3" /> {t('reports.warn')}</>
                      ) : msg.recipient_role === 'reporter' ? (
                        <><Mail className="h-3 w-3" /> {t('reports.regardingYourComplaint')}</>
                      ) : msg.recipient_role === 'reported' ? (
                        <><Flag className="h-3 w-3" /> {t('reports.regardingComplaintAgainstYou')}</>
                      ) : (
                        <><ShieldAlert className="h-3 w-3" /> {t('reports.regardingComplaintReturned')}</>
                      )}
                    </span>
                    
                  </div>
                  <span className="text-xs text-muted-foreground flex items-center gap-1 mt-0.5">
                    <Clock className="h-3 w-3" />
                    {formatDate(msg.created_at)}
                  </span>
                  {msg.replied && (
                    <span className="inline-flex items-center gap-1 mt-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-emerald-100 dark:bg-emerald-500/15 text-emerald-700 dark:text-foreground">
                      {tr('تم الرد', 'Replied')}
                    </span>
                  )}
                  {msg.recipient_role === 'handler' && msg.from_party !== 'staff' && (
                    <span className="inline-flex items-center gap-1 mt-1 ms-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-violet-100 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-violet-700 dark:text-foreground">
                      {msg.from_party === 'reporter' ? tr('محادثة المبلغ', "Reporter's thread") : tr('محادثة المشكو منه', "Reported person's thread")}
                    </span>
                  )}
                </div>
              </div>

              {/* Report info (reporter, reported user, report number) */}
              {msg.report && (
                <div className="mt-1.5 ms-11 bg-muted/50 rounded-md px-2 py-1 flex items-center gap-3 flex-wrap text-xs">
                  <span className="inline-flex items-center gap-1 font-mono font-medium bg-sky-100 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-sky-700 dark:text-foreground px-1.5 py-0.5 rounded-full text-[10px]">
                    <Hash className="h-2.5 w-2.5" />
                    {msg.report.report_number}
                  </span>
                  {msg.report.reporter?.name && (
                    <span className="text-muted-foreground">
                      {t('reports.reporter')}: <span className="text-foreground font-medium">{msg.report.reporter.name}</span>
                    </span>
                  )}
                  {msg.report.target_user?.name && (
                    <span className="text-muted-foreground">
                      {t('reports.against')}: <span className="text-rose-600 dark:text-rose-300 font-medium">{msg.report.target_user.name}</span>
                    </span>
                  )}
                </div>
              )}

              {/* Message body */}
              <div className="mt-2 ms-11">
                {isWarning ? (
                  // Structured warning details
                  <div className="text-xs rounded-lg p-2 border text-orange-800 dark:text-foreground bg-orange-100/60 dark:bg-amber-500/15 border-orange-300/50 dark:border-amber-500/30/50 space-y-1.5">
                    {msg.content.split('\n').map((line: string, i: number) => {
                      if (line.startsWith('⚠️')) return <p key={i} className="font-bold text-base">{line}</p>;
                      const colonIdx = line.indexOf(':');
                      if (colonIdx > 0 && colonIdx < 20) {
                        const label = line.substring(0, colonIdx + 1);
                        const value = line.substring(colonIdx + 1);
                        return <p key={i}><span className="font-medium">{label}</span>{value}</p>;
                      }
                      return <p key={i}>{line}</p>;
                    })}
                  </div>
                ) : (
                  <p className="text-sm whitespace-pre-wrap leading-relaxed rounded-lg p-2 border text-foreground bg-muted/30 border-border/50">
                    {msg.content}
                  </p>
                )}
              </div>

              {/* Attachments */}
              {msg.attachments && Array.isArray(msg.attachments) && msg.attachments.length > 0 && (
                <div className="mt-2 ms-13 flex flex-wrap gap-2">
                  {msg.attachments.map((att: any, i: number) => (
                    <a key={i} href={fileServeUrl(att.url)} target="_blank" rel="noopener noreferrer" className="block">
                      <div className="rounded-lg overflow-hidden border border-border h-16 w-16 hover:opacity-80 transition-opacity">
                        <img loading="lazy" decoding="async" src={fileServeUrl(att.url)} alt={att.name || `${t('common.preview')} ${i+1}`} className="h-full w-full object-cover" />
                      </div>
                    </a>
                  ))}
                </div>
              )}

              {/* Replies in this thread, compact, directly under the original message */}
              {Array.isArray(msg.replies) && msg.replies.length > 0 && (
                <div className="mt-2 ms-11 space-y-1.5 border-s-2 border-sky-200 dark:border-border ps-3">
                  {msg.replies.map((rp: any) => (
                    <div key={rp.id} className={`rounded-lg px-2.5 py-1.5 text-xs ${rp.mine ? 'bg-sky-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-foreground' : 'bg-muted/40 text-foreground'}`}>
                      <div className="flex items-center gap-2 text-[10px] text-muted-foreground mb-0.5">
                        <span className="font-semibold">{rp.mine ? tr('ردك', 'Your reply') : tr('رد', 'Reply')}</span>
                        <span>{formatDate(rp.created_at)}</span>
                      </div>
                      <p className="whitespace-pre-wrap leading-relaxed">{rp.content}</p>
                      {Array.isArray(rp.attachments) && rp.attachments.length > 0 && (
                        <div className="mt-1 flex flex-wrap gap-1.5">
                          {rp.attachments.map((att: any, i: number) => (
                            <a key={i} href={fileServeUrl(att.url)} target="_blank" rel="noopener noreferrer" className="block h-10 w-10 rounded overflow-hidden border border-border">
                              <img loading="lazy" decoding="async" src={fileServeUrl(att.url)} alt="" className="h-full w-full object-cover" />
                            </a>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {/* Actions: Reply button */}
              <div className="mt-2 ms-13 flex items-center gap-2">
                {msg.report_id && msg.recipient_type === 'reporter' && msg.message_type !== 'auto' && (
                  <button
                    onClick={() => fetchReportDetail(msg.report_id)}
                    className="text-xs text-sky-700 dark:text-foreground hover:underline flex items-center gap-1"
                  >
                    <ShieldAlert className="h-3 w-3" />
                    {t('reports.viewRelatedReport')}
                  </button>
                )}
                {(
                  <button
                    onClick={() => {
                      if (replyingTo === msg.id) {
                        setReplyingTo(null);
                        setReplyContent('');
                        setReplyAttachments([]);
                      } else {
                        setReplyingTo(msg.id);
                        setReplyContent('');
                        setReplyAttachments([]);
                      }
                    }}
                    className="text-xs text-muted-foreground hover:text-foreground flex items-center gap-1 transition-colors"
                  >
                    <MessageSquare className="h-3 w-3" />
                    {t('reports.reply')}
                  </button>
                )}
              </div>

              {/* Reply input */}
              {replyingTo === msg.id && (
                <div className="mt-3 ms-13 rounded-lg border border-border bg-muted/20 p-3 space-y-2">
                  <textarea
                    value={replyContent}
                    onChange={(e) => setReplyContent(e.target.value)}
                    placeholder={t('reports.replyPlaceholder')}
                    rows={2}
                    className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm resize-none focus:outline-none focus:ring-2 focus:ring-sky-500"
                  />
                  {/* Reply attachments preview */}
                  {replyAttachments.length > 0 && (
                    <div className="flex flex-wrap gap-2">
                      {replyAttachments.map((att: any, i: number) => (
                        <div key={i} className="relative group rounded-lg overflow-hidden border border-border h-12 w-12">
                          <img loading="lazy" decoding="async" src={att.url} alt={att.name} className="h-full w-full object-cover" />
                          <button
                            onClick={() => setReplyAttachments((prev) => prev.filter((_, idx) => idx !== i))}
                            className="absolute top-0.5 start-0.5 p-0.5 rounded-full bg-black/60 text-white opacity-100 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity"
                          >
                            <Trash2 className="h-2.5 w-2.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                  <div className="flex items-center gap-2">
                    <input
                      ref={replyFileInputRef}
                      type="file"
                      accept="image/jpeg,image/png,image/gif,image/webp"
                      multiple
                      onChange={handleReplyFileSelect}
                      className="hidden"
                    />
                    <button
                      type="button"
                      onClick={() => replyFileInputRef.current?.click()}
                      disabled={replyUploading || replyAttachments.length >= 3}
                      className="p-1.5 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted transition-colors disabled:opacity-50"
                      title={t('reports.attachImage')}
                    >
                      {replyUploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <ImagePlus className="h-4 w-4" />}
                    </button>
                    <button
                      onClick={() => handleSendReply(msg.report_id, msg.id)}
                      disabled={replySending || (!replyContent.trim() && replyAttachments.length === 0)}
                      className="ms-auto flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-600 text-white text-xs font-medium hover:bg-sky-700 disabled:opacity-50 transition-colors dark:bg-white/10 dark:border dark:border-border dark:text-foreground"
                    >
                      {replySending ? <Loader2 className="h-3 w-3 animate-spin" /> : <Send className="h-3 w-3" />}
                      {t('common.send')}
                    </button>
                    <button
                      onClick={() => { setReplyingTo(null); setReplyContent(''); setReplyAttachments([]); }}
                      className="p-1.5 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              )}
            </motion.div>
            );
          })}
        </div>
      )}
    </motion.div>
  );

  // -------------------------------------------------------
  // Render: Against Reports (شكاوى ضدك)
  // -------------------------------------------------------
  const renderAgainstReports = () => (
    <motion.div variants={containerVariants} initial="hidden" animate="visible" className="space-y-4">
      <motion.div variants={itemVariants}>
        <h2 className="text-base font-bold text-foreground">{t('reports.tabs.against')}</h2>
      </motion.div>

      {loadingAgainst ? (
        <div className="flex items-center justify-center py-16">
          <MascotLoader kind="ai" size={96} />
        </div>
      ) : againstReports.length === 0 ? (
        <motion.div variants={itemVariants} className="text-center py-8">
          <ShieldAlert className="h-16 w-16 mx-auto text-muted-foreground/30" />
          <p className="mt-4 text-muted-foreground">{t('reports.noReports')}</p>
        </motion.div>
      ) : (
        <div className="space-y-3">
          {againstReports.map((report) => (
            <motion.button
              key={report.id}
              variants={itemVariants}
              onClick={() => fetchReportDetail(report.id)}
              className="w-full text-start rounded-xl border p-3 transition-all hover:shadow-md border-border bg-card hover:border-rose-200 dark:hover:border-rose-800"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 mb-1.5">
                    <StatusBadge status={report.status} t={t} />
                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-mono font-medium bg-sky-100 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-sky-700 dark:text-foreground">
                      <Hash className="h-2.5 w-2.5" />
                      {report.report_number}
                    </span>
                    {report.target_type !== 'user' && <span className="text-xs text-muted-foreground">{getTargetTypeLabel(report.target_type, t)}</span>}
                  </div>
                  <p className="text-sm font-medium text-foreground truncate">{getReasonLabel(report.reason, t)}</p>
                  {report.description && (
                    <p className="text-xs text-muted-foreground mt-1 line-clamp-2">{report.description}</p>
                  )}
                  <div className="flex items-center gap-3 mt-2 text-xs text-muted-foreground">
                    {report.reporter && (
                      <span>{t('reports.reporter')}: <UserLink userId={report.reporter.id} name={report.reporter.name || t('reports.unknown')} /></span>
                    )}
                    <span>{formatDate(report.created_at)}</span>
                  </div>
                </div>
                <ChevronLeft className="h-5 w-5 text-muted-foreground shrink-0" />
              </div>
            </motion.button>
          ))}
        </div>
      )}
    </motion.div>
  );

  // -------------------------------------------------------
  // Render: Ban Modal
  // -------------------------------------------------------
  const renderBanModal = () => {
    if (!banModalOpen) return null;
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50" onClick={() => setBanModalOpen(false)}>
        <div className="bg-card rounded-2xl border border-border p-6 w-full max-w-md mx-4 shadow-xl" onClick={(e) => e.stopPropagation()}>
          <div className="flex items-center gap-3 mb-4">
            <Ban className="h-6 w-6 text-red-600 dark:text-rose-300" />
            <h3 className="text-lg font-bold text-foreground">{t("reports.banModal.title")}</h3>
          </div>

          {/* Duration selector */}
          <div className="space-y-3 mb-4">
            <label className="text-sm font-medium text-foreground">{t("reports.banModal.durationLabel")}</label>
            <div className="grid grid-cols-2 gap-2">
              {[
                { id: 'permanent' as const, label: t('reports.banModal.permanent') },
                { id: '1day' as const, label: t('reports.banModal.oneDay') },
                { id: '1week' as const, label: t('reports.banModal.oneWeek') },
                { id: '1month' as const, label: t('reports.banModal.oneMonth') },
                { id: 'custom' as const, label: t('reports.banModal.customDate') },
              ].map((d) => (
                <button
                  key={d.id}
                  onClick={() => setBanDuration(d.id)}
                  className={`${d.id === 'custom' ? 'col-span-2 ' : ''}px-3 py-2 rounded-lg text-sm font-medium border transition-colors ${
                    banDuration === d.id
                      ? 'border-red-300 bg-red-50 dark:bg-rose-500/15 text-red-700 dark:text-rose-300'
                      : 'border-border text-muted-foreground hover:bg-muted'
                  }`}
                >
                  {d.label}
                </button>
              ))}
            </div>
            {banDuration === 'custom' && (
              <input
                type="datetime-local"
                value={banCustomDate}
                min={new Date(Date.now() - new Date().getTimezoneOffset() * 60000 + 60000).toISOString().slice(0, 16)}
                onChange={(e) => setBanCustomDate(e.target.value)}
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-red-500"
              />
            )}
          </div>

          {/* Reason */}
          <div className="space-y-2 mb-6">
            <label className="text-sm font-medium text-foreground">{t("reports.banModal.reasonLabel")}</label>
            <textarea
              value={banReason}
              onChange={(e) => setBanReason(e.target.value)}
              placeholder={t('reports.banModal.reasonPlaceholder')}
              rows={2}
              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm resize-none focus:outline-none focus:ring-2 focus:ring-red-500"
            />
          </div>

          {/* Actions */}
          <div className="flex items-center gap-3 justify-end">
            <button
              onClick={() => { setBanModalOpen(false); setBanDuration('permanent'); setBanCustomDate(''); setBanReason(''); }}
              className="px-4 py-2 rounded-lg border border-border text-sm font-medium text-muted-foreground hover:bg-muted transition-colors"
            >
              {t('common.cancel')}
            </button>
            <button
              onClick={handleBanConfirm}
              disabled={submitting}
              className="flex items-center gap-2 px-4 py-2 rounded-lg bg-red-700 text-white text-sm font-medium hover:bg-red-800 disabled:opacity-50 transition-colors dark:bg-rose-500/20 dark:backdrop-blur-md dark:border dark:border-rose-500/30 dark:text-rose-300"
            >
              {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Ban className="h-4 w-4" />}
{t('reports.banModal.confirm')}
            </button>
          </div>
        </div>
      </div>
    );
  };

  // -------------------------------------------------------
  // Main render
  // -------------------------------------------------------
  return (
    <div className="min-h-[50vh]">
      {/* Ban Modal */}
      {renderBanModal()}
      {renderHistoryModal()}

      {/* Confirmation Dialog */}
      <AnimatePresence>
        {(confirmAction || confirmDeleteId) && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/50"
            onClick={() => { setConfirmAction(null); setConfirmDeleteId(null); }}
          >
            <motion.div
              initial={{ scale: 0.9, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.9, opacity: 0 }}
              onClick={(e) => e.stopPropagation()}
              className="bg-card rounded-2xl border border-border p-6 w-full max-w-sm mx-4 shadow-xl"
              dir={direction}
            >
              <div className="text-center space-y-4">
                <div className="flex justify-center">
                  <div className="h-12 w-12 rounded-full bg-amber-100 dark:bg-white/15 dark:border dark:border-border flex items-center justify-center">
                    <AlertTriangle className="h-6 w-6 text-amber-600 dark:text-foreground" />
                  </div>
                </div>
                <h3 className="text-lg font-bold text-foreground">{t("reports.confirmActionTitle")}</h3>
                <p className="text-sm text-muted-foreground">
                  {confirmAction === 'forward' ? t('reports.confirmForward') 
                   : confirmAction === 'return' ? t('reports.confirmReturn')
                   : t('reports.confirmDelete')}
                </p>
                <div className="flex items-center gap-3 justify-center">
                  <button
                    onClick={() => {
                      if (confirmAction) {
                        handleAction(confirmAction);
                      } else if (confirmDeleteId) {
                        handleDeleteReport(confirmDeleteId);
                      }
                      setConfirmAction(null);
                      setConfirmDeleteId(null);
                    }}
                    disabled={submitting}
                    className="flex items-center gap-2 px-4 py-2 rounded-lg bg-rose-600 text-white text-sm font-medium hover:bg-rose-700 disabled:opacity-50 transition-colors dark:bg-rose-500/20 dark:backdrop-blur-md dark:border dark:border-rose-500/30 dark:text-rose-300"
                  >
                    {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                    {t('common.confirm')}
                  </button>
                  <button
                    onClick={() => { setConfirmAction(null); setConfirmDeleteId(null); }}
                    className="px-4 py-2 rounded-lg border border-border text-sm font-medium text-muted-foreground hover:bg-muted transition-colors"
                  >
                    {t('common.cancel')}
                  </button>
                </div>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence mode="wait">
        {selectedReport ? (
          <motion.div key="detail" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
            {loadingDetail ? (
              <div className="flex items-center justify-center py-16">
                <MascotLoader kind="ai" size={96} />
              </div>
            ) : (
              renderReportDetail()
            )}
          </motion.div>
        ) : (
          <motion.div key="list" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
            {/* Tab bar */}
            <div className="flex items-center gap-1 rounded-lg border border-border bg-card p-1 mb-4">
              <button
                onClick={() => setActiveTab('reports')}
                className={`flex-1 px-4 py-2 rounded-md text-sm font-medium transition-colors ${
                  activeTab === 'reports'
                    ? 'bg-sky-700 text-white dark:bg-white/10 dark:border dark:border-border dark:text-foreground'
                    : 'text-muted-foreground hover:bg-muted'
                }`}
              >
                <ShieldAlert className="h-4 w-4 inline-block ms-1.5" />
                {t('reports.tabs.reports')}
              </button>
              <button
                onClick={() => setActiveTab('inbox')}
                className={`flex-1 px-4 py-2 rounded-md text-sm font-medium transition-colors ${
                  activeTab === 'inbox'
                    ? 'bg-sky-700 text-white dark:bg-white/10 dark:border dark:border-border dark:text-foreground'
                    : 'text-muted-foreground hover:bg-muted'
                }`}
              >
                <Inbox className="h-4 w-4 inline-block ms-1.5" />
                {t('reports.tabs.inbox')}
              </button>
              <button
                onClick={() => setActiveTab('against')}
                className={`flex-1 px-4 py-2 rounded-md text-sm font-medium transition-colors ${
                  activeTab === 'against'
                    ? 'bg-sky-700 text-white dark:bg-white/10 dark:border dark:border-border dark:text-foreground'
                    : 'text-muted-foreground hover:bg-muted'
                }`}
              >
                <Flag className="h-4 w-4 inline-block ms-1.5" />
                {t('reports.tabs.against')}
              </button>
            </div>

            {activeTab === 'reports' ? renderReportList() : activeTab === 'inbox' ? renderInbox() : renderAgainstReports()}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

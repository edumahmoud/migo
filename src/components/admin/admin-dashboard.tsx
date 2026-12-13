'use client';

import SectionSkeleton from '@/components/shared/section-skeleton';
import { downloadXlsx } from '@/lib/export/xlsx-download';
import AnnouncementsBanner from '@/components/shared/announcements-banner';
import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
// recharts is imported at top level for now — consider lazy-loading the analytics tab component
import { LogOut,
  Gift,
  LayoutDashboard,
  Users,
  BookOpen,
  Settings,
  GraduationCap,
  ClipboardList,
  TrendingUp,
  Search,
  Trash2,
  X,
  Loader2,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  Mail,
  Phone,
  Calendar,
  Shield,
  UserCircle,
  Hash,
  Eye,
  AlertTriangle,
  Download,
  Award,
  BarChart3,
  Ban,
  Megaphone,
  Plus,
  Unlock,
  ToggleLeft,
  ToggleRight,
  Activity,
  Radio,
  ArrowUpRight,
  ArrowDownRight,
  Building2,
  MessageCircle,
  Clock,
  Gavel,
  ArrowUpDown,
  Filter,
  Video,
  Flag,
  MessageSquare,
  ShieldAlert,
  Tag,
  UserCog,
  PartyPopper,
  Bell,
  Wallet,
  DollarSign,
  ShieldCheck,
  FileText,
  Send,
  Database,
  Monitor,
  Pause,
  Play,
} from 'lucide-react';
import {
  BarChart as RechartsBarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
  Legend,
  LineChart,
  Line,
} from 'recharts';
// Admin dashboard uses API routes with service role client — no direct Supabase data calls
import { supabase } from '@/lib/supabase';
import AppSidebar from '@/components/shared/app-sidebar';
import AppHeader from '@/components/shared/app-header';
import MobileBottomNav from '@/components/shared/mobile-bottom-nav';
import SettingsSection from '@/components/shared/settings-section';
import AdminGoalsSection from '@/components/admin/admin-goals-section';
import ChatSection from '@/components/shared/chat-section';
import InstitutionSection from '@/components/admin/institution-section';
import TeacherVisibilityCard from '@/components/admin/teacher-visibility-card';
import PaymentGatewaysSection from '@/components/admin/payment-gateways-section';
import AdminFinancialManagementSection from '@/components/admin/admin-financial-management-section';
import AdminDataManagementSection from '@/components/admin/admin-data-management-section';
import AdminPaidServicesSection from '@/components/admin/admin-paid-services-section';
import AdminGuardiansSection from '@/components/admin/admin-guardians-section';
import AdminPendingEnrollmentsSection from '@/components/admin/admin-pending-enrollments-section';
import AdminLegalPoliciesSection from '@/components/admin/admin-legal-policies-section';
import AdminSendNotificationSection from '@/components/admin/admin-send-notification-section';
import AdminAuditLogSection from '@/components/admin/admin-audit-log-section';
import AdminSupervisorPermissionsSection from '@/components/admin/admin-supervisor-permissions-section';
import AdminSharedLabsSection from '@/components/admin/admin-shared-labs-section';
import ReportsSection from '@/components/reports/reports-section';
import NotificationsSection from '@/components/shared/notifications-section';
import StatCard from '@/components/shared/stat-card';
import Sparkline from '@/components/shared/sparkline';
import { cumulativeByMonth } from '@/lib/series';
import AdminDownloads, { DownloadsStatCard } from '@/components/admin/admin-downloads';
import { adminNavItemDefs, buildAdminNavItems } from '@/lib/admin-nav-items';
import UserAvatar, { formatNameWithTitle } from '@/components/shared/user-avatar';
import UserLink from '@/components/shared/user-link';
import { Badge } from '@/components/ui/badge';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { getCachedAuthHeaders } from '@/lib/client-auth';
import { useAuthStore } from '@/stores/auth-store';
import { useAnnouncementBannerStore } from '@/stores/announcement-banner-store';
import { useAppStore } from '@/stores/app-store';
import { useTranslations } from '@/i18n/use-translations';
import { toast } from 'sonner';
import type { UserProfile, Subject, Score, AdminSection, BannedUser, Announcement } from '@/lib/types';
import PlatformAnnouncementsSection from '@/components/admin/platform-announcements-section';
import AdminPerformanceTrackingSection from '@/components/admin/admin-performance-tracking-section';
import AdminVisitsSection from '@/components/admin/admin-visits-section';
import MascotLoader from '@/components/shared/mascot-loader';

// -------------------------------------------------------
// Props
// -------------------------------------------------------
interface AdminDashboardProps {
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
// Admin navigation items (labelKey used for i18n, t() called at render time)
// -------------------------------------------------------

// -------------------------------------------------------
// Helper: format date to Arabic-friendly string
// -------------------------------------------------------
function formatDate(dateStr: string, locale: string = 'ar-EG-u-nu-latn'): string {
  try {
    return new Date(dateStr).toLocaleDateString(locale, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    });
  } catch {
    return dateStr;
  }
}

// Format date with exact time
function formatDateTime(dateStr: string, locale: string = 'ar-EG-u-nu-latn'): string {
  try {
    return new Date(dateStr).toLocaleDateString(locale, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return dateStr;
  }
}

// -------------------------------------------------------
// Role label helper - accepts t function as parameter since it's outside component
// -------------------------------------------------------
function getRoleLabel(role: string, translate: (key: string) => string): string {
  switch (role) {
    case 'superadmin':
      return translate('roles.superadmin');
    case 'admin':
      return translate('roles.supervisor');
    case 'teacher':
      return translate('roles.teacher');
    case 'student':
      return translate('roles.student');
    case 'registration_agent':
      return translate('roles.registration_agent');
    default:
      return role;
  }
}

function getRoleBadgeClass(role: string): string {
  switch (role) {
    case 'superadmin':
      return 'bg-amber-100 text-amber-700 border-amber-200 dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:text-foreground dark:border dark:border-border';
    case 'admin':
      return 'bg-sky-100 text-sky-800 border-sky-200 dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:text-foreground dark:border dark:border-border';
    case 'teacher':
      return 'bg-teal-100 text-teal-700 border-teal-200 dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:text-foreground dark:border dark:border-border';
    case 'student':
      return 'bg-blue-100 text-blue-700 border-blue-200 dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:text-foreground dark:border dark:border-border';
    case 'registration_agent':
      return 'bg-violet-100 text-violet-700 border-violet-200 dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:text-foreground dark:border dark:border-border';
    default:
      return 'bg-gray-100 dark:bg-gray-800/40 text-gray-700 dark:text-gray-500 border-gray-200 dark:border-gray-800/60';
  }
}

// Role-based card styling (border color)
function getRoleCardClass(role: string): string {
  switch (role) {
    case 'superadmin':
      return 'border-amber-200 hover:border-amber-400 dark:border-border dark:hover:border-white/25';
    case 'admin':
      return 'border-sky-200 hover:border-sky-400 dark:border-border dark:hover:border-white/25';
    case 'teacher':
      return 'border-teal-200 hover:border-teal-400 dark:border-border dark:hover:border-white/25';
    case 'student':
      return 'border-sky-200 hover:border-sky-400 dark:border-border dark:hover:border-white/25';
    case 'registration_agent':
      return 'border-violet-200 hover:border-violet-400 dark:border-border dark:hover:border-white/25';
    default:
      return 'border-border';
  }
}

// Role-based card top accent bar color
function getRoleAccentClass(role: string): string {
  switch (role) {
    case 'superadmin':
      return 'bg-amber dark:bg-foreground/15 dark:backdrop-blur-md';
    case 'admin':
      return 'bg-sky dark:bg-foreground/15 dark:backdrop-blur-md';
    case 'teacher':
      return 'bg-teal dark:bg-foreground/15 dark:backdrop-blur-md';
    case 'student':
      return 'bg-sky dark:bg-foreground/15 dark:backdrop-blur-md';
    case 'registration_agent':
      return 'bg-violet dark:bg-foreground/15 dark:backdrop-blur-md';
    default:
      return 'bg-gray-400';
  }
}

// -------------------------------------------------------
// CollapsibleAgentList — expandable list of agents under a teacher
// -------------------------------------------------------
function CollapsibleAgentList({ agents, t }: { agents: UserWithMeta[]; t: (key: string) => string }) {
  const [open, setOpen] = useState(false);
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <div className="rounded-lg bg-violet-50/50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm border border-violet-200 dark:border-border overflow-hidden">
        <CollapsibleTrigger asChild>
          <button className="w-full flex items-center justify-between p-3 hover:bg-violet-50 dark:hover:bg-violet-900/20 transition-colors">
            <span className="text-xs font-semibold text-violet-700 dark:text-foreground flex items-center gap-1.5">
              <UserCog className="h-3.5 w-3.5" />
              {t('admin.agentsList')} ({agents.length})
            </span>
            <ChevronDown className={`h-4 w-4 text-violet-600 dark:text-foreground transition-transform ${open ? 'rotate-180' : ''}`} />
          </button>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div className="space-y-1.5 p-3 pt-0 max-h-[180px] overflow-y-auto">
            {agents.map((agent) => (
              <div key={agent.id} className="flex items-center gap-2 rounded-md bg-background/60 dark:bg-background/40 px-2 py-1.5">
                <UserAvatar name={agent.name} avatarUrl={agent.avatar_url} size="xs" />
                <div className="flex-1 min-w-0">
                  <p className="text-xs font-medium text-foreground truncate">{agent.name}</p>
                  <p className="text-[10px] text-muted-foreground truncate">{agent.email}</p>
                </div>
                {agent.agentDisplayName && (
                  <Badge variant="outline" className="text-[9px] px-1.5 py-0 border-violet-200 dark:border-border text-violet-700 dark:text-foreground">
                    {agent.agentDisplayName}
                  </Badge>
                )}
              </div>
            ))}
          </div>
        </CollapsibleContent>
      </div>
    </Collapsible>
  );
}

// -------------------------------------------------------
// Score percentage helper
// -------------------------------------------------------
function scorePercentage(score: number, total: number): number {
  if (total === 0) return 0;
  return Math.round((score / total) * 100);
}

function pctColorClass(pct: number): string {
  if (pct >= 90) return 'text-teal-700 dark:text-foreground bg-teal-100 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm';
  if (pct >= 75) return 'text-sky-700 dark:text-foreground bg-sky-100 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm';
  if (pct >= 60) return 'text-amber-700 dark:text-foreground bg-amber-100 dark:bg-white/10';
  return 'text-rose-700 dark:text-rose-300 bg-rose-100 dark:bg-rose-500/15';
}

// -------------------------------------------------------
// Extended user profile with subject count for teachers
// -------------------------------------------------------
interface UserWithMeta extends UserProfile {
  subjectCount?: number;
  studentCount?: number;
  teacherCount?: number;
  agentCount?: number;
  linkedTeacherId?: string | null;
  agentDisplayName?: string | null;
}

// -------------------------------------------------------
// Supervisor Links Manager (moved OUTSIDE AdminDashboard)
// FIX: Previously defined inside AdminDashboard, which caused
// React to unmount/remount the entire subtree on every parent
// render (new component type each render = infinite re-fetching).
// -------------------------------------------------------
const SupervisorLinksManager = React.memo(function SupervisorLinksManager({ teacherId, teacherName }: { teacherId: string; teacherName: string }) {
  const { t } = useTranslations();
  const [links, setLinks] = useState<Array<{ id: string; supervisor_id: string; is_primary: boolean; supervisor?: { name: string; role: string } }>>([]);
  const [admins, setAdmins] = useState<Array<{ id: string; name: string; role: string }>>([]);
  const [loading, setLoading] = useState(true);
  const [adding, setAdding] = useState(false);
  const [selectedAdmin, setSelectedAdmin] = useState('');

  const fetchLinks = useCallback(async () => {
    setLoading(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) return;
      const res = await fetch(`/api/teacher-supervisor?teacher_id=${teacherId}`, {
        headers: { Authorization: `Bearer ${session.access_token}` },
      });
      const result = await res.json();
      if (result.success) setLinks(result.data || []);
    } catch { /* ignore */ } finally { setLoading(false); }
  }, [teacherId]);

  const fetchAdmins = useCallback(async () => {
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) return;
      const res = await fetch('/api/admin/users', {
        headers: { Authorization: `Bearer ${session.access_token}` },
      });
      const result = await res.json();
      if (result.success) {
        setAdmins((result.data || []).filter((u: UserProfile) => u.role === 'admin' || u.role === 'superadmin'));
      }
    } catch { /* ignore */ }
  }, []);

  useEffect(() => { fetchLinks(); fetchAdmins(); }, [fetchLinks, fetchAdmins]);

  const handleAddLink = async () => {
    if (!selectedAdmin) return;
    setAdding(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) return;
      const res = await fetch('/api/teacher-supervisor', {
        method: 'POST',
        headers: { Authorization: `Bearer ${session.access_token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ teacher_id: teacherId, supervisor_id: selectedAdmin, is_primary: links.length === 0 }),
      });
      const result = await res.json();
      if (result.success) {
        toast.success(t('admin.toastLinkSuccess'));
        setSelectedAdmin('');
        fetchLinks();
      } else {
        toast.error(result.error || t('admin.toastLinkFailed'));
      }
    } catch {
      toast.error(t('common.unexpectedError'));
    } finally { setAdding(false); }
  };

  const handleRemoveLink = async (linkId: string) => {
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) return;
      const res = await fetch(`/api/teacher-supervisor?id=${linkId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${session.access_token}` },
      });
      const result = await res.json();
      if (result.success) {
        toast.success(t('admin.toastLinkRemoved'));
        fetchLinks();
      } else {
        toast.error(result.error || t('admin.toastLinkRemoveFailed'));
      }
    } catch {
      toast.error(t('common.unexpectedError'));
    }
  };

  const handleSetPrimary = async (linkId: string, supervisorId: string) => {
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) return;
      // Remove primary from all, then set new primary
      await fetch('/api/teacher-supervisor', {
        method: 'POST',
        headers: { Authorization: `Bearer ${session.access_token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ teacher_id: teacherId, supervisor_id: supervisorId, is_primary: true }),
      });
      fetchLinks();
    } catch { /* ignore */ }
  };

  return (
    <div className="rounded-lg border border-border bg-muted/30 p-3">
      <div className="flex items-center gap-2 mb-2">
        <ShieldAlert className="h-4 w-4 text-sky-600 dark:text-white" />
        <span className="text-sm font-semibold text-foreground">{t('admin.linkedSupervisors')}</span>
      </div>
      <p className="text-xs text-muted-foreground mb-2">{t('admin.supervisorsForTeacher', { name: teacherName })}</p>

      {loading ? (
        <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
      ) : links.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t('admin.noLinkedSupervisors')}</p>
      ) : (
        <div className="space-y-2 mb-3">
          {links.map((link) => (
            <div key={link.id} className="flex items-center justify-between gap-2 rounded-lg border border-border bg-background px-3 py-2">
              <div className="flex items-center gap-2">
                <span className="text-sm font-medium">{link.supervisor?.name || t('admin.unknown')}</span>
                {link.is_primary && (
                  <span className="text-[10px] font-medium text-amber-600 dark:text-white bg-amber-50 dark:bg-sky-700 px-1.5 py-0.5 rounded-full border border-amber-200 dark:border-border">{t('admin.primary')}</span>
                )}
              </div>
              <div className="flex items-center gap-1">
                {!link.is_primary && (
                  <button
                    onClick={() => handleSetPrimary(link.id, link.supervisor_id)}
                    className="text-[10px] text-sky-600 hover:underline dark:text-white"
                  >
                    {t('admin.setPrimary')}
                  </button>
                )}
                <button
                  onClick={() => handleRemoveLink(link.id)}
                  className="text-[10px] text-rose-600 hover:underline dark:text-rose-300"
                >
                  {t('common.remove')}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Add new supervisor */}
      <div className="flex items-center gap-2">
        <select
          value={selectedAdmin}
          onChange={(e) => setSelectedAdmin(e.target.value)}
          className="flex-1 rounded-lg border border-border bg-background px-2 py-1.5 text-xs focus:outline-none focus:ring-1 focus:ring-sky-500"
        >
          <option value="">{t('admin.addSupervisor')}</option>
          {admins
            .filter((a) => !links.some((l) => l.supervisor_id === a.id))
            .map((a) => (
              <option key={a.id} value={a.id}>{a.name} ({a.role === 'admin' ? t('roles.supervisor') : t('roles.superadmin')})</option>
            ))}
        </select>
        <button
          onClick={handleAddLink}
          disabled={adding || !selectedAdmin}
          className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-sky-700 text-white text-xs font-medium hover:bg-sky-800 disabled:opacity-50 transition-colors whitespace-nowrap dark:bg-sky-700 dark:text-white"
        >
          {adding ? <Loader2 className="h-3 w-3 animate-spin" /> : <Plus className="h-3 w-3" />}
          {t('admin.link')}
        </button>
      </div>
    </div>
  );
});

// -------------------------------------------------------
// Main Component
// -------------------------------------------------------
export default function AdminDashboard({ profile, onSignOut }: AdminDashboardProps) {
  // ─── i18n ───
  const { t, direction, locale } = useTranslations();
  const { t: tc } = useTranslations('common');

  // ─── Auth store ───
  const { updateProfile: authUpdateProfile, signOut: authSignOut } = useAuthStore();
  const { sidebarOpen, setSidebarOpen, adminSection: storedAdminSection, setAdminSection: storeSetAdminSection } = useAppStore();

  // ─── Announcement banner height (for dynamic margin below header) ───
  const bannerHeight = useAnnouncementBannerStore((s) => s.bannerHeight);

  // ─── Navigation ───
  const [visitsTab, setVisitsTab] = useState<'visits' | 'downloads'>('visits');
  const [feedbackTab, setFeedbackTab] = useState<'complaints' | 'comments'>('complaints');
  // What this account may do. A supervisor gets only what the platform admin granted;
  // the sidebar follows it, and every route checks the same names again.
  const [capabilities, setCapabilities] = useState<string[] | null>(null);
  const [activeSection, setActiveSection] = useState<AdminSection>(
    storedAdminSection && storedAdminSection !== 'scormLibrary' ? storedAdminSection : 'dashboard',
  );

  // Keep local state in sync when store changes (e.g. notification navigation)
  useEffect(() => {
    // A stored 'downloads' is the old section id; it now lives inside visits.
    const stored = storedAdminSection === 'downloads' ? 'visits' : storedAdminSection === 'comments' ? 'complaints' : storedAdminSection;
    if (storedAdminSection === 'downloads') setVisitsTab('downloads');
    if (storedAdminSection === 'comments') setFeedbackTab('comments');
    if (stored && stored !== 'scormLibrary' && stored !== activeSection) {
      setActiveSection(stored as AdminSection);
    }
  }, [storedAdminSection, activeSection]);

  // ─── Data state ───
  const [allUsers, setAllUsers] = useState<UserWithMeta[]>([]); // non-students only; students are paged server-side
  const [userTotals, setUserTotals] = useState<Record<string, number>>({ total: 0 });
  const [recentUsers, setRecentUsers] = useState<UserWithMeta[]>([]);
  const [userDates, setUserDates] = useState<string[]>([]);
  const [roleDates, setRoleDates] = useState<Record<string, string[]>>({});
  const [pagedUsers, setPagedUsers] = useState<UserWithMeta[]>([]);
  const [pagedTotal, setPagedTotal] = useState(0);
  const [pagedLoading, setPagedLoading] = useState(false);
  const [usersTick, setUsersTick] = useState(0);
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [allSubjects, setAllSubjects] = useState<Subject[]>([]);
  const [allScores, setAllScores] = useState<Score[]>([]);
  const [scoreStats, setScoreStats] = useState<{ total: number; avg: number; excellent: number; veryGood: number; good: number; weak: number } | null>(null);
  const [totalQuizzes, setTotalQuizzes] = useState(0);
  const [totalSubmissions, setTotalSubmissions] = useState(0);
  const [totalVideos, setTotalVideos] = useState(0);
  const [totalLessons, setTotalLessons] = useState(0);
  // Creation dates behind the lessons/videos counts, so each card can draw its own trend line.
  const [videoDates, setVideoDates] = useState<string[]>([]);
  const [lessonDates, setLessonDates] = useState<string[]>([]);
  const [flaggedComments, setFlaggedComments] = useState<any[]>([]);
  const [flaggedLoading, setFlaggedLoading] = useState(false);
  const [loadingData, setLoadingData] = useState(true);

  // ─── Users section state ───
  const [userSearch, setUserSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<'all' | 'student' | 'teacher' | 'admin' | 'superadmin' | 'registration_agent'>('all');
  const [selectedUser, setSelectedUser] = useState<UserWithMeta | null>(null);

  // What the selected student actually holds: course, how the seat was taken,
  // and, for an admin grant, the day the access ends.
  const [studentEnrollments, setStudentEnrollments] = useState<Array<{
    id: string;
    subject_name: string | null;
    method: string | null;
    grant_expires_at: string | null;
    enrolled_at: string | null;
  }>>([]);
  const [enrollmentsLoading, setEnrollmentsLoading] = useState(false);
  // «اشتراكات الطالب» opens and closes; it starts open so nothing hides by default.
  const [enrollmentsOpen, setEnrollmentsOpen] = useState(true);

  useEffect(() => {
    const target = selectedUser;
    if (!target || target.role !== 'student') {
      setStudentEnrollments([]);
      return;
    }
    let cancelled = false;
    setEnrollmentsLoading(true);
    void (async () => {
      try {
        const res = await fetch(`/api/admin/users/${target.id}/enrollments`, {
          headers: await getCachedAuthHeaders(),
        });
        const json = await res.json();
        if (cancelled) return;
        setStudentEnrollments(res.ok && json.success ? (json.enrollments ?? []) : []);
      } catch {
        if (!cancelled) setStudentEnrollments([]);
      } finally {
        if (!cancelled) setEnrollmentsLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [selectedUser]);
  const [userDetailOpen, setUserDetailOpen] = useState(false);
  const [deletingUserId, setDeletingUserId] = useState<string | null>(null);
  const [confirmDeleteUser, setConfirmDeleteUser] = useState<string | null>(null);
  const [userPage, setUserPage] = useState(1);
  const usersPerPage = 12;
  const [userSortOrder, setUserSortOrder] = useState<'newest' | 'oldest'>('newest');

  // ─── Subject detail ───
  const [selectedSubject, setSelectedSubject] = useState<Subject | null>(null);
  const [subjectDetailOpen, setSubjectDetailOpen] = useState(false);
  const [subjectStudents, setSubjectStudents] = useState<UserProfile[]>([]);
  const [subjectTeacher, setSubjectTeacher] = useState<UserProfile | null>(null);
  const [loadingSubjectDetail, setLoadingSubjectDetail] = useState(false);
  const [deletingSubjectId, setDeletingSubjectId] = useState<string | null>(null);
  const [togglingPauseSubjectId, setTogglingPauseSubjectId] = useState<string | null>(null);

  // ─── Subject search/filter state ───
  const [subjectSearch, setSubjectSearch] = useState('');
  const [subjectLevelFilter, setSubjectLevelFilter] = useState('');
  const [subjectSubLevelFilter, setSubjectSubLevelFilter] = useState('');

  // ─── Banned users state ───
  const [bannedUsers, setBannedUsers] = useState<BannedUser[]>([]);
  const [deletedBlocks, setDeletedBlocks] = useState<{ id: string; email: string; phone: string | null; banned_at: string }[]>([]);
  const [loadingBanned, setLoadingBanned] = useState(false);
  const [unbanningEmail, setUnbanningEmail] = useState<string | null>(null);

  // ─── Ban dialog state ───
  const [banDialogOpen, setBanDialogOpen] = useState(false);
  const [banReason, setBanReason] = useState('');
  const [banDuration, setBanDuration] = useState<'permanent' | '1day' | '1week' | '1month' | 'custom'>('permanent');
  const [banCustomDate, setBanCustomDate] = useState('');
  const [banningUserId, setBanningUserId] = useState<string | null>(null);
  const [signingOutAllId, setSigningOutAllId] = useState<string | null>(null);

  // ─── Announcements state ───
  const [announcements, setAnnouncements] = useState<Announcement[]>([]);
  const [loadingAnnouncements, setLoadingAnnouncements] = useState(false);
  const [createAnnouncementOpen, setCreateAnnouncementOpen] = useState(false);
  const [newAnnTitle, setNewAnnTitle] = useState('');
  const [newAnnContent, setNewAnnContent] = useState('');
  const [newAnnPriority, setNewAnnPriority] = useState<'low' | 'normal' | 'high' | 'urgent'>('normal');
  const [creatingAnnouncement, setCreatingAnnouncement] = useState(false);
  const [deletingAnnouncementId, setDeletingAnnouncementId] = useState<string | null>(null);

  // ─── Usage stats state (reports section) ───
  const [usageStats, setUsageStats] = useState<{
    activeLectures: number;
    period: string;
    activeUsers: number;
    newRegistrations: number;
    attendanceSessions: number;
    quizzesTaken: number;
    lecturesCreated: number;
    assignmentsCreated: number;
    changes: {
      activeUsers: number;
      newRegistrations: number;
      attendanceSessions: number;
      quizzesTaken: number;
      lecturesCreated: number;
      assignmentsCreated: number;
    };
    prevData: {
      activeUsers: number;
      newRegistrations: number;
      attendanceSessions: number;
      quizzesTaken: number;
      lecturesCreated: number;
      assignmentsCreated: number;
    };
    chartData: { date: string; users: number; sessions: number; quizzes: number }[];
    registrationTrends: { month: string; count: number; label: string }[];
  } | null>(null);
  const [usagePeriod, setUsagePeriod] = useState<'day' | 'month' | 'year'>('month');
  const [loadingUsageStats, setLoadingUsageStats] = useState(false);

  // -------------------------------------------------------
  // Data fetching — uses API routes with service role key
  // -------------------------------------------------------
  const [changingRole, setChangingRole] = useState(false);

  // ─── Helper: fetch with timeout ───
  const fetchWithTimeout = useCallback(async (url: string, options: RequestInit = {}, timeoutMs = 15000) => {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, { ...options, signal: controller.signal });
      clearTimeout(timeoutId);
      return res;
    } catch (error) {
      clearTimeout(timeoutId);
      if (error instanceof DOMException && error.name === 'AbortError') {
        throw new Error(t('admin.toastRequestTimeout'));
      }
      throw error;
    }
  }, []);

  // ─── Helper: get auth token ───
  const getAuthToken = useCallback(async (): Promise<string | null> => {
    try {
      const { data: { session } } = await supabase.auth.getSession();
      return session?.access_token || null;
    } catch {
      return null;
    }
  }, []);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const token = await getAuthToken();
        const res = await fetch('/api/admin/my-permissions', {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        const json = await res.json().catch(() => null);
        if (alive && json?.success) setCapabilities((json.capabilities ?? []) as string[]);
      } catch { /* the sidebar simply stays as it is */ }
    })();
    return () => { alive = false; };
  }, [getAuthToken]);


  const fetchAllData = useCallback(async (silent = false) => {
    if (!silent) setLoadingData(true);
    try {
      const token = await getAuthToken();
      
      if (!token) {
        console.error('Admin data fetch: No auth token available');
        if (!silent) toast.error(t('auth.mustLogin'));
        if (!silent) setLoadingData(false);
        return;
      }
      
      const res = await fetchWithTimeout('/api/admin/data?type=all', {
        headers: { 'Authorization': `Bearer ${token}` },
      }, 30000); // 30s timeout for data fetch
      
      if (!res.ok) {
        const errorData = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
        console.error('Admin data fetch failed:', res.status, errorData);
        if (!silent) {
          if (res.status === 401) {
            toast.error(t('auth.sessionKicked'));
          } else if (res.status === 403) {
            toast.error(t('common.accessDenied'));
          } else {
            toast.error(t('admin.toastDataFetchError', { error: errorData.error || String(res.status) }));
          }
        }
        if (!silent) setLoadingData(false);
        return;
      }
      
      const result = await res.json();
      if (result.success && result.data) {
        if (result.data.users) setAllUsers(result.data.users as UserWithMeta[]);
        if (result.data.userTotals) setUserTotals(result.data.userTotals as Record<string, number>);
        if (result.data.recentUsers) setRecentUsers(result.data.recentUsers as UserWithMeta[]);
        if (result.data.userDates) setUserDates(result.data.userDates as string[]);
        if (result.data.userRoleDates) setRoleDates(result.data.userRoleDates as Record<string, string[]>);
        setUsersTick((n) => n + 1);
        if (result.data.subjects) setAllSubjects(result.data.subjects as Subject[]);
        if (result.data.scores) setAllScores(result.data.scores as Score[]);
        if (result.data.scoreStats) setScoreStats(result.data.scoreStats as { total: number; avg: number; excellent: number; veryGood: number; good: number; weak: number });
        if (result.data.quizCount !== undefined) setTotalQuizzes(result.data.quizCount as number);
        if (result.data.videoCount !== undefined) setTotalVideos(result.data.videoCount as number);
        if (result.data.lessonCount !== undefined) setTotalLessons(result.data.lessonCount as number);
        if (Array.isArray(result.data.videoDates)) setVideoDates(result.data.videoDates as string[]);
        if (Array.isArray(result.data.lessonDates)) setLessonDates(result.data.lessonDates as string[]);
        
        // Log warnings if any
        if (result.warnings && result.warnings.length > 0) {
          console.warn('Admin data fetch warnings:', result.warnings);
        }
      } else if (!result.success) {
        console.error('Admin data fetch returned error:', result.error);
        if (!silent) toast.error(result.error || t('common.unexpectedError'));
      }
    } catch (error) {
      console.error('Error fetching admin data:', error);
      const message = error instanceof Error && (error.message.includes('timeout') || error.message.includes('مهلة')) ? error.message : t('common.unexpectedError');
      if (!silent) toast.error(message);
    } finally {
      if (!silent) setLoadingData(false);
    }
  }, [fetchWithTimeout, getAuthToken]);

  const handleChangeRole = async (userId: string, newRole: 'student' | 'teacher' | 'supervisor' | 'admin' | 'superadmin') => {
    setChangingRole(true);
    try {
      const token = await getAuthToken();
      if (!token) {
        toast.error(t('auth.mustLogin'));
        return;
      }
      const res = await fetchWithTimeout('/api/admin/change-role', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
        body: JSON.stringify({ userId, newRole }),
      });
      const result = await res.json();
      if (result.success) {
        toast.success(t('admin.roleChanged'));
        // A supervisor with no capabilities sees an empty dashboard, so the next step is said out
        // loud at the moment the role is given, not left for them to discover.
        if (newRole === 'supervisor') {
          toast.info('الحساب بقى «مشرف متابعة». لسه محتاج تحدد صلاحياته من «صلاحيات المشرفين» — من غيرها مش هيشوف أي شاشة.');
        }
        // Update selectedUser immediately so the dialog shows the new role
        setSelectedUser((prev) => prev ? { ...prev, role: newRole } as UserWithMeta : prev);
        // Refresh data in the background
        fetchAllData(true);
        // Close the dialog
        setUserDetailOpen(false);
      } else {
        toast.error(result.error || t('common.unexpectedError'));
      }
    } catch (error) {
      const message = error instanceof Error && (error.message.includes('timeout') || error.message.includes('مهلة')) ? error.message : t('common.unexpectedError');
      toast.error(message);
    } finally {
      setChangingRole(false);
    }
  };

  // -------------------------------------------------------
  // Fetch banned users (declared early to avoid TDZ)
  // -------------------------------------------------------
  const fetchBannedUsers = useCallback(async () => {
    setLoadingBanned(true);
    try {
      const token = await getAuthToken();
      if (!token) return;
      const res = await fetchWithTimeout('/api/admin/data?type=banned', {
        headers: { 'Authorization': `Bearer ${token}` },
      });
      const result = await res.json();
      if (result.success && result.data) {
        const bannedData = result.data.banned || result.data.data || result.data;
        setBannedUsers(Array.isArray(bannedData) ? bannedData as BannedUser[] : []);
        setDeletedBlocks(Array.isArray(result.data.deleted) ? result.data.deleted : []);
      } else {
        setBannedUsers([]);
      }
    } catch {
      setBannedUsers([]);
    } finally {
      setLoadingBanned(false);
    }
  }, [fetchWithTimeout, getAuthToken]);

  useEffect(() => {
    fetchAllData();
    fetchBannedUsers();
  }, [fetchAllData, fetchBannedUsers]);

  // ─── Note: Visibility change handler removed ───
  // Realtime subscriptions now handle instant state updates automatically.
  // No need to refresh all data when returning to the tab.
  // Fallback polling below catches any missed events if Realtime disconnects.

  // Keep the open user card in step with the refreshed list (it holds its own copy of the user).
  useEffect(() => {
    setSelectedUser(prev => {
      if (!prev) return prev;
      const fresh = allUsers.find(u => u.id === prev.id);
      return fresh && fresh !== prev ? { ...prev, ...fresh } : prev;
    });
  }, [allUsers]);

  // Refresh quietly when the admin returns to the app.
  useEffect(() => {
    const onVisible = () => { if (document.visibilityState === 'visible') fetchAllData(true); };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [fetchAllData]);

  // ─── Fallback polling for admin dashboard ───
  // Poll every 60s as a fallback for Realtime disconnections.
  useEffect(() => {
    const interval = setInterval(() => {
      fetchAllData(true); // silent background refresh
    }, 60000);
    return () => clearInterval(interval);
  }, [fetchAllData]);

  // ─── Realtime subscriptions for instant state updates ───
  useEffect(() => {
    // Subscribe to subjects table for instant create/update/delete
    const subjectsChannel = supabase
      .channel('admin-subjects-changes')
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'subjects' },
        (payload) => {
          const newRecord = payload.new as Subject | null;
          if (!newRecord) return;
          setAllSubjects(prev => {
            const exists = prev.some(s => s.id === newRecord.id);
            if (exists) return prev;
            return [newRecord, ...prev];
          });
        }
      )
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'subjects' },
        (payload) => {
          const newRecord = payload.new as Subject | null;
          if (!newRecord) return;
          setAllSubjects(prev => prev.map(s =>
            s.id === newRecord.id ? newRecord : s
          ));
        }
      )
      .on(
        'postgres_changes',
        { event: 'DELETE', schema: 'public', table: 'subjects' },
        (payload) => {
          const oldRecord = payload.old as { id: string } | null;
          if (!oldRecord) return;
          setAllSubjects(prev => prev.filter(s => s.id !== oldRecord.id));
          // Enrollment and course counts on the user cards depend on this course too.
          fetchAllData(true);
        }
      )
      .subscribe();

    // Subscribe to users table for instant user changes
    const usersChannel = supabase
      .channel('admin-users-changes')
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'users' },
        () => { fetchAllData(true); } // Full refetch for users (need batch API for profiles)
      )
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'users' },
        () => { fetchAllData(true); }
      )
      .on(
        'postgres_changes',
        { event: 'DELETE', schema: 'public', table: 'users' },
        () => { fetchAllData(true); }
      )
      .subscribe();

    // Subscribe to subject_students so enrollment/subscription count cards update live
    const enrollmentsChannel = supabase
      .channel('admin-subject-students-changes')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'subject_students' },
        () => { fetchAllData(true); }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(subjectsChannel);
      supabase.removeChannel(usersChannel);
      supabase.removeChannel(enrollmentsChannel);
    };
  }, [fetchAllData]);

  // ─── Loading timeout safety net ───
  // If loading takes too long (slow session hydration on mobile/PWA),
  // stop showing infinite loading spinner and show content with available data.
  useEffect(() => {
    if (!loadingData) return;
    const timeout = setTimeout(() => {
      console.warn('[AdminDashboard] Loading timeout (15s) — showing available data');
      setLoadingData(false);
    }, 15000);
    return () => clearTimeout(timeout);
  }, [loadingData]);

  // Update total submissions from scores
  useEffect(() => {
    setTotalSubmissions(scoreStats?.total ?? allScores.length);
  }, [allScores, scoreStats]);

  // -------------------------------------------------------
  // Section change handler
  // -------------------------------------------------------
  const handleSectionChange = (section: string) => {
    // Visits and downloads are one section with two tabs now. The old section id
    // still works: a saved link or a stored preference lands on the downloads tab.
    if (section === 'comments') setFeedbackTab('comments');
    const target = section === 'downloads' ? 'visits' : section === 'comments' ? 'complaints' : section;
    if (section === 'downloads') setVisitsTab('downloads');
    setActiveSection(target as AdminSection);
    storeSetAdminSection(target as AdminSection);
    // Fetch section-specific data
    if (section === 'banned' || section === 'users') fetchBannedUsers();
    if (section === 'announcements') fetchAnnouncements();
    if (section === 'reports') fetchUsageStats(usagePeriod);
    if (section === 'comments') fetchFlaggedComments();
  };

  // -------------------------------------------------------
  // Fetch usage statistics (reports section)
  // -------------------------------------------------------
  const fetchUsageStats = useCallback(async (period: 'day' | 'month' | 'year') => {
    setLoadingUsageStats(true);
    try {
      const token = await getAuthToken();
      if (!token) return;
      const res = await fetchWithTimeout(`/api/admin/usage-stats?period=${period}`, {
        headers: { 'Authorization': `Bearer ${token}` },
      });
      const result = await res.json();
      if (result.success && result.data) {
        setUsageStats(result.data);
      }
    } catch {
      // ignore
    } finally {
      setLoadingUsageStats(false);
    }
  }, [fetchWithTimeout, getAuthToken]);

  // Refetch usage stats when period changes (only if reports section is active)
  useEffect(() => {
    if (activeSection === 'reports') {
      fetchUsageStats(usagePeriod);
    }
  }, [usagePeriod, activeSection, fetchUsageStats]);

  // -------------------------------------------------------
  // Computed values
  // -------------------------------------------------------
  const studentCount = (userTotals.student ?? 0);
  const teacherCount = (userTotals.teacher ?? 0);
  const platformAdminCount = ((userTotals.admin ?? 0) + (userTotals.superadmin ?? 0));
  const agentCount = (userTotals.registration_agent ?? 0);
  const adminCount = (userTotals.admin ?? 0);
  const superadminCount = (userTotals.superadmin ?? 0);

  const avgPlatformScore = scoreStats
    ? scoreStats.avg
    : allScores.length > 0
      ? Math.round(allScores.reduce((sum, s) => sum + scorePercentage(s.score, s.total), 0) / allScores.length)
      : 0;
  const scoreBuckets = scoreStats ?? {
    total: allScores.length,
    excellent: allScores.filter((s) => scorePercentage(s.score, s.total) >= 90).length,
    veryGood: allScores.filter((s) => { const p = scorePercentage(s.score, s.total); return p >= 75 && p < 90; }).length,
    good: allScores.filter((s) => { const p = scorePercentage(s.score, s.total); return p >= 60 && p < 75; }).length,
    weak: allScores.filter((s) => scorePercentage(s.score, s.total) < 60).length,
  };

  // Users tab: server-side search + pagination (debounced), so it scales to thousands of accounts.
  useEffect(() => {
    const id = setTimeout(() => setDebouncedSearch(userSearch.trim()), 350);
    return () => clearTimeout(id);
  }, [userSearch]);
  useEffect(() => { setUserPage(1); }, [debouncedSearch, roleFilter, userSortOrder]);
  useEffect(() => {
    if (activeSection !== 'users') return;
    let cancelled = false;
    (async () => {
      setPagedLoading(true);
      try {
        const token = await getAuthToken();
        if (!token) return;
        const qs = new URLSearchParams({ page: String(userPage), pageSize: String(usersPerPage), role: roleFilter, sort: userSortOrder, q: debouncedSearch });
        const res = await fetchWithTimeout(`/api/admin/users-list?${qs}`, { headers: { Authorization: `Bearer ${token}` } }, 20000);
        const json = await res.json().catch(() => null);
        if (!cancelled && json?.success) {
          setPagedUsers(json.users as UserWithMeta[]);
          setPagedTotal(json.total as number);
        }
      } catch { /* keep the previous page on a transient error */ }
      finally { if (!cancelled) setPagedLoading(false); }
    })();
    return () => { cancelled = true; };
  }, [activeSection, userPage, roleFilter, userSortOrder, debouncedSearch, usersTick, getAuthToken, fetchWithTimeout]);

  // ─── Subject filter options ───
  const LEVEL_OPTIONS = [
    { value: t('admin.levelFirst'), label: t('admin.levelFirst') },
    { value: t('admin.levelSecond'), label: t('admin.levelSecond') },
    { value: t('admin.levelThird'), label: t('admin.levelThird') },
    { value: t('admin.levelFourth'), label: t('admin.levelFourth') },
    { value: t('admin.levelFifth'), label: t('admin.levelFifth') },
  ];

  const SUB_LEVEL_OPTIONS = [
    { value: t('admin.subLevelFirst'), label: t('admin.subLevelFirst') },
    { value: t('admin.subLevelSecond'), label: t('admin.subLevelSecond') },
  ];

  const mapSubLevel = (val: string | undefined): string | undefined => {
    if (!val) return val;
    if (val === t('admin.mapSubLevelFirst')) return t('admin.subLevelFirst');
    if (val === t('admin.mapSubLevelSecond')) return t('admin.subLevelSecond');
    return val;
  };

  const filteredSubjects = allSubjects.filter((s) => {
    const matchesSearch = !subjectSearch ||
      s.name.toLowerCase().includes(subjectSearch.toLowerCase()) ||
      (s.description || '').toLowerCase().includes(subjectSearch.toLowerCase());
    const matchesLevel = !subjectLevelFilter || s.level === subjectLevelFilter;
    const effectiveMatchesSubLevel = !subjectSubLevelFilter || mapSubLevel(s.sub_level) === subjectSubLevelFilter;
    return matchesSearch && matchesLevel && effectiveMatchesSubLevel;
  });

  // User growth per month (for reports section)
  const userGrowthByMonth = (() => {
    const monthMap: Record<string, number> = {};
    userDates.forEach((created) => {
      const date = new Date(created);
      const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
      monthMap[key] = (monthMap[key] || 0) + 1;
    });
    return Object.entries(monthMap)
      .sort(([a], [b]) => a.localeCompare(b))
      .slice(-6)
      .map(([month, count]) => ({
        month,
        count,
        label: new Date(month + '-01').toLocaleDateString(locale, { month: 'short', year: 'numeric' }),
      }));
  })();

  // -------------------------------------------------------
  // Delete user (with confirmation)
  // -------------------------------------------------------
  const handleDeleteUser = async (userId: string) => {
    setDeletingUserId(userId);
    try {
      const token = await getAuthToken();
      if (!token) { toast.error(t('auth.mustLogin')); return; }
      const res = await fetchWithTimeout('/api/admin/delete-user', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
        body: JSON.stringify({ userId }),
      }, 30000);
      let result;
      try { result = await res.json(); } catch {
        throw new Error(res.ok ? t('common.unexpectedError') : `HTTP ${res.status}`);
      }
      if (result.success) {
        toast.success(t('admin.userDeleted'));
        setUserDetailOpen(false);
        setConfirmDeleteUser(null);
        fetchAllData(true);
      } else {
        toast.error(result.error || t('common.unexpectedError'));
      }
    } catch (error) {
      const message = error instanceof Error && (error.message.includes('timeout') || error.message.includes('مهلة')) ? error.message : t('common.unexpectedError');
      toast.error(message);
    } finally {
      setDeletingUserId(null);
    }
  };

  // -------------------------------------------------------
  // Delete subject (with confirmation)
  // -------------------------------------------------------
  const handleDeleteSubject = async (subjectId: string) => {
    setDeletingSubjectId(subjectId);
    try {
      const token = await getAuthToken();
      if (!token) { toast.error(t('auth.mustLogin')); return; }
      const res = await fetchWithTimeout('/api/admin/delete-subject', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
        body: JSON.stringify({ subjectId }),
      }, 30000);
      let result;
      try { result = await res.json(); } catch {
        throw new Error(res.ok ? t('common.unexpectedError') : `HTTP ${res.status}`);
      }
      if (result.success) {
        toast.success(t('course.subjectDeleted'));
        setSubjectDetailOpen(false);
        fetchAllData(true);
      } else {
        toast.error(result.error || t('common.unexpectedError'));
      }
    } catch (error) {
      const message = error instanceof Error && (error.message.includes('timeout') || error.message.includes('مهلة')) ? error.message : t('common.unexpectedError');
      toast.error(message);
    } finally {
      setDeletingSubjectId(null);
    }
  };

  // Admin suspend/activate subject (reuses the shared subject-pause API)
  const handleToggleSubjectPause = async (subject: Subject) => {
    setTogglingPauseSubjectId(subject.id);
    const newPaused = !subject.is_paused;
    try {
      const token = await getAuthToken();
      if (!token) { toast.error(t('auth.mustLogin')); return; }
      const res = await fetchWithTimeout('/api/subject-pause', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
        body: JSON.stringify({ subjectId: subject.id, isPaused: newPaused }),
      }, 15000);
      let result;
      try { result = await res.json(); } catch { result = null; }
      if (res.ok && result?.success) {
        setAllSubjects((prev) => prev.map((x) => (x.id === subject.id ? { ...x, is_paused: newPaused } : x)));
        setSelectedSubject((prev) => (prev && prev.id === subject.id ? { ...prev, is_paused: newPaused } : prev));
        if (typeof window !== 'undefined') {
          try {
            const bc = new BroadcastChannel('subject-pause-sync');
            bc.postMessage({ subjectId: subject.id, isPaused: newPaused });
            bc.close();
          } catch { /* BroadcastChannel not supported */ }
          window.dispatchEvent(new CustomEvent('subject-pause-changed', { detail: { subjectId: subject.id, isPaused: newPaused } }));
        }
        toast.success(newPaused ? t('course.toastSubjectPaused') : t('course.toastSubjectActivated'));
      } else {
        toast.error((result && result.error) || (newPaused ? t('course.toastSubjectPauseFailed') : t('course.toastSubjectActivateFailed')));
      }
    } catch {
      toast.error(t('common.unexpectedError'));
    } finally {
      setTogglingPauseSubjectId(null);
    }
  };


  const [statusBusy, setStatusBusy] = useState(false);
  // Account status (ACTIVE / PENDING / BLOCKED). BLOCKED = the existing ban flow.
  const handleSetAccountStatus = async (userId: string, email: string, status: 'active' | 'pending', banId?: string) => {
    setStatusBusy(true);
    try {
      const token = await getAuthToken();
      if (!token) { toast.error(t('auth.mustLogin')); return; }
      const headers = { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` };
      if (banId) {
        const ub = await fetchWithTimeout('/api/admin/unban-user', { method: 'POST', headers, body: JSON.stringify({ email, banId }) });
        const ubj = await ub.json();
        if (!ubj.success) { toast.error(ubj.error || t('common.unexpectedError')); return; }
      }
      const res = await fetchWithTimeout(`/api/admin/users/${userId}/status`, { method: 'POST', headers, body: JSON.stringify({ status }) });
      const result = await res.json();
      if (result.success) {
        toast.success(t('admin.accountStatusUpdated'));
        setSelectedUser((prev) => prev ? { ...prev, account_status: status } as UserWithMeta : prev);
        fetchBannedUsers();
        fetchAllData(true);
      } else {
        toast.error(result.error || t('common.unexpectedError'));
      }
    } catch {
      toast.error(t('common.unexpectedError'));
    } finally {
      setStatusBusy(false);
    }
  };

  const handleUnbanUser = async (email: string, banId?: string) => {
    setUnbanningEmail(email);
    try {
      const token = await getAuthToken();
      if (!token) {
        toast.error(t('auth.mustLogin'));
        return;
      }
      const res = await fetchWithTimeout('/api/admin/unban-user', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
        body: JSON.stringify({ email, banId }),
      });
      const result = await res.json();
      if (result.success) {
        toast.success(t('admin.userUnbanned'));
        fetchBannedUsers();
      } else {
        toast.error(result.error || t('common.unexpectedError'));
      }
    } catch (error) {
      const message = error instanceof Error && (error.message.includes('timeout') || error.message.includes('مهلة')) ? error.message : t('common.unexpectedError');
      toast.error(message);
    } finally {
      setUnbanningEmail(null);
    }
  };

  // -------------------------------------------------------
  // Ban user handler
  // -------------------------------------------------------
  const handleSignOutAllDevices = async (userId: string, userName: string) => {
    const ok = window.confirm(t('admin.signOutAllConfirm', { name: userName }));
    if (!ok) return;
    setSigningOutAllId(userId);
    try {
      const token = await getAuthToken();
      if (!token) { toast.error(t('auth.mustLogin')); return; }
      const headers = { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` };
      const res = await fetchWithTimeout(`/api/admin/users/${userId}/sign-out-all`, { method: 'POST', headers });
      const json = await res.json();
      if (!json.success) { toast.error(json.error || t('common.unexpectedError')); return; }
      toast.success(t('admin.signOutAllDone', { name: userName }));
    } catch {
      toast.error(t('common.unexpectedError'));
    } finally {
      setSigningOutAllId(null);
    }
  };

  const handleBanUser = async () => {
    if (!selectedUser && !banningUserId) return;

    const targetUserId = selectedUser?.id || banningUserId;
    if (!targetUserId) return;

    // Calculate ban_until based on duration
    let banUntil: string | null = null;
    if (banDuration === '1day') {
      banUntil = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    } else if (banDuration === '1week') {
      banUntil = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    } else if (banDuration === '1month') {
      const d = new Date();
      d.setMonth(d.getMonth() + 1);
      banUntil = d.toISOString();
    } else if (banDuration === 'custom' && banCustomDate) {
      banUntil = new Date(banCustomDate).toISOString();
    }
    // permanent -> banUntil stays null

    setBanningUserId(targetUserId);
    try {
      const token = await getAuthToken();
      if (!token) {
        toast.error(t('auth.mustLogin'));
        return;
      }
      const res = await fetchWithTimeout('/api/admin/ban-user', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
        body: JSON.stringify({
          userId: targetUserId,
          reason: banReason.trim() || undefined,
          banUntil,
          bannedBy: profile.id,
        }),
      }, 20000);
      let result;
      try {
        result = await res.json();
      } catch {
        throw new Error(res.ok ? t('common.unexpectedError') : t('serverErrorWithStatus', { status: res.status }));
      }
      if (result.success) {
        toast.success(banUntil ? t('admin.banTemporarySuccess') : t('admin.banPermanentSuccess'));
        setBanDialogOpen(false);
        setBanReason('');
        setBanDuration('permanent');
        setBanCustomDate('');
        setUserDetailOpen(false);
        fetchBannedUsers();
        fetchAllData(true);
      } else {
        toast.error(result.error || t('admin.toastBanFailed'));
      }
    } catch (error) {
      const message = error instanceof Error && (error.message.includes('timeout') || error.message.includes('مهلة')) ? error.message : t('common.unexpectedError');
      toast.error(message);
    } finally {
      setBanningUserId(null);
    }
  };

  // -------------------------------------------------------
  // Fetch announcements
  // -------------------------------------------------------
  const fetchAnnouncements = useCallback(async () => {
    setLoadingAnnouncements(true);
    try {
      const token = await getAuthToken();
      if (!token) return;
      const res = await fetchWithTimeout('/api/admin/announcements', {
        headers: { 'Authorization': `Bearer ${token}` },
      });
      const result = await res.json();
      if (result.success && result.data) {
        setAnnouncements(result.data as Announcement[]);
      }
    } catch {
      // ignore
    } finally {
      setLoadingAnnouncements(false);
    }
  }, [fetchWithTimeout, getAuthToken]);

  const handleCreateAnnouncement = async () => {
    if (!newAnnTitle.trim() || !newAnnContent.trim()) {
      toast.error(t('admin.toastTitleContentRequired'));
      return;
    }
    setCreatingAnnouncement(true);
    try {
      const token = await getAuthToken();
      if (!token) {
        toast.error(t('auth.mustLogin'));
        return;
      }
      const res = await fetchWithTimeout('/api/admin/announcements', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
        body: JSON.stringify({
          title: newAnnTitle.trim(),
          content: newAnnContent.trim(),
          priority: newAnnPriority,
          created_by: profile.id,
        }),
      });
      const result = await res.json();
      if (result.success) {
        toast.success(t('admin.toastAnnouncementCreated'));
        setCreateAnnouncementOpen(false);
        setNewAnnTitle('');
        setNewAnnContent('');
        setNewAnnPriority('normal');
        fetchAnnouncements();
      } else {
        toast.error(result.error || t('admin.toastAnnouncementCreateFailed'));
      }
    } catch (error) {
      const message = error instanceof Error && (error.message.includes('timeout') || error.message.includes('مهلة')) ? error.message : t('common.unexpectedError');
      toast.error(message);
    } finally {
      setCreatingAnnouncement(false);
    }
  };

  const handleToggleAnnouncement = async (id: string, isActive: boolean) => {
    try {
      const token = await getAuthToken();
      if (!token) {
        toast.error(t('admin.toastNoSessionShort'));
        return;
      }
      const res = await fetchWithTimeout('/api/admin/announcements', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
        body: JSON.stringify({ id, is_active: !isActive }),
      });
      const result = await res.json();
      if (result.success) {
        toast.success(isActive ? t('admin.toastAnnouncementPaused') : t('admin.toastAnnouncementResumed'));
        fetchAnnouncements();
      } else {
        toast.error(result.error || t('admin.toastAnnouncementToggleFailed'));
      }
    } catch (error) {
      const message = error instanceof Error && (error.message.includes('timeout') || error.message.includes('مهلة')) ? error.message : t('common.unexpectedError');
      toast.error(message);
    }
  };

  const handleDeleteAnnouncement = async (id: string) => {
    setDeletingAnnouncementId(id);
    try {
      const token = await getAuthToken();
      if (!token) {
        toast.error(t('admin.toastNoSessionShort'));
        return;
      }
      const res = await fetchWithTimeout('/api/admin/announcements', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
        body: JSON.stringify({ id }),
      });
      const result = await res.json();
      if (result.success) {
        toast.success(t('admin.toastAnnouncementDeleted'));
        fetchAnnouncements();
      } else {
        toast.error(result.error || t('admin.toastAnnouncementDeleteFailed'));
      }
    } catch (error) {
      const message = error instanceof Error && (error.message.includes('timeout') || error.message.includes('مهلة')) ? error.message : t('common.unexpectedError');
      toast.error(message);
    } finally {
      setDeletingAnnouncementId(null);
    }
  };

  // -------------------------------------------------------
  // View subject detail
  // -------------------------------------------------------
  const handleViewSubject = async (subject: Subject) => {
    setSelectedSubject(subject);
    setSubjectDetailOpen(true);
    setLoadingSubjectDetail(true);

    try {
      const token = await getAuthToken();
      if (!token) {
        setSubjectTeacher(null);
        setSubjectStudents([]);
        return;
      }
      const res = await fetchWithTimeout(`/api/admin/subject-detail?subjectId=${subject.id}`, {
        headers: { 'Authorization': `Bearer ${token}` },
      });
      const result = await res.json();
      if (result.success && result.data) {
        setSubjectTeacher((result.data.teacher as UserProfile) || null);
        setSubjectStudents((result.data.students as UserProfile[]) || []);
      } else {
        setSubjectTeacher(null);
        setSubjectStudents([]);
      }
    } catch {
      setSubjectTeacher(null);
      setSubjectStudents([]);
    } finally {
      setLoadingSubjectDetail(false);
    }
  };

  // -------------------------------------------------------
  // Excel export (reports section)
  // -------------------------------------------------------
  const handleExportReport = async () => {
    try {
      const overviewRows: Array<Array<string | number>> = [
        [t('admin.statTotalUsers'), userTotals.total],
        [t('admin.statStudents'), studentCount],
        [t('admin.statTeachers'), teacherCount],
        [t('admin.supervisors'), adminCount],
        [t('roles.superadmin'), superadminCount],
        [t('admin.subjectsTitle'), allSubjects.length],
        [t('admin.totalQuizzes'), totalQuizzes],
        [t('admin.totalSubmissions'), totalSubmissions],
        [t('admin.avgScore'), `${avgPlatformScore}%`],
      ];

      const exportedUsers: UserWithMeta[] = [];
      {
        const token = await getAuthToken();
        for (let pg = 1; pg <= 50 && token; pg++) {
          const r = await fetchWithTimeout(`/api/admin/users-list?export=1&pageSize=1000&page=${pg}`, { headers: { Authorization: `Bearer ${token}` } }, 30000);
          const j = await r.json().catch(() => null);
          if (!j?.success) break;
          exportedUsers.push(...(j.users as UserWithMeta[]));
          if (exportedUsers.length >= j.total) break;
        }
      }

      const sheets = [
        {
          name: t('admin.excelOverviewSheet'),
          headers: [t('admin.excelIndicator'), t('admin.excelValue')],
          rows: overviewRows,
        },
        {
          name: t('nav.users'),
          headers: [tc('name'), tc('email'), tc('role'), tc('registrationDate')],
          rows: exportedUsers.map((u) => [u.name, u.email, getRoleLabel(u.role, t), formatDate(u.created_at)]),
        },
        {
          name: t('nav.subjects'),
          headers: [t('admin.excelSubjectName'), t('admin.excelDescription'), t('admin.excelTeacherCol'), t('admin.excelCreationDateCol')],
          rows: allSubjects.map((sub) => {
            const teacher = allUsers.find((u) => u.id === sub.teacher_id);
            return [sub.name, sub.description || '—', teacher?.name || t('admin.unknown'), formatDate(sub.created_at)];
          }),
        },
      ];
      if (allScores.length > 0) {
        sheets.push({
          name: t('admin.excelResultsSheet'),
          headers: [t('admin.excelQuizTitleCol'), t('admin.excelScoreCol'), t('admin.excelPercentageCol'), t('admin.excelCompletionDateCol')],
          rows: allScores.map((sc) => [sc.quiz_title, `${sc.score}/${sc.total}`, `${scorePercentage(sc.score, sc.total)}%`, formatDate(sc.completed_at)]),
        });
      }

      await downloadXlsx({
        fileName: `${t('admin.excelPlatformReport')}_${new Date().toISOString().split('T')[0]}.xlsx`,
        title: t('admin.excelPlatformReport'),
        lang: locale === 'ar' ? 'ar' : 'en',
        sheets,
      });
      toast.success(t('admin.toastExportSuccess'));
    } catch {
      toast.error(t('admin.toastExportFailed'));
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
    const { data: { session } } = await supabase.auth.getSession();
    if (!session) {
      throw new Error(t('admin.toastNoSessionShort'));
    }

    // Call the server-side API to delete the account from the database
    const res = await fetch('/api/auth/delete-account', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${session.access_token}`,
      },
    });

    const data = await res.json();
    if (!res.ok || !data.success) {
      throw new Error(data.error || t('admin.toastDeleteAccountFailed'));
    }

    // Sign out after successful deletion
    await authSignOut();
  };

  // One trend line per stat card, built from the same rows the figure counts:
  // cumulative totals over the last 12 months, so the last point equals the number above it.
  const statSeries = useMemo(() => {
    const of = (roles: string[]) => cumulativeByMonth(roles.flatMap((r) => roleDates[r] ?? []));
    return {
      users: cumulativeByMonth(userDates),
      teachers: of(['teacher']),
      students: of(['student']),
      staff: of(['admin', 'superadmin', 'registration_agent']),
      lessons: cumulativeByMonth(lessonDates),
      videos: cumulativeByMonth(videoDates),
      banned: cumulativeByMonth(bannedUsers.map((b) => (b as { created_at?: string }).created_at ?? null)),
    };
  }, [userDates, roleDates, lessonDates, videoDates, bannedUsers]);

  // -------------------------------------------------------
  // Render: Loading
  // -------------------------------------------------------
  const renderLoading = () => (
    <SectionSkeleton />
  );

  // -------------------------------------------------------
  // Render: Dashboard Section
  // -------------------------------------------------------
  const renderDashboard = () => (
    <motion.div variants={containerVariants} initial="hidden" animate="visible" className="space-y-6">
      {/* Header */}
      <motion.div variants={itemVariants}>
        <h2 className="text-2xl font-bold text-foreground">
          {profile.role === 'superadmin' ? t('admin.dashboardLabel') : t('admin.dashboardLabel')}
        </h2>
        <p className="mt-1 text-xs text-muted-foreground">{t('admin.dashboardPeriod')}</p>
      </motion.div>

      {/* Stats row */}
      <motion.div variants={itemVariants} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div>
          <StatCard
            icon={<Users className="h-5 w-5" />}
            label={t('admin.statTotalUsers')}
            value={userTotals.total}
            primary
            sparkline={<Sparkline values={statSeries.users} tone="invert" />}
          />
        </div>
        <StatCard
          icon={<GraduationCap className="h-5 w-5" />}
          label={t('admin.statTeachers')}
          value={teacherCount}
          color="teal"
          sparkline={<Sparkline values={statSeries.teachers} />}
        />
        <StatCard
          icon={<Users className="h-5 w-5" />}
          label={t('admin.statStudents')}
          value={studentCount}
          color="amber"
          sparkline={<Sparkline values={statSeries.students} />}
        />
        <StatCard
          icon={<BookOpen className="h-5 w-5" />}
          label={t('admin.statLessons')}
          value={totalLessons}
          color="teal"
          sparkline={<Sparkline values={statSeries.lessons} />}
        />
        <StatCard
          icon={<Video className="h-5 w-5" />}
          label={t('admin.statVideos')}
          value={totalVideos}
          color="violet"
          sparkline={<Sparkline values={statSeries.videos} />}
        />
        <StatCard
          icon={<ShieldCheck className="h-5 w-5" />}
          label={t('admin.statAdminsAgents')}
          value={(
            <span className="flex flex-nowrap items-baseline gap-x-2 sm:gap-x-3 text-base sm:text-xl font-bold leading-tight">
              <span className="flex items-baseline gap-1">
                <span>{platformAdminCount}</span>
                <span className="text-[11px] font-normal opacity-90">{t('admin.statAdminUnit')}</span>
              </span>
              <span className="flex items-baseline gap-1 border-s border-white/50 ps-2 sm:ps-3">
                <span>{agentCount}</span>
                <span className="text-[11px] font-normal opacity-90">{t('admin.statAgentUnit')}</span>
              </span>
            </span>
          )}
          color="sky"
          sparkline={<Sparkline values={statSeries.staff} />}
        />
        <DownloadsStatCard onOpen={() => handleSectionChange('downloads')} />
        <div onClick={() => setActiveSection('banned')} className="cursor-pointer">
          <StatCard
            icon={<Ban className="h-5 w-5" />}
            label={t('admin.statBanned')}
            value={bannedUsers.filter(b => b.is_active !== false && (!b.ban_until || new Date(b.ban_until) > new Date())).length}
            color="rose"
            sparkline={<Sparkline values={statSeries.banned} />}
          />
        </div>
      </motion.div>

      {/* Two columns: 2/3 + 1/3 */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Recent users table (2/3) */}
        <motion.div variants={itemVariants} className="lg:col-span-2">
          <div className="rounded-xl border bg-card shadow-sm overflow-hidden">
            <div className="flex items-center justify-between border-b p-4">
              <h3 className="font-semibold text-foreground flex items-center gap-2">
                <UserCircle className="h-4 w-4 text-sky-700 dark:text-foreground" />
                {t('admin.latestUsers')}
              </h3>
              <button
                onClick={() => setActiveSection('users')}
                className="text-xs text-sky-700 dark:text-foreground hover:text-sky-800 dark:hover:text-foreground font-medium flex items-center gap-1"
              >
                {t('common.viewAll')}
                <ChevronLeft className="h-3 w-3" />
              </button>
            </div>
            <div className="max-h-96 overflow-y-auto custom-scrollbar">
              {userTotals.total === 0 ? (
                <div className="p-6 text-center text-muted-foreground text-sm">
                  {t('admin.noUsersYet')}
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full">
                    <thead className="bg-muted/50 sticky top-0">
                      <tr className="text-xs text-muted-foreground">
                        <th className="text-end font-medium p-3">{t('common.name')}</th>
                        <th className="text-end font-medium p-3 hidden sm:table-cell">{t('common.email')}</th>
                        <th className="text-end font-medium p-3">{t('common.role')}</th>
                        <th className="text-end font-medium p-3 hidden md:table-cell">{t('admin.registrationDateLabel')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {recentUsers.map((user) => (
                        <tr key={user.id} className="hover:bg-muted/30 transition-colors">
                          <td className="p-3">
                            <UserLink
                              userId={user.id}
                              name={user.name}
                              avatarUrl={user.avatar_url}
                              role={user.role}
                              gender={user.gender}
                              titleId={user.title_id}
                              size="xs"
                              showAvatar={true}
                              showRole={false}
                              showUsername={false}
                            />
                          </td>
                          <td className="p-3 hidden sm:table-cell">
                            <span className="text-sm text-muted-foreground truncate max-w-[180px] block">{user.email}</span>
                            {(user as { student_code?: string | null }).student_code && (
                              <span className="text-[10px] font-mono text-sky-600 dark:text-foreground">{t('admin.studentCodeLabel', { code: (user as { student_code?: string | null }).student_code || '' })}</span>
                            )}
                          </td>
                          <td className="p-3">
                            <span className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-bold border ${getRoleBadgeClass(user.role)}`}>
                              {getRoleLabel(user.role, t)}
                            </span>
                          </td>
                          <td className="p-3 hidden md:table-cell">
                            <span className="text-xs text-muted-foreground flex items-center gap-1">
                              <Calendar className="h-3 w-3" />
                              {formatDate(user.created_at)}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </motion.div>

        {/* Platform stats summary (1/3) */}
        <motion.div variants={itemVariants}>
          <div className="rounded-xl border bg-card shadow-sm overflow-hidden">
            <div className="flex items-center justify-between border-b p-4">
              <h3 className="font-semibold text-foreground flex items-center gap-2">
                <BarChart3 className="h-4 w-4 text-sky-700 dark:text-foreground" />
                {t('admin.platformStats')}
              </h3>
            </div>
            <div className="p-5 space-y-4">
              {/* Total quizzes */}
              <div className="flex items-center gap-3">
                <div className="flex h-8 w-8 shrink-0 items-center justify-center">
                  <ClipboardList className="h-4 w-4 text-teal-700 dark:text-teal-400" />
                </div>
                <div className="flex-1">
                  <p className="text-xs text-muted-foreground">{t('admin.totalQuizzes')}</p>
                  <p className="text-sm font-bold text-foreground">{totalQuizzes}</p>
                </div>
              </div>

              {/* Total lessons */}
              <div className="flex items-center gap-3">
                <div className="flex h-8 w-8 shrink-0 items-center justify-center">
                  <BookOpen className="h-4 w-4 text-teal-700 dark:text-teal-400" />
                </div>
                <div className="flex-1">
                  <p className="text-xs text-muted-foreground">{t('admin.totalLessons')}</p>
                  <p className="text-sm font-bold text-foreground">{totalLessons}</p>
                </div>
              </div>

              {/* Total submissions */}
              <div className="flex items-center gap-3">
                <div className="flex h-8 w-8 shrink-0 items-center justify-center">
                  <Award className="h-4 w-4 text-teal-700 dark:text-teal-400" />
                </div>
                <div className="flex-1">
                  <p className="text-xs text-muted-foreground">{t('admin.totalSubmissions')}</p>
                  <p className="text-sm font-bold text-foreground">{totalSubmissions}</p>
                </div>
              </div>

              {/* Active subjects */}
              <div className="flex items-center gap-3">
                <div className="flex h-8 w-8 shrink-0 items-center justify-center">
                  <BookOpen className="h-4 w-4 text-teal-700 dark:text-teal-400" />
                </div>
                <div className="flex-1">
                  <p className="text-xs text-muted-foreground">{t('admin.activeSubjects')}</p>
                  <p className="text-sm font-bold text-foreground">{allSubjects.length}</p>
                </div>
              </div>

              {/* Average score */}
              <div className="flex items-center gap-3">
                <div className="flex h-8 w-8 shrink-0 items-center justify-center">
                  <TrendingUp className="h-4 w-4 text-teal-700 dark:text-teal-400" />
                </div>
                <div className="flex-1">
                  <p className="text-xs text-muted-foreground">{t('admin.avgScore')}</p>
                  <p className="text-sm font-bold text-foreground">{avgPlatformScore}%</p>
                </div>
              </div>

              {/* User distribution */}
              <div className="pt-2 border-t">
                <p className="text-sm font-medium text-foreground mb-3">{t('admin.userDistribution')}</p>
                <div className="space-y-2">
                  <div className="flex items-center gap-3">
                    <div className="h-3 w-3 rounded-full bg-blue-500 dark:bg-white/10 dark:border dark:border-border" />
                    <span className="text-sm text-muted-foreground flex-1">{t('roles.student')}</span>
                    <span className="text-sm font-bold text-foreground">{studentCount}</span>
                  </div>
                  <div className="flex items-center gap-3">
                    <div className="h-3 w-3 rounded-full bg-sky-600 dark:bg-white/10 dark:border dark:border-border" />
                    <span className="text-sm text-muted-foreground flex-1">{t('roles.teacher')}</span>
                    <span className="text-sm font-bold text-foreground">{teacherCount}</span>
                  </div>
                  <div className="flex items-center gap-3">
                    <div className="h-3 w-3 rounded-full bg-teal-500 dark:bg-white/10 dark:border dark:border-border" />
                    <span className="text-sm text-muted-foreground flex-1">{t('admin.supervisors')}</span>
                    <span className="text-sm font-bold text-foreground">{adminCount}</span>
                  </div>
                  <div className="flex items-center gap-3">
                    <div className="h-3 w-3 rounded-full bg-amber-500 dark:bg-white/10 dark:border dark:border-border" />
                    <span className="text-sm text-muted-foreground flex-1">{t('roles.superadmin')}</span>
                    <span className="text-sm font-bold text-foreground">{superadminCount}</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </motion.div>
      </div>
    </motion.div>
  );

  // -------------------------------------------------------
  // Render: Users Section
  // -------------------------------------------------------
  // Check if user is self (admin/supervisor viewing themselves)
  const isSelf = (userId: string) => userId === profile.id;

  const renderUsers = () => {
    // Pagination
    const totalPages = Math.max(1, Math.ceil(pagedTotal / usersPerPage));
    const paginatedUsers = pagedUsers;

    return (
    <motion.div variants={containerVariants} initial="hidden" animate="visible" className="space-y-6">
      {/* Header */}
      <motion.div variants={itemVariants} className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-foreground">{t('admin.usersTitle')}</h2>
          <p className="text-muted-foreground mt-1">{t('admin.manageUsersDesc')}</p>
        </div>
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Users className="h-4 w-4" />
            <span>{t('admin.usersCount', { count: pagedTotal })}</span>
          </div>
          {/* Sort toggle */}
          <button
            onClick={() => { setUserSortOrder(prev => prev === 'newest' ? 'oldest' : 'newest'); setUserPage(1); }}
            className="flex items-center gap-1.5 rounded-lg border bg-muted/50 px-2.5 py-1.5 text-xs font-medium text-muted-foreground hover:text-foreground transition-colors"
            title={userSortOrder === 'newest' ? t('admin.sortNewest') : t('admin.sortOldest')}
          >
            <ArrowUpDown className="h-3.5 w-3.5" />
            {userSortOrder === 'newest' ? t('admin.newest') : t('admin.oldest')}
          </button>
        </div>
      </motion.div>

      {/* Search and filter */}
      <motion.div variants={itemVariants} className="flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="absolute end-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <input
            type="text"
            value={userSearch}
            onChange={(e) => { setUserSearch(e.target.value); setUserPage(1); }}
            placeholder={t("admin.searchUsers")}
            className="w-full rounded-lg border bg-background pe-10 ps-3 py-2.5 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-sky-600/30 focus:border-sky-600 transition-colors"
            dir={direction}
          />
        </div>
        <div className="flex gap-2 flex-wrap">
          {(['all', 'student', 'registration_agent', 'teacher', 'admin', 'superadmin'] as const).map((role) => (
            <button
              key={role}
              onClick={() => { setRoleFilter(role); setUserPage(1); }}
              className={`rounded-lg border px-3 py-2 text-xs font-medium transition-all whitespace-nowrap ${
                roleFilter === role
                  ? 'border-sky-600 bg-sky-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-sky-800 dark:text-foreground'
                  : 'border-border text-muted-foreground hover:bg-muted/50'
              }`}
            >
              {role === 'all' ? tc('all') : getRoleLabel(role, t)}
            </button>
          ))}
        </div>
      </motion.div>

      {/* Pagination top */}
      {totalPages > 1 && (
        <motion.div variants={itemVariants} className="flex items-center justify-center gap-1.5">
          <button
            onClick={() => setUserPage(p => Math.max(1, p - 1))}
            disabled={userPage === 1}
            className="flex items-center justify-center h-8 w-8 rounded-lg border text-xs font-medium hover:bg-muted/50 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
          {Array.from({ length: totalPages }, (_, i) => i + 1)
            .filter(p => p === 1 || p === totalPages || Math.abs(p - userPage) <= 1)
            .reduce<(number | string)[]>((acc, p, idx, arr) => {
              if (idx > 0 && p - (arr[idx - 1] as number) > 1) acc.push('...');
              acc.push(p);
              return acc;
            }, [])
            .map((item, idx) =>
              typeof item === 'string' ? (
                <span key={`ellipsis-${idx}`} className="flex items-center justify-center h-8 w-8 text-xs text-muted-foreground">...</span>
              ) : (
                <button
                  key={item}
                  onClick={() => setUserPage(item)}
                  className={`flex items-center justify-center h-8 w-8 rounded-lg border text-xs font-medium transition-colors ${
                    userPage === item
                      ? 'bg-sky-700 text-white border-sky-700 dark:bg-sky-700 dark:text-white'
                      : 'hover:bg-muted/50 text-muted-foreground'
                  }`}
                >
                  {item}
                </button>
              )
            )}
          <button
            onClick={() => setUserPage(p => Math.min(totalPages, p + 1))}
            disabled={userPage === totalPages}
            className="flex items-center justify-center h-8 w-8 rounded-lg border text-xs font-medium hover:bg-muted/50 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
        </motion.div>
      )}

      {/* Users display - Cards only */}
      {pagedTotal === 0 && !pagedLoading ? (
        <motion.div
          variants={itemVariants}
          className="flex flex-col items-center justify-center rounded-xl border border-dashed border-sky-300 bg-sky-50/30 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm py-16 dark:border-border"
        >
          <div className="flex h-16 w-16 items-center justify-center rounded-full bg-sky-100 dark:bg-white/15 dark:border dark:border-border mb-4">
            <Users className="h-8 w-8 text-sky-700 dark:text-foreground" />
          </div>
          <p className="text-lg font-semibold text-foreground mb-1">
            {userSearch || roleFilter !== 'all' ? t('admin.noSearchResults') : t('admin.noUsers')}
          </p>
          <p className="text-sm text-muted-foreground">
            {userSearch || roleFilter !== 'all' ? t('common.tryDifferentSearch') : t('admin.noUsersRegistered')}
          </p>
        </motion.div>
      ) : (
        <motion.div variants={containerVariants} className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {paginatedUsers.map((user) => (
            <motion.div key={user.id} variants={itemVariants} {...cardHover}>
              <div
                className={`group relative rounded-xl border-2 bg-card dark:bg-none dark:bg-card/60 dark:backdrop-blur-md shadow-sm hover:shadow-md transition-all cursor-pointer overflow-hidden ${getRoleCardClass(user.role)}`}
                onClick={() => {
                  setSelectedUser(user);
                  setUserDetailOpen(true);
                  if (bannedUsers.length === 0) fetchBannedUsers();
                }}
              >
                {/* Accent top bar */}
                <div className={`h-1 w-full ${getRoleAccentClass(user.role)}`} />
                <div className="p-3 sm:p-4">
                  <div className="flex items-center gap-3 mb-3">
                    <UserAvatar name={user.name} avatarUrl={user.avatar_url} size="sm" />
                    <div className="flex-1 min-w-0">
                      <span className="text-sm font-medium text-foreground truncate block">
                        {formatNameWithTitle(user.name, user.role, user.gender, user.title_id, t)}
                      </span>
                      <span className="text-xs text-muted-foreground truncate block mt-0.5">{user.email}</span>
                    </div>
                  </div>

                  <div className="flex items-center justify-between mb-2">
                    <div className="flex items-center gap-1.5">
                      <span className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-bold border ${getRoleBadgeClass(user.role)}`}>
                        {getRoleLabel(user.role, t)}
                      </span>
                      {bannedUsers.some(b => b.email === user.email && b.is_active !== false && (!b.ban_until || new Date(b.ban_until) > new Date())) && (
                        <span className="inline-flex rounded-full px-2 py-0.5 text-[10px] font-bold border bg-rose-100 text-rose-700 border-rose-200 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/30">
                          {t('admin.bannedLabel')}
                        </span>
                      )}
                    </div>
                    <span className="text-xs text-muted-foreground flex items-center gap-1" title={formatDateTime(user.created_at)}>
                      <Clock className="h-3 w-3" />
                      {formatDateTime(user.created_at)}
                    </span>
                  </div>

                  {/* Stats row */}
                  {(user.role === 'teacher' || user.role === 'student') && (
                    <div className="flex items-center gap-2 pt-2 border-t border-border/50">
                      {user.role === 'teacher' && (
                        <>
                          <span className="inline-flex items-center gap-1 text-[11px] text-teal-700 bg-teal-50 dark:text-foreground/80 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm dark:border dark:border-border rounded-md px-1.5 py-0.5">
                            <BookOpen className="h-3 w-3" />
                            {t('admin.subjectCount', { count: user.subjectCount ?? 0 })}
                          </span>
                          <span className="inline-flex items-center gap-1 text-[11px] text-teal-600 bg-teal-50 dark:text-foreground/80 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm dark:border dark:border-border rounded-md px-1.5 py-0.5">
                            <Users className="h-3 w-3" />
                            {t('admin.studentCount', { count: user.studentCount ?? 0 })}
                          </span>
                        </>
                      )}
                      {user.role === 'student' && (
                        <>
                          <span className="inline-flex items-center gap-1 text-[11px] text-teal-700 bg-teal-50 dark:text-foreground/80 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm dark:border dark:border-border rounded-md px-1.5 py-0.5">
                            <BookOpen className="h-3 w-3" />
                            {t('admin.subjectCount', { count: user.subjectCount ?? 0 })}
                          </span>
                          <span className="inline-flex items-center gap-1 text-[11px] text-sky-700 bg-sky-50 dark:text-foreground/80 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm dark:border dark:border-border rounded-md px-1.5 py-0.5">
                            <GraduationCap className="h-3 w-3" />
                            {t('admin.teacherCount', { count: user.teacherCount ?? 0 })}
                          </span>
                        </>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </motion.div>
          ))}
        </motion.div>
      )}

      {/* User detail modal */}
      <AnimatePresence>
        {userDetailOpen && selectedUser && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, pointerEvents: 'none' as const }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4"
            onClick={() => {
              if (!deletingUserId) setUserDetailOpen(false);
            }}
          >
            <motion.div
              initial={{ scale: 0.95, opacity: 0, y: 10 }}
              animate={{ scale: 1, opacity: 1, y: 0 }}
              exit={{ scale: 0.95, opacity: 0, y: 10, pointerEvents: 'none' as const }}
              transition={{ type: 'spring', stiffness: 400, damping: 30 }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-md max-h-[85vh] overflow-y-auto rounded-2xl border bg-background shadow-xl"
              dir={direction}
            >
              {/* Header */}
              <div className="flex items-center justify-between border-b p-5">
                <div className="flex items-center gap-3">
                  <UserAvatar name={selectedUser.name} avatarUrl={selectedUser.avatar_url} size="lg" />
                  <div>
                    <span className="text-base font-semibold text-foreground block">
                      {formatNameWithTitle(selectedUser.name, selectedUser.role, selectedUser.gender, selectedUser.title_id, t)}
                    </span>
                    <span className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-bold border ${getRoleBadgeClass(selectedUser.role)}`}>
                      {getRoleLabel(selectedUser.role, t)}
                    </span>
                  </div>
                </div>
                <button
                  onClick={() => setUserDetailOpen(false)}
                  className="flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted transition-colors"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {/* Body */}
              <div className="p-5 space-y-4">
                <div className="space-y-3">
                  <div className="flex items-center gap-3">
                    <Mail className="h-4 w-4 text-muted-foreground shrink-0" />
                    <span className="text-sm text-foreground">{selectedUser.email}</span>
                  </div>
                  {selectedUser.phone && (
                    <div className="flex items-center gap-3">
                      <Phone className="h-4 w-4 text-muted-foreground shrink-0" />
                      <a href={`tel:${selectedUser.phone}`} dir="ltr" className="text-sm text-foreground">{selectedUser.phone}</a>
                    </div>
                  )}
                  <div className="flex items-center gap-3">
                    <Calendar className="h-4 w-4 text-muted-foreground shrink-0" />
                    <span className="text-sm text-muted-foreground">
                      {t('admin.registrationDate')}: {formatDateTime(selectedUser.created_at)}
                    </span>
                  </div>
                  {selectedUser.role === 'teacher' && selectedUser.teacher_code && (
                    <div className="flex items-center gap-3">
                      <Hash className="h-4 w-4 text-muted-foreground shrink-0" />
                      <span className="text-sm text-muted-foreground">
                        {t('admin.teacherCode')}: <span className="font-mono font-bold text-foreground">{selectedUser.teacher_code}</span>
                      </span>
                    </div>
                  )}
                </div>

                {/* Stats for teacher */}
                {selectedUser.role === 'teacher' && (
                  <div className="space-y-3">
                    <div className="grid grid-cols-3 gap-3">
                      <div className="rounded-lg bg-teal-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm border border-teal-200 dark:border-border p-3 text-center">
                        <p className="text-lg font-bold text-teal-700 dark:text-foreground">{selectedUser.subjectCount ?? 0}</p>
                        <p className="text-xs text-teal-600 dark:text-foreground">{t('admin.courseSubject')}</p>
                      </div>
                      <div className="rounded-lg bg-teal-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm border border-teal-200 dark:border-border p-3 text-center">
                        <p className="text-lg font-bold text-teal-700 dark:text-foreground">{selectedUser.studentCount ?? 0}</p>
                        <p className="text-xs text-teal-600 dark:text-foreground">{t('admin.registeredStudent')}</p>
                      </div>
                      <div className="rounded-lg bg-violet-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm border border-violet-200 dark:border-border p-3 text-center">
                        <p className="text-lg font-bold text-violet-700 dark:text-foreground">{selectedUser.agentCount ?? 0}</p>
                        <p className="text-xs text-violet-600 dark:text-foreground">{t('admin.agentsCount')}</p>
                      </div>
                    </div>
                    {/* Supervisor links management */}
                    <SupervisorLinksManager teacherId={selectedUser.id} teacherName={selectedUser.name} />
                    {/* Agents list for this teacher — collapsible */}
                    {(() => {
                      const teacherAgents = allUsers.filter(
                        (u) => u.role === 'registration_agent' && u.linkedTeacherId === selectedUser.id
                      );
                      if (teacherAgents.length === 0) return null;
                      return (
                        <CollapsibleAgentList agents={teacherAgents} t={t} />
                      );
                    })()}
                  </div>
                )}

                {/* Stats for student */}
                {selectedUser.role === 'student' && (
                  <div className="space-y-3">
                    <div className="grid grid-cols-2 gap-3">
                      <div className="rounded-lg bg-sky-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm border border-sky-200 dark:border-border p-3 text-center">
                        <p className="text-lg font-bold text-sky-800 dark:text-foreground">{selectedUser.teacherCount ?? 0}</p>
                        <p className="text-xs text-sky-700 dark:text-foreground">{t('admin.linkedTeacher')}</p>
                      </div>
                      <div className="rounded-lg bg-teal-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm border border-teal-200 dark:border-border p-3 text-center">
                        <p className="text-lg font-bold text-teal-700 dark:text-foreground">{selectedUser.subjectCount ?? 0}</p>
                        <p className="text-xs text-teal-600 dark:text-foreground">{t('admin.courseSubject')}</p>
                      </div>
                    </div>

                    {/* Every seat this student holds, with how it was taken */}
                    <div className="rounded-lg border bg-background/60 dark:bg-background/40">
                      <button
                        type="button"
                        onClick={() => setEnrollmentsOpen((open) => !open)}
                        aria-expanded={enrollmentsOpen}
                        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-start"
                      >
                        <span className="flex items-center gap-2">
                          <BookOpen className="h-3.5 w-3.5 text-muted-foreground" />
                          <span className="text-xs font-bold text-foreground">{t('admin.studentEnrollmentsTitle')}</span>
                          <span className="rounded-full bg-muted px-1.5 text-[10px] font-bold text-muted-foreground">
                            {studentEnrollments.length}
                          </span>
                        </span>
                        <ChevronDown className={`h-3.5 w-3.5 text-muted-foreground transition-transform ${enrollmentsOpen ? 'rotate-180' : ''}`} />
                      </button>
                      {!enrollmentsOpen ? null : enrollmentsLoading ? (
                        <div className="flex items-center justify-center py-4">
                          <Loader2 className="h-4 w-4 animate-spin text-sky-700" />
                        </div>
                      ) : studentEnrollments.length === 0 ? (
                        <p className="px-3 py-4 text-center text-xs text-muted-foreground">{t('admin.studentEnrollmentsEmpty')}</p>
                      ) : (
                        <ul className="divide-y">
                          {studentEnrollments.map((row) => {
                            const isGrant = row.method === 'admin_grant';
                            const endsAt = row.grant_expires_at ? new Date(row.grant_expires_at) : null;
                            const expired = Boolean(endsAt && endsAt.getTime() < Date.now());
                            return (
                              <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                                <span className="min-w-0 truncate text-sm text-foreground">{row.subject_name || '—'}</span>
                                <span className="flex items-center gap-1.5">
                                  {expired ? (
                                    <span className="inline-flex items-center rounded-full border border-rose-200 bg-rose-50 px-2 py-0.5 text-[11px] font-medium text-rose-700 dark:border-border dark:bg-white/10 dark:text-foreground">
                                      {t('admin.studentEnrollmentExpired')}
                                    </span>
                                  ) : isGrant ? (
                                    <span className="inline-flex items-center gap-1 rounded-full border border-sky-200 bg-sky-50 px-2 py-0.5 text-[11px] font-medium text-sky-700 dark:border-border dark:bg-white/10 dark:text-foreground">
                                      <Gift className="h-3 w-3 shrink-0" />
                                      {t('admin.studentEnrollmentGrant')}
                                    </span>
                                  ) : (
                                    <span className="inline-flex items-center rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:border-border dark:bg-white/10 dark:text-foreground">
                                      {t('admin.studentEnrollmentPaid')}
                                    </span>
                                  )}
                                  {!expired && isGrant && row.grant_expires_at && (
                                    <span className="text-[11px] text-muted-foreground">
                                      {t('admin.studentEnrollmentUntil', { date: new Date(row.grant_expires_at).toLocaleDateString('ar-EG') })}
                                    </span>
                                  )}
                                </span>
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </div>
                  </div>
                )}

                {/* Stats for registration_agent: linked teacher info + agent display name */}
                {selectedUser.role === 'registration_agent' && (() => {
                  const linkedTeacher = selectedUser.linkedTeacherId
                    ? allUsers.find((u) => u.id === selectedUser.linkedTeacherId)
                    : null;
                  return (
                    <div className="space-y-3">
                      {/* Agent display name (if set in registration_agents table) */}
                      {selectedUser.agentDisplayName && (
                        <div className="flex items-center gap-3">
                          <Tag className="h-4 w-4 text-muted-foreground shrink-0" />
                          <span className="text-sm text-muted-foreground">
                            {t('admin.agentDisplayName')}: <span className="font-bold text-foreground">{selectedUser.agentDisplayName}</span>
                          </span>
                        </div>
                      )}
                      {/* Linked teacher info */}
                      <div className="rounded-lg bg-violet-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm border border-violet-200 dark:border-border p-3">
                        <p className="text-xs font-semibold text-violet-700 dark:text-foreground mb-2 flex items-center gap-1.5">
                          <UserCog className="h-3.5 w-3.5" />
                          {t('admin.linkedTeacher')}
                        </p>
                        {linkedTeacher ? (
                          <div className="space-y-1.5">
                            <div className="flex items-center gap-2">
                              <UserAvatar name={linkedTeacher.name} avatarUrl={linkedTeacher.avatar_url} size="xs" />
                              <span className="text-sm font-medium text-foreground">{linkedTeacher.name}</span>
                            </div>
                            <div className="flex items-center gap-2 text-xs text-muted-foreground">
                              <Mail className="h-3 w-3" />
                              <span>{linkedTeacher.email}</span>
                            </div>
                            {linkedTeacher.teacher_code && (
                              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                                <Hash className="h-3 w-3" />
                                <span>{t('admin.teacherCode')}: <span className="font-mono font-bold text-foreground">{linkedTeacher.teacher_code}</span></span>
                              </div>
                            )}
                          </div>
                        ) : (
                          <p className="text-xs text-muted-foreground">{t('admin.noLinkedTeacher')}</p>
                        )}
                      </div>
                    </div>
                  );
                })()}

                {/* Role change section - not for self, not for registration_agent */}
                {!isSelf(selectedUser.id) && selectedUser.role !== 'registration_agent' && (
                  <div className="rounded-lg border border-sky-200 dark:border-border bg-sky-50/50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm p-4">
                    <div className="flex items-center gap-2 mb-2">
                      <Shield className="h-4 w-4 text-sky-600 dark:text-foreground" />
                      <span className="text-sm font-semibold text-sky-700 dark:text-foreground">{t('admin.changeRole')}</span>
                    </div>
                    <p className="text-xs text-sky-700 dark:text-foreground mb-3">
                      {t('admin.changeUserRoleDesc')}
                    </p>
                    <div className="flex gap-2 flex-wrap">
                      {(['student', 'teacher', 'supervisor', 'admin', 'superadmin'] as const)
                        .filter((role) => {
                          if (profile.role === 'superadmin') return true;
                          // A plain admin cannot hand out the supervisor role: it is granted from
                          // the platform admin's side only, the same rule the API enforces.
                          if (profile.role === 'admin') return role !== 'superadmin' && role !== 'admin' && role !== 'supervisor';
                          return false;
                        })
                        .map((role) => (
                          <button
                            key={role}
                            onClick={() => handleChangeRole(selectedUser.id, role)}
                            disabled={changingRole || selectedUser.role === role}
                            className={`flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-medium transition-all ${
                              selectedUser.role === role
                                ? 'bg-sky-700 text-white cursor-default dark:bg-white/10 dark:border dark:border-border dark:text-foreground'
                                : 'border border-sky-200 dark:border-border text-sky-800 dark:text-foreground hover:bg-sky-100 dark:bg-white/15 dark:border dark:border-border dark:hover:bg-sky-900/50 disabled:opacity-50'
                            }`}
                          >
                            {changingRole ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                            {role === 'supervisor' ? 'مشرف متابعة' : getRoleLabel(role, t)}
                          </button>
                        ))}
                    </div>
                    {profile.role !== 'superadmin' && (
                      <p className="text-xs text-muted-foreground mt-2 flex items-center gap-1">
                        <Shield className="h-3 w-3" />
                        {t('admin.onlySuperadminCanAssign')}
                      </p>
                    )}
                  </div>
                )}

                {/* Account status: ACTIVE / PENDING / BLOCKED */}
                {!isSelf(selectedUser.id) && selectedUser.role !== 'superadmin' && (() => {
                  const ub = bannedUsers.find(b => b.email === selectedUser.email && b.is_active !== false);
                  const blocked = !!ub && !(ub.ban_until && new Date(ub.ban_until) <= new Date());
                  const cur: 'blocked' | 'pending' | 'active' = blocked ? 'blocked' : (selectedUser.account_status === 'pending' || selectedUser.account_status === 'pending_verification') ? 'pending' : 'active';
                  const opts: Array<{ k: 'active' | 'pending' | 'blocked'; label: string; on: string }> = [
                    { k: 'active', label: t('admin.statusActive'), on: 'bg-emerald-600 text-white dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border dark:text-foreground' },
                    ...(selectedUser.role === 'student' ? [{ k: 'pending' as const, label: t('admin.statusPending'), on: 'bg-amber-500 text-white dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border dark:text-foreground' }] : []),
                    { k: 'blocked', label: t('admin.statusBlocked'), on: 'bg-rose-600 text-white dark:bg-rose-500/20 dark:backdrop-blur-md dark:border dark:border-rose-500/30 dark:text-rose-300' },
                  ];
                  return (
                    <div className="rounded-lg border p-4 mt-4">
                      <div className="flex items-center gap-2 mb-2">
                        <Shield className="h-4 w-4 text-sky-700 dark:text-foreground" />
                        <span className="text-sm font-semibold">{t('admin.accountStatus')}</span>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {opts.map((o) => (
                          <button
                            key={o.k}
                            disabled={statusBusy || cur === o.k}
                            onClick={() => {
                              if (o.k === 'blocked') { setBanDialogOpen(true); setBanReason(''); setBanDuration('permanent'); setBanCustomDate(''); return; }
                              handleSetAccountStatus(selectedUser.id, selectedUser.email, o.k, blocked ? ub?.id : undefined);
                            }}
                            className={`rounded-lg px-3 py-1.5 text-xs font-medium border transition-colors disabled:opacity-100 ${cur === o.k ? o.on + ' border-transparent cursor-default' : 'hover:bg-muted disabled:opacity-50'}`}
                          >
                            {statusBusy && cur !== o.k ? <Loader2 className="h-3 w-3 animate-spin inline me-1" /> : null}{o.label}
                          </button>
                        ))}
                      </div>
                      <p className="text-xs text-muted-foreground mt-2">{t('admin.accountStatusHint')}</p>
                    </div>
                  );
                })()}

                {/* Danger zone - not for self and not for superadmins */}
                {!isSelf(selectedUser.id) && selectedUser.role !== 'superadmin' && (() => {
                  const userBan = bannedUsers.find(b => b.email === selectedUser.email && b.is_active !== false);
                  const isBanExpired = userBan?.ban_until ? new Date(userBan.ban_until) <= new Date() : false;
                  const isUserBanned = !!userBan && !isBanExpired;
                  return (
                  <div className={`rounded-lg border p-4 mt-4 ${isUserBanned ? 'border-amber-200 dark:border-border bg-amber-50/50 dark:bg-white/10' : 'border-rose-200 dark:border-rose-500/30 bg-rose-50/50 dark:bg-rose-500/15'}`}>
                    <div className="flex items-center gap-2 mb-2">
                      {isUserBanned ? (
                        <Gavel className="h-4 w-4 text-amber-500" />
                      ) : (
                        <AlertTriangle className="h-4 w-4 text-rose-500" />
                      )}
                      <span className={`text-sm font-semibold ${isUserBanned ? 'text-amber-600 dark:text-foreground' : 'text-rose-600 dark:text-rose-300'}`}>
                        {isUserBanned ? t('admin.userIsBanned') : t('admin.dangerZone')}
                      </span>
                    </div>

                    {isUserBanned && userBan && (
                      <div className="rounded-lg bg-amber-100/60 dark:bg-white/10 border border-amber-200 dark:border-border p-3 mb-3 space-y-1.5">
                        <div className="flex items-center gap-2">
                          <span className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-bold border ${
                            userBan.ban_until
                              ? 'bg-amber-100 dark:bg-white/10 text-amber-700 dark:text-foreground border-amber-200 dark:border-border'
                              : 'bg-rose-100 text-rose-700 border-rose-200 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/30'
                          }`}>
                            {userBan.ban_until ? t('admin.temporaryBan') : t('admin.permanentBan')}
                          </span>
                        </div>
                        {userBan.reason && (
                          <p className="text-xs text-amber-700 dark:text-white">{t('admin.reason')}: {userBan.reason}</p>
                        )}
                        {userBan.ban_until && (
                          <p className="text-xs text-amber-700 dark:text-white">{t('admin.expiresAt')}: {formatDate(userBan.ban_until)}</p>
                        )}
                        {userBan.banned_by_name && (
                          <p className="text-xs text-amber-600 dark:text-white">{t('admin.bannedBy')}: {userBan.banned_by_name}</p>
                        )}
                      </div>
                    )}

                    {!isUserBanned && (
                      <p className="text-xs text-rose-600 dark:text-rose-300 mb-3">
                        {t('admin.deleteUserWarning')}
                      </p>
                    )}

                    <div className="flex items-center gap-2 flex-wrap">
                      <button
                        onClick={() => void handleSignOutAllDevices(selectedUser.id, selectedUser.name || selectedUser.email)}
                        disabled={signingOutAllId === selectedUser.id}
                        className="flex items-center gap-2 rounded-lg border border-sky-300 bg-sky-50 px-3 py-1.5 text-xs font-medium text-sky-800 hover:bg-sky-100 transition-colors disabled:opacity-60 dark:bg-sky-700 dark:text-white"
                      >
                        {signingOutAllId === selectedUser.id ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <LogOut className="h-3.5 w-3.5" />
                        )}
                        {t('admin.signOutAll')}
                      </button>
                      {isUserBanned ? (
                        <button
                          onClick={() => handleUnbanUser(selectedUser.email, userBan?.id)}
                          disabled={unbanningEmail === selectedUser.email}
                          className="flex items-center gap-2 rounded-lg bg-sky-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-800 transition-colors disabled:opacity-60 dark:bg-sky-700 dark:text-white"
                        >
                          {unbanningEmail === selectedUser.email ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Unlock className="h-3.5 w-3.5" />
                          )}
                          {t('admin.unban')}
                        </button>
                      ) : (
                        <button
                          onClick={() => {
                            setBanDialogOpen(true);
                            setBanReason('');
                            setBanDuration('permanent');
                            setBanCustomDate('');
                          }}
                          disabled={banningUserId === selectedUser.id}
                          className="flex items-center gap-2 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-amber-700 transition-colors disabled:opacity-60 dark:bg-sky-700 dark:text-white"
                        >
                          {banningUserId === selectedUser.id ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Gavel className="h-3.5 w-3.5" />
                          )}
                          {t('admin.banUser')}
                        </button>
                      )}
                      <button
                        onClick={() => handleDeleteUser(selectedUser.id)}
                        disabled={deletingUserId === selectedUser.id}
                        className="flex items-center gap-2 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-rose-700 transition-colors disabled:opacity-60 dark:bg-rose-500/20 dark:backdrop-blur-md dark:border dark:border-rose-500/30 dark:text-rose-300"
                      >
                        {deletingUserId === selectedUser.id ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Trash2 className="h-3.5 w-3.5" />
                        )}
                        {t('admin.deleteUser')}
                      </button>
                    </div>
                  </div>
                  );
                })()}

                {/* Self-action notice */}
                {isSelf(selectedUser.id) && (
                  <div className="rounded-lg border border-amber-200 dark:border-border bg-amber-50/50 dark:bg-sky-700 p-4">
                    <div className="flex items-center gap-2">
                      <Shield className="h-4 w-4 text-amber-500" />
                      <span className="text-sm font-semibold text-amber-700 dark:text-white">{t('admin.cannotActionOwnAccount')}</span>
                    </div>
                    <p className="text-xs text-amber-600 dark:text-white mt-1">
                      {t('admin.cannotActionOwnAccountDesc')}
                    </p>
                  </div>
                )}
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Ban user dialog */}
      <AnimatePresence>
        {banDialogOpen && selectedUser && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, pointerEvents: 'none' as const }}
            className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 backdrop-blur-sm p-4"
            onClick={() => { if (!banningUserId) setBanDialogOpen(false); }}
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
              {/* Header */}
              <div className="flex items-center justify-between border-b p-5">
                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 items-center justify-center rounded-full bg-amber-100 dark:bg-white/15">
                    <Gavel className="h-5 w-5 text-amber-600 dark:text-white" />
                  </div>
                  <div>
                    <h3 className="text-lg font-bold text-foreground">{t('admin.banUser')}</h3>
                    <p className="text-xs text-muted-foreground">{selectedUser.name}</p>
                  </div>
                </div>
                <button
                  onClick={() => setBanDialogOpen(false)}
                  className="flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted transition-colors"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {/* Body */}
              <div className="p-5 space-y-4">
                {/* Reason */}
                <div>
                  <label className="text-sm font-medium text-foreground mb-1.5 block">{t('admin.banReason')}</label>
                  <textarea
                    value={banReason}
                    onChange={(e) => setBanReason(e.target.value)}
                    placeholder={t("admin.banReasonPlaceholder")}
                    className="w-full rounded-lg border bg-background px-3 py-2.5 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-amber-500/30 focus:border-amber-500 transition-colors resize-none"
                    rows={3}
                    dir={direction}
                  />
                </div>

                {/* Duration */}
                <div>
                  <label className="text-sm font-medium text-foreground mb-1.5 block">{t('admin.banDurationLabel')}</label>
                  <div className="grid grid-cols-2 gap-2">
                    {([
                      { value: 'permanent' as const, label: t('admin.permanentBan'), icon: <Ban className="h-3.5 w-3.5" /> },
                      { value: '1day' as const, label: t('admin.banDurationDay'), icon: <Clock className="h-3.5 w-3.5" /> },
                      { value: '1week' as const, label: t('admin.banDurationWeek'), icon: <Clock className="h-3.5 w-3.5" /> },
                      { value: '1month' as const, label: t('admin.banDurationMonth'), icon: <Clock className="h-3.5 w-3.5" /> },
                    ]).map((opt) => (
                      <button
                        key={opt.value}
                        onClick={() => setBanDuration(opt.value)}
                        className={`flex items-center gap-2 rounded-lg border px-3 py-2.5 text-xs font-medium transition-all ${
                          banDuration === opt.value
                            ? 'border-amber-500 bg-amber-50 dark:bg-white/10 text-amber-700 dark:text-foreground'
                            : 'border-border text-muted-foreground hover:bg-muted/50'
                        }`}
                      >
                        {opt.icon}
                        {opt.label}
                      </button>
                    ))}
                  </div>
                  {/* Custom date option */}
                  <button
                    onClick={() => setBanDuration('custom')}
                    className={`flex items-center gap-2 rounded-lg border px-3 py-2.5 text-xs font-medium transition-all mt-2 w-full ${
                      banDuration === 'custom'
                        ? 'border-amber-500 bg-amber-50 dark:bg-white/10 text-amber-700 dark:text-foreground'
                        : 'border-border text-muted-foreground hover:bg-muted/50'
                    }`}
                  >
                    <Calendar className="h-3.5 w-3.5" />
                    {t('admin.customDate')}
                  </button>
                  {banDuration === 'custom' && (
                    <input
                      type="datetime-local"
                      value={banCustomDate}
                      onChange={(e) => setBanCustomDate(e.target.value)}
                      min={new Date().toISOString().slice(0, 16)}
                      className="mt-2 w-full rounded-lg border bg-background px-3 py-2.5 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-amber-500/30 focus:border-amber-500 transition-colors"
                    />
                  )}
                </div>

                {/* Warning */}
                <div className="rounded-lg bg-amber-50 dark:bg-white/10 border border-amber-200 dark:border-border p-3">
                  <p className="text-xs text-amber-700 dark:text-foreground">
                    {banDuration === 'permanent'
                      ? t('admin.permanentBanWarning')
                      : t('admin.temporaryBanWarning')
                    }
                  </p>
                </div>

                {/* Actions */}
                <div className="flex items-center gap-2 pt-2">
                  <button
                    onClick={handleBanUser}
                    disabled={!!banningUserId || (banDuration === 'custom' && !banCustomDate)}
                    className="flex items-center gap-2 rounded-lg bg-amber-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-amber-700 transition-colors disabled:opacity-60 flex-1 justify-center dark:bg-white/10 dark:border dark:border-border dark:text-foreground"
                  >
                    {banningUserId ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Gavel className="h-4 w-4" />
                    )}
                    {t('admin.confirmBan')}
                  </button>
                  <button
                    onClick={() => setBanDialogOpen(false)}
                    className="rounded-lg border px-4 py-2.5 text-sm font-medium text-muted-foreground hover:bg-muted transition-colors"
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
  };

  // -------------------------------------------------------
  // Render: Subjects Section
  // -------------------------------------------------------
  const renderSubjects = () => {
    const hasSubjectFilters = subjectSearch || subjectLevelFilter || subjectSubLevelFilter;

    return (
    <motion.div variants={containerVariants} initial="hidden" animate="visible" className="space-y-6">
      {/* Header */}
      <motion.div variants={itemVariants} className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-foreground">{t('admin.subjectsTitle')}</h2>
          <p className="text-muted-foreground mt-1">{t('admin.subjectsDesc')}</p>
        </div>
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <BookOpen className="h-4 w-4" />
          <span>{hasSubjectFilters ? t('admin.subjectsCountFiltered', { count: filteredSubjects.length, total: allSubjects.length }) : t('admin.subjectsCount', { count: filteredSubjects.length })}</span>
        </div>
      </motion.div>

      {/* Search and filter bar */}
      {allSubjects.length > 0 && (
        <motion.div variants={itemVariants} className="flex flex-col gap-3">
          <div className="flex flex-col sm:flex-row gap-3">
            {/* Search input */}
            <div className="relative flex-1">
              <Search className="absolute end-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <input
                type="text"
                value={subjectSearch}
                onChange={(e) => setSubjectSearch(e.target.value)}
                placeholder={t("admin.searchSubjects")}
                className="w-full rounded-lg border bg-background pe-10 ps-3 py-2.5 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-teal-500/30 focus:border-teal-500 transition-colors"
                dir={direction}
              />
            </div>
            {/* Level filter */}
            <div className="relative">
              <GraduationCap className="absolute end-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground pointer-events-none" />
              <select
                value={subjectLevelFilter}
                onChange={(e) => setSubjectLevelFilter(e.target.value)}
                className="w-full sm:w-auto appearance-none rounded-lg border bg-background pe-10 ps-8 py-2.5 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-teal-500/30 focus:border-teal-500 transition-colors cursor-pointer"
                dir={direction}
              >
                <option value="">{t('admin.allLevels')}</option>
                {LEVEL_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>{opt.label}</option>
                ))}
              </select>
            </div>
            {/* Sub-level filter */}
            <div className="relative">
              <Calendar className="absolute end-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground pointer-events-none" />
              <select
                value={subjectSubLevelFilter}
                onChange={(e) => setSubjectSubLevelFilter(e.target.value)}
                className="w-full sm:w-auto appearance-none rounded-lg border bg-background pe-10 ps-8 py-2.5 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-teal-500/30 focus:border-teal-500 transition-colors cursor-pointer"
                dir={direction}
              >
                <option value="">{t('admin.allSublevels')}</option>
                {SUB_LEVEL_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>{opt.label}</option>
                ))}
              </select>
            </div>
          </div>
          {/* Active filters indicator + clear button */}
          {hasSubjectFilters && (
            <div className="flex items-center gap-2 flex-wrap">
              <Filter className="h-3.5 w-3.5 text-muted-foreground" />
              <span className="text-xs text-muted-foreground">{t('admin.activeFilters')}:</span>
              {subjectSearch && (
                <span className="inline-flex items-center gap-1 rounded-full bg-teal-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm border border-teal-200 dark:border-border px-2.5 py-0.5 text-xs font-medium text-teal-700 dark:text-foreground">
                  {t('admin.searchFilterLabel', { search: subjectSearch })}
                  <button onClick={() => setSubjectSearch('')} className="hover:text-teal-900 dark:hover:text-foreground">
                    <X className="h-3 w-3" />
                  </button>
                </span>
              )}
              {subjectLevelFilter && (
                <span className="inline-flex items-center gap-1 rounded-full bg-teal-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm border border-teal-200 dark:border-border px-2.5 py-0.5 text-xs font-medium text-teal-700 dark:text-foreground">
                  {subjectLevelFilter}
                  <button onClick={() => setSubjectLevelFilter('')} className="hover:text-teal-900 dark:hover:text-foreground">
                    <X className="h-3 w-3" />
                  </button>
                </span>
              )}
              {subjectSubLevelFilter && (
                <span className="inline-flex items-center gap-1 rounded-full bg-teal-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm border border-teal-200 dark:border-border px-2.5 py-0.5 text-xs font-medium text-teal-700 dark:text-foreground">
                  {subjectSubLevelFilter}
                  <button onClick={() => setSubjectSubLevelFilter('')} className="hover:text-teal-900 dark:hover:text-foreground">
                    <X className="h-3 w-3" />
                  </button>
                </span>
              )}
              <button
                onClick={() => { setSubjectSearch(''); setSubjectLevelFilter(''); setSubjectSubLevelFilter(''); }}
                className="text-xs text-muted-foreground hover:text-foreground transition-colors underline"
              >
                {t('common.clearAll')}
              </button>
            </div>
          )}
        </motion.div>
      )}

      {/* Subjects grid */}
      {allSubjects.length === 0 ? (
        <motion.div
          variants={itemVariants}
          className="flex flex-col items-center justify-center rounded-xl border border-dashed border-teal-300 bg-teal-50/30 py-16 dark:border-border dark:bg-white/10 dark:bg-white/10 dark:border dark:border-border"
        >
          <div className="flex h-16 w-16 items-center justify-center rounded-full bg-teal-100 dark:bg-white/15 dark:border dark:border-border mb-4">
            <BookOpen className="h-8 w-8 text-teal-600 dark:text-foreground" />
          </div>
          <p className="text-lg font-semibold text-foreground mb-1">{t('admin.noSubjectsYet')}</p>
          <p className="text-sm text-muted-foreground">{t('admin.subjectsWillAppear')}</p>
        </motion.div>
      ) : filteredSubjects.length === 0 ? (
        <motion.div
          variants={itemVariants}
          className="flex flex-col items-center justify-center rounded-xl border border-dashed border-teal-300 bg-teal-50/30 py-16 dark:border-border dark:bg-white/10 dark:bg-white/10 dark:border dark:border-border"
        >
          <div className="flex h-16 w-16 items-center justify-center rounded-full bg-teal-100 dark:bg-white/15 dark:border dark:border-border mb-4">
            <Search className="h-8 w-8 text-teal-600 dark:text-foreground" />
          </div>
          <p className="text-lg font-semibold text-foreground mb-1">{t('admin.noSubjectResults')}</p>
          <p className="text-sm text-muted-foreground">{t('admin.tryDifferentSearchOrFilters')}</p>
          <button
            onClick={() => { setSubjectSearch(''); setSubjectLevelFilter(''); setSubjectSubLevelFilter(''); }}
            className="mt-3 text-sm text-teal-600 dark:text-foreground hover:text-teal-700 dark:hover:text-foreground font-medium underline"
          >
            {t('common.clearFilters')}
          </button>
        </motion.div>
      ) : (
        <motion.div variants={containerVariants} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {filteredSubjects.map((subject) => {
            const teacher = allUsers.find((u) => u.id === subject.teacher_id);
            return (
              <motion.div
                key={subject.id}
                variants={itemVariants}
                {...cardHover}
              >
                <div className="group flex h-full flex-col rounded-xl border bg-card p-4 transition-colors hover:border-teal-700/40 dark:hover:border-teal-500/40">
                  {/* Identity: one neutral mark, the name, and the state — no colour per course */}
                  <div className="flex items-start gap-2.5">
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border bg-muted/40 text-teal-700 dark:text-teal-400">
                      <BookOpen className="h-4 w-4" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <h3 className="truncate font-semibold leading-tight text-foreground">{subject.name}</h3>
                        {subject.is_paused && (
                          <span className="shrink-0 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-700 dark:bg-white/10 dark:text-foreground">
                            {t('course.paused')}
                          </span>
                        )}
                      </div>
                      {subject.description && (
                        <p className="mt-0.5 line-clamp-1 text-xs leading-snug text-muted-foreground">{subject.description}</p>
                      )}
                    </div>
                  </div>

                  {/* Owner and price on one line */}
                  <div className="mt-2.5 flex items-center justify-between gap-2">
                    {teacher ? (
                      <UserLink
                        userId={teacher.id}
                        name={teacher.name}
                        avatarUrl={teacher.avatar_url}
                        role="teacher"
                        gender={teacher.gender}
                        titleId={teacher.title_id}
                        size="xs"
                        showAvatar={true}
                        showUsername={false}
                      />
                    ) : (
                      <span className="text-xs text-muted-foreground">{t('admin.unknownTeacher')}</span>
                    )}
                    {typeof subject.price === 'number' && (
                      <span className="shrink-0 text-sm font-semibold tabular-nums text-foreground">
                        {subject.price} {subject.currency && subject.currency !== 'EGP' ? subject.currency : t('financeDash.currency')}
                      </span>
                    )}
                  </div>

                  {/* Dates and the one action, in a single footer line */}
                  <div className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-1 border-t pt-2 text-[11px] text-muted-foreground">
                    <span className="flex items-center gap-1">
                      <Calendar className="h-3 w-3" />
                      {formatDate(subject.created_at)}
                    </span>
                    <span className="flex items-center gap-1">
                      <Clock className="h-3 w-3" />
                      آخر نشاط {formatDate(subject.updated_at)}
                    </span>
                    <button
                      onClick={() => handleViewSubject(subject)}
                      className="ms-auto flex items-center gap-1 text-xs font-medium text-teal-700 hover:text-teal-800 dark:text-teal-400 dark:hover:text-teal-300"
                    >
                      <Eye className="h-3.5 w-3.5" />
                      {t('common.view')}
                    </button>
                  </div>
                </div>
              </motion.div>
            );
          })}
        </motion.div>
      )}

      {/* Subject detail modal */}
      <AnimatePresence>
        {subjectDetailOpen && selectedSubject && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, pointerEvents: 'none' as const }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4"
            onClick={() => {
              if (!deletingSubjectId) setSubjectDetailOpen(false);
            }}
          >
            <motion.div
              initial={{ scale: 0.95, opacity: 0, y: 10 }}
              animate={{ scale: 1, opacity: 1, y: 0 }}
              exit={{ scale: 0.95, opacity: 0, y: 10, pointerEvents: 'none' as const }}
              transition={{ type: 'spring', stiffness: 400, damping: 30 }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-md max-h-[85vh] overflow-y-auto rounded-2xl border bg-background shadow-xl"
              dir={direction}
            >
              {/* Header */}
              <div className="flex items-center justify-between border-b p-5">
                <div className="flex items-center gap-3">
                  <div
                    className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border bg-muted/40 text-teal-700 dark:text-teal-400"
                  >
                    <BookOpen className="h-5 w-5" />
                  </div>
                  <div>
                    <h3 className="text-lg font-bold text-foreground">{selectedSubject.name}</h3>
                    {selectedSubject.description && (
                      <p className="text-xs text-muted-foreground mt-0.5">{selectedSubject.description}</p>
                    )}
                  </div>
                </div>
                <button
                  onClick={() => setSubjectDetailOpen(false)}
                  className="flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted transition-colors"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {/* Body */}
              <div className="p-5 space-y-4">
                {loadingSubjectDetail ? (
                  <div className="flex items-center justify-center py-8">
                    <MascotLoader kind="ai" size={72} />
                  </div>
                ) : (
                  <>
                    {/* Teacher info */}
                    <div>
                      <p className="text-sm font-medium text-foreground mb-2">{t('admin.teacherLabel')}</p>
                      {subjectTeacher ? (
                        <div className="flex items-center gap-3 rounded-lg border bg-muted/30 p-3">
                          <UserAvatar name={subjectTeacher.name} avatarUrl={subjectTeacher.avatar_url} size="sm" />
                          <div>
                            <p className="text-sm font-medium text-foreground">{subjectTeacher.name}</p>
                            <p className="text-xs text-muted-foreground">{subjectTeacher.email}</p>
                          </div>
                        </div>
                      ) : (
                        <p className="text-sm text-muted-foreground">{t('admin.teacherDataNotFound')}</p>
                      )}
                    </div>

                    {/* Enrolled students */}
                    <div>
                      <p className="text-sm font-medium text-foreground mb-2">
                        {t('admin.registeredStudents', { count: subjectStudents.length })}
                      </p>
                      {subjectStudents.length === 0 ? (
                        <p className="text-sm text-muted-foreground">{t('admin.noRegisteredStudents')}</p>
                      ) : (
                        <div className="space-y-2 max-h-48 overflow-y-auto custom-scrollbar">
                          {subjectStudents.map((student) => (
                            <div key={student.id} className="flex items-center gap-2 p-2 rounded-lg bg-muted/30">
                              <UserAvatar name={student.name} avatarUrl={student.avatar_url} size="xs" />
                              <div className="min-w-0 flex-1">
                                <p className="text-sm font-medium text-foreground truncate">{formatNameWithTitle(student.name, student.role, student.title_id, student.gender, t)}</p>
                                <p className="text-xs text-muted-foreground truncate">{student.email}</p>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* Danger zone */}
                    <div className="rounded-lg border border-rose-200 dark:border-rose-500/30 bg-rose-50/50 dark:bg-rose-500/15 p-4 mt-4">
                      <div className="flex items-center gap-2 mb-2">
                        <AlertTriangle className="h-4 w-4 text-rose-500" />
                        <span className="text-sm font-semibold text-rose-600 dark:text-rose-300">{t('admin.dangerZone')}</span>
                      </div>
                      <p className="text-xs text-rose-600 dark:text-rose-300 mb-3">
                        {t('admin.deleteSubjectWarning')}
                      </p>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          onClick={() => handleToggleSubjectPause(selectedSubject)}
                          disabled={togglingPauseSubjectId === selectedSubject.id || deletingSubjectId === selectedSubject.id}
                          className="flex items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-medium text-amber-700 hover:bg-amber-100 transition-colors disabled:opacity-60 dark:border-border dark:bg-white/10 dark:text-foreground dark:hover:bg-amber-900/50"
                        >
                          {togglingPauseSubjectId === selectedSubject.id ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : selectedSubject.is_paused ? (
                            <Play className="h-3.5 w-3.5" />
                          ) : (
                            <Pause className="h-3.5 w-3.5" />
                          )}
                          {selectedSubject.is_paused ? t('course.activateSubject') : t('course.pauseSubject')}
                        </button>
                        <button
                          onClick={() => handleDeleteSubject(selectedSubject.id)}
                          disabled={deletingSubjectId === selectedSubject.id}
                          className="flex items-center gap-2 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-rose-700 transition-colors disabled:opacity-60 dark:bg-rose-500/20 dark:backdrop-blur-md dark:border dark:border-rose-500/30 dark:text-rose-300"
                        >
                        {deletingSubjectId === selectedSubject.id ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Trash2 className="h-3.5 w-3.5" />
                        )}
                          {t('admin.toastDeleteSubjectBtn')}
                        </button>
                      </div>
                    </div>
                  </>
                )}
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.div>
    );
  };

  // -------------------------------------------------------
  // Render: Banned Users Section
  // -------------------------------------------------------
  // -------------------------------------------------------
  // Fetch flagged comments
  // -------------------------------------------------------
  const fetchFlaggedComments = useCallback(async () => {
    setFlaggedLoading(true);
    try {
      const token = await getAuthToken();
      const res = await fetchWithTimeout('/api/admin/flagged-comments', {
        headers: { 'Authorization': `Bearer ${token}` },
      });
      if (!res.ok) { console.error('Failed to fetch flagged comments:', res.status); setFlaggedComments([]); return; }
      const result = await res.json();
      if (result.success && result.comments) {
        const enriched = result.comments.map((c: Record<string, unknown>) => ({
          ...c,
          user_name: c.user_name
            ? formatNameWithTitle(c.user_name as string, c.user_role as string, c.user_title_id as string | null, c.user_gender as string | null, t)
            : t('common.user'),
        }));
        setFlaggedComments(enriched);
      } else { setFlaggedComments([]); }
    } catch (err) { console.error('Fetch flagged comments error:', err); setFlaggedComments([]); }
    finally { setFlaggedLoading(false); }
  }, [fetchWithTimeout, getAuthToken, t]);

  const handleUnflagComment = async (commentId: string) => {
    try {
      const token = await getAuthToken();
      const res = await fetchWithTimeout('/api/admin/flagged-comments', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
        body: JSON.stringify({ comment_id: commentId, action: 'unflag' }),
      });
      if (res.ok) {
        toast.success(t('admin.toastReportDismissed'));
        setFlaggedComments((prev) => prev.filter((c) => c.id !== commentId));
      } else { toast.error(t('admin.toastDismissReportFailed')); }
    } catch { toast.error(t('common.unexpectedError')); }
  };

  const handleDeleteFlaggedComment = async (commentId: string) => {
    try {
      const token = await getAuthToken();
      const res = await fetchWithTimeout(`/api/admin/flagged-comments?comment_id=${commentId}`, {
        method: 'DELETE',
        headers: { 'Authorization': `Bearer ${token}` },
      });
      if (res.ok) {
        toast.success(t('admin.toastCommentDeleted'));
        setFlaggedComments((prev) => prev.filter((c) => c.id !== commentId));
      } else {
        const result = await res.json().catch(() => ({}));
        toast.error(result.error || t('admin.toastDeleteCommentFailed'));
      }
    } catch { toast.error(t('common.unexpectedError')); }
  };

  // -------------------------------------------------------
  // Render: Comment Moderation Section
  // -------------------------------------------------------
  const renderCommentModeration = () => (
    <motion.div variants={containerVariants} initial="hidden" animate="visible" className="space-y-6">
      <motion.div variants={itemVariants} className="flex items-center justify-between">
        <div>
          <h3 className="text-xl font-bold text-foreground flex items-center gap-2">
            <Flag className="h-5 w-5 text-amber-600 dark:text-foreground" />
            {t('admin.commentModeration')}
          </h3>
          <p className="text-sm text-muted-foreground mt-1">
            {t('admin.commentModerationDesc')}
          </p>
        </div>
        <button
          onClick={fetchFlaggedComments}
          disabled={flaggedLoading}
          className="flex items-center gap-2 rounded-lg border px-3 py-1.5 text-sm font-medium text-muted-foreground hover:bg-muted transition-colors disabled:opacity-60"
        >
          <Loader2 className={`h-3.5 w-3.5 ${flaggedLoading ? 'animate-spin' : 'hidden'}`} />
          {t('common.refresh')}
        </button>
      </motion.div>

      {/* Load flagged comments on first visit */}
      {/* This effect runs when the section becomes active */}

      {flaggedLoading ? (
        <div className="flex items-center justify-center py-16">
          <MascotLoader kind="ai" size={96} />
        </div>
      ) : flaggedComments.length === 0 ? (
        <motion.div
          variants={itemVariants}
          className="flex flex-col items-center justify-center rounded-xl border border-dashed border-amber-300 dark:border-border bg-amber-50/30 dark:bg-white/10 py-16"
        >
          <div className="flex h-16 w-16 items-center justify-center rounded-full bg-amber-100 dark:bg-white/15 dark:border dark:border-border mb-4">
            <MessageSquare className="h-8 w-8 text-amber-600 dark:text-foreground" />
          </div>
          <p className="text-lg font-semibold text-foreground mb-1">{t('admin.noFlaggedComments')}</p>
          <p className="text-sm text-muted-foreground">{t('admin.allCommentsCompliant')}</p>
        </motion.div>
      ) : (
        <motion.div variants={containerVariants} className="space-y-4">
          <div className="flex items-center gap-2 rounded-lg bg-amber-50 dark:bg-white/10 border border-amber-200 dark:border-border px-4 py-3">
            <Flag className="h-4 w-4 text-amber-600 dark:text-foreground" />
            <p className="text-sm text-amber-700 dark:text-foreground font-medium">
              {t('admin.flaggedCount', { count: flaggedComments.length })}
            </p>
          </div>

          {flaggedComments.map((comment: any) => (
            <motion.div
              key={comment.id}
              variants={itemVariants}
              className="rounded-xl border bg-card shadow-sm overflow-hidden"
            >
              <div className="p-4 space-y-3">
                {/* Comment header */}
                <div className="flex items-start justify-between gap-3">
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-semibold text-foreground">{comment.user_name || t('common.user')}</span>
                      <span className="text-[11px] text-muted-foreground">
                        {new Date(comment.created_at).toLocaleDateString('ar-EG-u-nu-latn')}
                      </span>
                      <span className="rounded-full bg-amber-100 dark:bg-white/10 text-amber-700 dark:text-foreground px-2 py-0.5 text-[10px] font-medium flex items-center gap-1">
                        <Flag className="h-2.5 w-2.5" />
                        {t('admin.flagged')}
                      </span>
                    </div>
                    {/* Video reference */}
                    {comment.video && (
                      <p className="text-xs text-muted-foreground mt-0.5 flex items-center gap-1">
                        <Video className="h-3 w-3" />
                        {comment.video.title}
                      </p>
                    )}
                  </div>
                </div>

                {/* Comment content */}
                <div className="rounded-lg bg-muted/50 p-3">
                  <p className="text-sm text-foreground whitespace-pre-wrap break-words">{comment.content}</p>
                </div>

                {/* Actions */}
                <div className="flex items-center gap-2 pt-1">
                  <button
                    onClick={() => handleUnflagComment(comment.id)}
                    className="flex items-center gap-1.5 rounded-lg border border-emerald-200 dark:border-border px-3 py-1.5 text-sm font-medium text-emerald-600 hover:text-emerald-700 hover:bg-emerald-50 dark:text-foreground dark:hover:bg-emerald-900/20 transition-colors dark:hover:text-foreground"
                  >
                    <Unlock className="h-3.5 w-3.5" />
                    {t('admin.dismissReport')}
                  </button>
                  <button
                    onClick={() => handleDeleteFlaggedComment(comment.id)}
                    className="flex items-center gap-1.5 rounded-lg border border-rose-200 dark:border-rose-500/30 px-3 py-1.5 text-sm font-medium text-rose-600 hover:text-rose-700 hover:bg-rose-50 dark:text-rose-300 dark:hover:bg-rose-900/20 transition-colors dark:hover:text-rose-300"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    {t('admin.deleteComment')}
                  </button>
                </div>
              </div>
            </motion.div>
          ))}
        </motion.div>
      )}
    </motion.div>
  );

  const renderBannedUsers = () => {
    // Helper: determine if a ban is expired
    const isBanExpired = (ban: BannedUser) => {
      if (!ban.ban_until) return false; // permanent
      return new Date(ban.ban_until) <= new Date();
    };

    // Helper: format remaining time
    const formatRemaining = (banUntil: string) => {
      const remaining = new Date(banUntil).getTime() - Date.now();
      if (remaining <= 0) return t('admin.expiredShort');
      const days = Math.floor(remaining / (24 * 60 * 60 * 1000));
      const hours = Math.floor((remaining % (24 * 60 * 60 * 1000)) / (60 * 60 * 1000));
      if (days > 0) return t('admin.remainingDaysHours', { days, hours });
      return t('admin.remainingHoursOnly', { hours });
    };

    // Filter tabs
    const activeBans = bannedUsers.filter((b) => b.is_active && !isBanExpired(b));
    const expiredBans = bannedUsers.filter((b) => !b.is_active || isBanExpired(b));

    return (
    <motion.div variants={containerVariants} initial="hidden" animate="visible" className="space-y-6">
      {/* Header */}
      <motion.div variants={itemVariants} className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-foreground">{t('admin.bannedUsersTitle')}</h2>
          <p className="text-muted-foreground mt-1">{t('admin.bannedUsersDesc')}</p>
        </div>
        <button
          onClick={fetchBannedUsers}
          className="flex items-center gap-2 rounded-lg border border-sky-200 dark:border-border px-3 py-2 text-xs font-medium text-sky-800 dark:text-foreground hover:bg-sky-50 dark:hover:bg-sky-900/20 transition-colors"
        >
          <Loader2 className={`h-3.5 w-3.5 ${loadingBanned ? 'animate-spin' : 'hidden'}`} />
          {t('common.refresh')}
        </button>
      </motion.div>

      {/* Stats summary */}
      <motion.div variants={itemVariants} className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="rounded-xl border bg-card p-4 text-center">
          <p className="text-2xl font-bold text-rose-700 dark:text-rose-300">{activeBans.length}</p>
          <p className="text-xs text-muted-foreground">{t('admin.activeBan')}</p>
        </div>
        <div className="rounded-xl border bg-card p-4 text-center">
          <p className="text-2xl font-bold text-amber-700 dark:text-foreground">{activeBans.filter((b) => b.ban_until).length}</p>
          <p className="text-xs text-muted-foreground">{t('admin.temporaryBans')}</p>
        </div>
        <div className="rounded-xl border bg-card p-4 text-center">
          <p className="text-2xl font-bold text-foreground">{activeBans.filter((b) => !b.ban_until).length}</p>
          <p className="text-xs text-muted-foreground">{t('admin.permanentBans')}</p>
        </div>
        <div className="rounded-xl border bg-card p-4 text-center">
          <p className="text-2xl font-bold text-muted-foreground">{expiredBans.length}</p>
          <p className="text-xs text-muted-foreground">{t('admin.expiredBans')}</p>
        </div>
      </motion.div>

      {deletedBlocks.length > 0 && (
        <motion.div variants={itemVariants}>
          <details className="rounded-xl border bg-card">
            <summary className="cursor-pointer select-none px-4 py-3 text-sm font-semibold">
              {locale === 'en' ? 'Deleted accounts (email and phone stay blocked from signing up)' : 'حسابات محذوفة (الإيميل والهاتف ممنوعين من التسجيل)'} ({deletedBlocks.length})
            </summary>
            <div className="divide-y border-t">
              {deletedBlocks.map((d) => (
                <div key={d.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-sm">
                  <div className="min-w-0">
                    <p className="truncate font-medium" dir="ltr">{d.email}</p>
                    <p className="text-xs text-muted-foreground" dir="ltr">{d.phone || (locale === 'en' ? 'no phone saved' : 'لا يوجد رقم هاتف محفوظ')} · {formatDate(d.banned_at)}</p>
                  </div>
                  <button
                    onClick={() => handleUnbanUser(d.email, d.id)}
                    disabled={unbanningEmail === d.email}
                    className="rounded-lg border px-3 py-1.5 text-xs font-medium hover:bg-muted disabled:opacity-50"
                  >
                    {locale === 'en' ? 'Allow again' : 'السماح مرة أخرى'}
                  </button>
                </div>
              ))}
            </div>
          </details>
        </motion.div>
      )}

      {bannedUsers.length === 0 ? (
        <motion.div
          variants={itemVariants}
          className="flex flex-col items-center justify-center rounded-xl border border-dashed border-rose-300 bg-rose-50/30 py-16 dark:border-rose-500/30 dark:bg-rose-500/15"
        >
          <div className="flex h-16 w-16 items-center justify-center rounded-full bg-rose-100 dark:bg-white/15 dark:border dark:border-border mb-4">
            <Ban className="h-8 w-8 text-rose-600 dark:text-rose-300" />
          </div>
          <p className="text-lg font-semibold text-foreground mb-1">{t('admin.noBannedUsers')}</p>
          <p className="text-sm text-muted-foreground">{t('admin.bannedUsersWillAppear')}</p>
        </motion.div>
      ) : (
        <motion.div variants={containerVariants} className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {bannedUsers.map((banned) => {
            const expired = isBanExpired(banned);
            const isActive = banned.is_active && !expired;
            const isPermanent = !banned.ban_until;

            return (
              <motion.div key={banned.id} variants={itemVariants} {...cardHover}>
                <div className={`group rounded-xl border bg-card p-5 shadow-sm hover:shadow-md transition-shadow ${!isActive ? 'opacity-60' : ''}`}>
                  <div className="flex items-center gap-3 mb-3">
                    <div className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-sm font-bold ${
                      isActive
                        ? isPermanent
                          ? 'bg-rose-100 dark:bg-rose-500/15 text-rose-700 dark:text-rose-300'
                          : 'bg-amber-100 dark:bg-white/10 text-amber-700 dark:text-foreground'
                        : 'bg-gray-100 dark:bg-gray-800/40 text-gray-500 dark:text-gray-500'
                    }`}>
                      {isPermanent ? <Ban className="h-5 w-5" /> : <Clock className="h-5 w-5" />}
                    </div>
                    <div className="min-w-0 flex-1">
                      <h3 className="font-semibold text-foreground truncate text-sm">
                        {banned.user_name || banned.email}
                      </h3>
                      <p className="text-xs text-muted-foreground truncate">{banned.email}</p>
                      <p className="text-xs text-muted-foreground flex items-center gap-1 mt-1">
                        <Calendar className="h-3 w-3" />
                        {formatDate(banned.banned_at)}
                      </p>
                    </div>
                  </div>

                  {/* Ban status badge */}
                  <div className="mb-3">
                    <span className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-bold border ${
                      isActive
                        ? isPermanent
                          ? 'bg-rose-100 text-rose-700 border-rose-200 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/30'
                          : 'bg-amber-100 dark:bg-white/10 text-amber-700 dark:text-foreground border-amber-200 dark:border-border'
                        : 'bg-gray-100 dark:bg-gray-800/40 text-gray-500 dark:text-gray-500 border-gray-200 dark:border-gray-800/60'
                    }`}>
                      {isActive
                        ? isPermanent
                          ? t('admin.permanentBanLabel')
                          : t('admin.temporaryRemaining', { time: formatRemaining(banned.ban_until!) })
                        : t('admin.expiredLabel')
                      }
                    </span>
                  </div>

                  {/* Ban end date for temporary bans */}
                  {isActive && banned.ban_until && (
                    <p className="text-xs text-muted-foreground mb-2 flex items-center gap-1">
                      <Clock className="h-3 w-3" />
                      {t('admin.expiresAt')}: {formatDate(banned.ban_until)}
                    </p>
                  )}

                  {banned.reason && (
                    <p className="text-xs text-muted-foreground mb-2 bg-muted/30 rounded-lg p-2 break-words">
                      {banned.reason}
                    </p>
                  )}

                  {banned.banned_by_name && (
                    <p className="text-xs text-muted-foreground mb-2">
                      {t('admin.bannedByLabel', { name: banned.banned_by_name })}
                    </p>
                  )}

                  <div className="flex items-center justify-end pt-2 border-t gap-2">
                    {isActive ? (
                      <button
                        onClick={() => handleUnbanUser(banned.email, banned.id)}
                        disabled={unbanningEmail === banned.email}
                        className="flex items-center gap-1.5 rounded-lg bg-sky-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-800 transition-colors disabled:opacity-60 dark:bg-sky-700 dark:text-white"
                      >
                        {unbanningEmail === banned.email ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Unlock className="h-3.5 w-3.5" />
                        )}
                        {t('admin.unban')}
                      </button>
                    ) : (
                      <span className="text-xs text-muted-foreground">{t('admin.banLifted')}</span>
                    )}
                  </div>
                </div>
              </motion.div>
            );
          })}
        </motion.div>
      )}
    </motion.div>
    );
  };

  // -------------------------------------------------------
  // Render: Announcements Section
  // -------------------------------------------------------
  const renderAnnouncements = () => {
    const priorityLabel = (p: string) => {
      switch (p) {
        case 'urgent': return t('admin.announcementPriority.urgent');
        case 'high': return t('admin.announcementPriority.high');
        case 'normal': return t('admin.announcementPriority.normal');
        case 'low': return t('admin.announcementPriority.low');
        default: return p;
      }
    };
    const priorityClass = (p: string) => {
      switch (p) {
        case 'urgent': return 'bg-rose-100 text-rose-700 border-rose-200 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/30';
        case 'high': return 'bg-amber-100 dark:bg-white/10 text-amber-700 dark:text-foreground border-amber-200 dark:border-border';
        case 'normal': return 'bg-sky-100 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-sky-700 dark:text-foreground border-sky-200 dark:border-border';
        case 'low': return 'bg-gray-100 dark:bg-gray-800/40 text-gray-700 dark:text-gray-500 border-gray-200 dark:border-gray-800/60';
        default: return 'bg-gray-100 dark:bg-gray-800/40 text-gray-700 dark:text-gray-500 border-gray-200 dark:border-gray-800/60';
      }
    };

    return (
      <motion.div variants={containerVariants} initial="hidden" animate="visible" className="space-y-6">
        {/* Header */}
        <motion.div variants={itemVariants} className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <h2 className="text-2xl font-bold text-foreground">{t('admin.announcementsTitle')}</h2>
            <p className="text-muted-foreground mt-1">{t('admin.announcementsDesc')}</p>
          </div>
          <button
            onClick={() => setCreateAnnouncementOpen(true)}
            className="flex items-center gap-2 rounded-lg bg-sky-700 px-4 py-2.5 text-sm font-medium text-white shadow-sm transition-colors hover:bg-sky-800 dark:bg-sky-700 dark:text-white"
          >
            <Plus className="h-4 w-4" />
            {t('admin.newAnnouncement')}
          </button>
        </motion.div>

        {announcements.length === 0 ? (
          <motion.div
            variants={itemVariants}
            className="flex flex-col items-center justify-center rounded-xl border border-dashed border-sky-300 bg-sky-50/30 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm py-16 dark:border-border"
          >
            <div className="flex h-16 w-16 items-center justify-center rounded-full bg-sky-100 dark:bg-white/15 dark:border dark:border-border mb-4">
              <Megaphone className="h-8 w-8 text-sky-700 dark:text-foreground" />
            </div>
            <p className="text-lg font-semibold text-foreground mb-1">{t('admin.noAnnouncements')}</p>
            <p className="text-sm text-muted-foreground mb-4">{t('admin.noAnnouncementsDesc')}</p>
            <button
              onClick={() => setCreateAnnouncementOpen(true)}
              className="flex items-center gap-2 rounded-lg bg-sky-700 px-4 py-2 text-sm font-medium text-white shadow-sm hover:bg-sky-800 dark:bg-sky-700 dark:text-white"
            >
              <Plus className="h-4 w-4" />
              {t('admin.createAnnouncementBtn')}
            </button>
          </motion.div>
        ) : (
          <motion.div variants={containerVariants} className="space-y-4">
            {announcements.map((ann) => (
              <motion.div key={ann.id} variants={itemVariants}>
                <div className={`group rounded-xl border bg-card p-5 shadow-sm hover:shadow-md transition-shadow ${!ann.is_active ? 'opacity-60' : ''}`}>
                  <div className="flex items-start gap-3">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-sky-100 dark:bg-white/15 dark:border dark:border-border transition-transform group-hover:scale-110">
                      <Megaphone className="h-5 w-5 text-sky-700 dark:text-foreground" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 mb-1">
                        <h3 className="font-semibold text-foreground truncate">{ann.title}</h3>
                        <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-bold border ${priorityClass(ann.priority)}`}>
                          {priorityLabel(ann.priority)}
                        </span>
                        {!ann.is_active && (
                          <span className="inline-flex rounded-full px-2 py-0.5 text-xs font-bold border bg-gray-100 dark:bg-gray-800/40 text-gray-600 dark:text-gray-500 border-gray-200 dark:border-gray-800/60">
                            {t('admin.stopped')}
                          </span>
                        )}
                      </div>
                      <p className="text-sm text-muted-foreground line-clamp-2 break-words">{ann.content}</p>
                      <p className="text-xs text-muted-foreground mt-2 flex items-center gap-1">
                        <Calendar className="h-3 w-3" />
                        {formatDate(ann.created_at)}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 mt-3 pt-3 border-t">
                    <button
                      onClick={() => handleToggleAnnouncement(ann.id, ann.is_active)}
                      className="flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors border-sky-200 dark:border-border text-sky-800 dark:text-foreground hover:bg-sky-50 dark:hover:bg-sky-900/20"
                    >
                      {ann.is_active ? (
                        <>
                          <ToggleRight className="h-3.5 w-3.5" />
                          {t('admin.pause')}
                        </>
                      ) : (
                        <>
                          <ToggleLeft className="h-3.5 w-3.5" />
                          {t('admin.resume')}
                        </>
                      )}
                    </button>
                    <button
                      onClick={() => handleDeleteAnnouncement(ann.id)}
                      disabled={deletingAnnouncementId === ann.id}
                      className="flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-500/30 bg-rose-50 dark:bg-rose-500/15 hover:bg-rose-100 dark:hover:bg-rose-900/50 transition-colors"
                    >
                      {deletingAnnouncementId === ann.id ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Trash2 className="h-3.5 w-3.5" />
                      )}
                      {t('common.delete')}
                    </button>
                  </div>
                </div>
              </motion.div>
            ))}
          </motion.div>
        )}

        {/* Create announcement modal */}
        <AnimatePresence>
          {createAnnouncementOpen && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0, pointerEvents: 'none' as const }}
              className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4"
              onClick={() => { if (!creatingAnnouncement) setCreateAnnouncementOpen(false); }}
            >
              <motion.div
                initial={{ scale: 0.95, opacity: 0, y: 10 }}
                animate={{ scale: 1, opacity: 1, y: 0 }}
                exit={{ scale: 0.95, opacity: 0, y: 10, pointerEvents: 'none' as const }}
                transition={{ type: 'spring', stiffness: 400, damping: 30 }}
                onClick={(e) => e.stopPropagation()}
                className="w-full max-w-md max-h-[85vh] overflow-y-auto rounded-2xl border bg-background shadow-xl"
                dir={direction}
              >
                <div className="flex items-center justify-between border-b p-5">
                  <h3 className="text-lg font-bold text-foreground flex items-center gap-2">
                    <Megaphone className="h-5 w-5 text-sky-700 dark:text-foreground" />
                    {t('admin.newAnnouncement')}
                  </h3>
                  <button
                    onClick={() => { if (!creatingAnnouncement) setCreateAnnouncementOpen(false); }}
                    className="flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted transition-colors"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>

                <div className="p-5 space-y-4">
                  <div>
                    <label className="text-sm font-medium text-foreground mb-1.5 block">{t('admin.announcementTitle')}</label>
                    <input
                      type="text"
                      value={newAnnTitle}
                      onChange={(e) => setNewAnnTitle(e.target.value)}
                      placeholder={t("admin.announcementTitlePlaceholder")}
                      className="w-full rounded-lg border bg-background px-3 py-2.5 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-sky-600/30 focus:border-sky-600 transition-colors"
                      disabled={creatingAnnouncement}
                      dir={direction}
                    />
                  </div>

                  <div>
                    <label className="text-sm font-medium text-foreground mb-1.5 block">{t('admin.announcementContent')}</label>
                    <textarea
                      value={newAnnContent}
                      onChange={(e) => setNewAnnContent(e.target.value)}
                      placeholder={t("admin.announcementContentPlaceholder")}
                      rows={4}
                      className="w-full rounded-lg border bg-background px-3 py-2.5 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-sky-600/30 focus:border-sky-600 transition-colors resize-none"
                      disabled={creatingAnnouncement}
                      dir={direction}
                    />
                  </div>

                  <div>
                    <label className="text-sm font-medium text-foreground mb-1.5 block">{t('admin.announcementPriorityLabel')}</label>
                    <div className="flex gap-2">
                      {(['low', 'normal', 'high', 'urgent'] as const).map((p) => (
                        <button
                          key={p}
                          onClick={() => setNewAnnPriority(p)}
                          disabled={creatingAnnouncement}
                          className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition-all ${
                            newAnnPriority === p
                              ? 'border-sky-600 bg-sky-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-sky-800 dark:text-foreground'
                              : 'border-border text-muted-foreground hover:bg-muted/50'
                          }`}
                        >
                          {priorityLabel(p)}
                        </button>
                      ))}
                    </div>
                  </div>

                  <button
                    onClick={handleCreateAnnouncement}
                    disabled={creatingAnnouncement || !newAnnTitle.trim() || !newAnnContent.trim()}
                    className="w-full flex items-center justify-center gap-2 rounded-lg bg-sky-700 px-4 py-2.5 text-sm font-medium text-white shadow-sm hover:bg-sky-800 transition-colors disabled:opacity-60 dark:bg-sky-700 dark:text-white"
                  >
                    {creatingAnnouncement ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Plus className="h-4 w-4" />
                    )}
                    {t('admin.createAnnouncement')}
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
  // Period label helper (reports section)
  // -------------------------------------------------------
  const getPeriodLabel = (p: 'day' | 'month' | 'year') => {
    switch (p) {
      case 'day': return t('admin.periodDay');
      case 'month': return t('admin.periodMonth');
      case 'year': return t('admin.periodYear');
    }
  };

  const renderReports = () => (
    <motion.div variants={containerVariants} initial="hidden" animate="visible" className="space-y-6 min-w-0 overflow-x-hidden">
      {/* Header */}
      <motion.div variants={itemVariants} className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-lg sm:text-2xl font-bold text-foreground">{t('admin.reportsTitle')}</h2>
          <p className="text-xs sm:text-sm text-muted-foreground mt-1 truncate">{t('admin.reportsAndPlatformStats')}</p>
        </div>
        <div className="flex items-center gap-2 sm:gap-3">
          <button
            onClick={handleExportReport}
            className="flex items-center gap-1.5 sm:gap-2 rounded-lg bg-sky-700 px-3 py-2 sm:px-4 sm:py-2.5 text-xs sm:text-sm font-medium text-white shadow-sm transition-colors hover:bg-sky-800 whitespace-nowrap dark:bg-sky-700 dark:text-white"
          >
            <Download className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
            {t('admin.exportReport')}
          </button>
        </div>
      </motion.div>

      {/* ─── Stats Cards Row ─── */}
      <motion.div variants={itemVariants} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
        {/* Active Lectures */}
        <motion.div {...cardHover}>
          <div className="rounded-xl border bg-card p-3 sm:p-4 shadow-sm relative overflow-hidden">
            <div className="absolute top-0 start-0 w-full h-1 bg-sky-700 dark:bg-sky-700" />
            <div className="flex items-center gap-2 sm:gap-3">
              <div className="flex h-9 w-9 sm:h-11 sm:w-11 shrink-0 items-center justify-center rounded-xl bg-sky-100 dark:bg-white/15">
                <Radio className="h-4 w-4 sm:h-5 sm:w-5 text-sky-700 dark:text-white" />
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-[10px] sm:text-xs text-muted-foreground flex items-center gap-1.5">
                  {t('admin.activeLectures')}
                  <span className="relative flex h-2.5 w-2.5">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-sky-400 opacity-75 dark:bg-sky-700" />
                    <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-sky-600 dark:bg-sky-700" />
                  </span>
                </p>
                <p className="text-lg sm:text-2xl font-bold text-foreground">
                  {loadingUsageStats ? <Loader2 className="h-4 w-4 sm:h-5 sm:w-5 animate-spin text-sky-700 dark:text-white inline" /> : (usageStats?.activeLectures ?? 0)}
                </p>
              </div>
            </div>
          </div>
        </motion.div>

        {/* Active Users */}
        <motion.div {...cardHover}>
          <div className="rounded-xl border bg-card p-3 sm:p-4 shadow-sm relative overflow-hidden">
            <div className="absolute top-0 start-0 w-full h-1 bg-teal-600 dark:bg-sky-700" />
            <div className="flex items-center gap-2 sm:gap-3">
              <div className="flex h-9 w-9 sm:h-11 sm:w-11 shrink-0 items-center justify-center rounded-xl bg-teal-100 dark:bg-white/15">
                <Activity className="h-4 w-4 sm:h-5 sm:w-5 text-teal-600 dark:text-white" />
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-[10px] sm:text-xs text-muted-foreground">{t('admin.activeUsers')} ({getPeriodLabel(usagePeriod)})</p>
                <div className="flex items-center gap-1 sm:gap-2">
                  <p className="text-lg sm:text-2xl font-bold text-foreground">
                    {loadingUsageStats ? <Loader2 className="h-5 w-5 animate-spin text-teal-600 dark:text-white inline" /> : (usageStats?.activeUsers ?? 0)}
                  </p>
                  {usageStats && usageStats.changes && (
                    <span className={`inline-flex items-center gap-0.5 text-xs font-bold ${usageStats.changes.activeUsers >= 0 ? 'text-sky-700 dark:text-foreground' : 'text-rose-600 dark:text-rose-300'}`}>
                      {usageStats.changes.activeUsers >= 0 ? <ArrowUpRight className="h-3 w-3" /> : <ArrowDownRight className="h-3 w-3" />}
                      {Math.abs(usageStats.changes.activeUsers)}%
                    </span>
                  )}
                </div>
              </div>
            </div>
          </div>
        </motion.div>

        {/* New Registrations */}
        <motion.div {...cardHover}>
          <div className="rounded-xl border bg-card p-3 sm:p-4 shadow-sm relative overflow-hidden">
            <div className="absolute top-0 start-0 w-full h-1 bg-amber-600 dark:bg-white/10 dark:border dark:border-border" />
            <div className="flex items-center gap-2 sm:gap-3">
              <div className="flex h-9 w-9 sm:h-11 sm:w-11 shrink-0 items-center justify-center rounded-xl bg-amber-100 dark:bg-white/15 dark:border dark:border-border">
                <Users className="h-4 w-4 sm:h-5 sm:w-5 text-amber-600 dark:text-foreground" />
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-[10px] sm:text-xs text-muted-foreground">{t('admin.newRegistrations')} ({getPeriodLabel(usagePeriod)})</p>
                <div className="flex items-center gap-1 sm:gap-2">
                  <p className="text-lg sm:text-2xl font-bold text-foreground">
                    {loadingUsageStats ? <Loader2 className="h-5 w-5 animate-spin text-amber-600 dark:text-foreground inline" /> : (usageStats?.newRegistrations ?? 0)}
                  </p>
                  {usageStats && usageStats.changes && (
                    <span className={`inline-flex items-center gap-0.5 text-xs font-bold ${usageStats.changes.newRegistrations >= 0 ? 'text-sky-700 dark:text-foreground' : 'text-rose-600 dark:text-rose-300'}`}>
                      {usageStats.changes.newRegistrations >= 0 ? <ArrowUpRight className="h-3 w-3" /> : <ArrowDownRight className="h-3 w-3" />}
                      {Math.abs(usageStats.changes.newRegistrations)}%
                    </span>
                  )}
                </div>
              </div>
            </div>
          </div>
        </motion.div>

        {/* Attendance Sessions */}
        <motion.div {...cardHover}>
          <div className="rounded-xl border bg-card p-3 sm:p-4 shadow-sm relative overflow-hidden">
            <div className="absolute top-0 start-0 w-full h-1 bg-sky-700 dark:bg-white/10 dark:border dark:border-border" />
            <div className="flex items-center gap-2 sm:gap-3">
              <div className="flex h-9 w-9 sm:h-11 sm:w-11 shrink-0 items-center justify-center rounded-xl bg-sky-100 dark:bg-white/15 dark:border dark:border-border">
                <ClipboardList className="h-4 w-4 sm:h-5 sm:w-5 text-sky-700 dark:text-foreground" />
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-[10px] sm:text-xs text-muted-foreground">{t('admin.attendanceSessions')} ({getPeriodLabel(usagePeriod)})</p>
                <div className="flex items-center gap-1 sm:gap-2">
                  <p className="text-lg sm:text-2xl font-bold text-foreground">
                    {loadingUsageStats ? <Loader2 className="h-5 w-5 animate-spin text-sky-700 dark:text-foreground inline" /> : (usageStats?.attendanceSessions ?? 0)}
                  </p>
                  {usageStats && usageStats.changes && (
                    <span className={`inline-flex items-center gap-0.5 text-xs font-bold ${usageStats.changes.attendanceSessions >= 0 ? 'text-sky-700 dark:text-foreground' : 'text-rose-600 dark:text-rose-300'}`}>
                      {usageStats.changes.attendanceSessions >= 0 ? <ArrowUpRight className="h-3 w-3" /> : <ArrowDownRight className="h-3 w-3" />}
                      {Math.abs(usageStats.changes.attendanceSessions)}%
                    </span>
                  )}
                </div>
              </div>
            </div>
          </div>
        </motion.div>

        {/* Quizzes Taken */}
        <motion.div {...cardHover}>
          <div className="rounded-xl border bg-card p-3 sm:p-4 shadow-sm relative overflow-hidden">
            <div className="absolute top-0 start-0 w-full h-1 bg-rose-600 dark:bg-white/10 dark:border dark:border-border" />
            <div className="flex items-center gap-2 sm:gap-3">
              <div className="flex h-9 w-9 sm:h-11 sm:w-11 shrink-0 items-center justify-center rounded-xl bg-rose-100 dark:bg-white/15 dark:border dark:border-border">
                <Award className="h-4 w-4 sm:h-5 sm:w-5 text-rose-600 dark:text-rose-300" />
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-[10px] sm:text-xs text-muted-foreground">{t('admin.completedQuizzes')} ({getPeriodLabel(usagePeriod)})</p>
                <div className="flex items-center gap-1 sm:gap-2">
                  <p className="text-lg sm:text-2xl font-bold text-foreground">
                    {loadingUsageStats ? <Loader2 className="h-5 w-5 animate-spin text-rose-600 dark:text-rose-300 inline" /> : (usageStats?.quizzesTaken ?? 0)}
                  </p>
                  {usageStats && usageStats.changes && (
                    <span className={`inline-flex items-center gap-0.5 text-xs font-bold ${usageStats.changes.quizzesTaken >= 0 ? 'text-sky-700 dark:text-foreground' : 'text-rose-600 dark:text-rose-300'}`}>
                      {usageStats.changes.quizzesTaken >= 0 ? <ArrowUpRight className="h-3 w-3" /> : <ArrowDownRight className="h-3 w-3" />}
                      {Math.abs(usageStats.changes.quizzesTaken)}%
                    </span>
                  )}
                </div>
              </div>
            </div>
          </div>
        </motion.div>

        {/* Lectures Created */}
        <motion.div {...cardHover}>
          <div className="rounded-xl border bg-card p-3 sm:p-4 shadow-sm relative overflow-hidden">
            <div className="absolute top-0 start-0 w-full h-1 bg-sky-600 dark:bg-white/10 dark:border dark:border-border" />
            <div className="flex items-center gap-2 sm:gap-3">
              <div className="flex h-9 w-9 sm:h-11 sm:w-11 shrink-0 items-center justify-center rounded-xl bg-sky-100 dark:bg-white/15 dark:border dark:border-border">
                <ClipboardList className="h-4 w-4 sm:h-5 sm:w-5 text-sky-600 dark:text-foreground" />
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-[10px] sm:text-xs text-muted-foreground">{t('admin.newLectures')} ({getPeriodLabel(usagePeriod)})</p>
                <div className="flex items-center gap-1 sm:gap-2">
                  <p className="text-lg sm:text-2xl font-bold text-foreground">
                    {loadingUsageStats ? <Loader2 className="h-5 w-5 animate-spin text-sky-600 dark:text-foreground inline" /> : (usageStats?.lecturesCreated ?? 0)}
                  </p>
                  {usageStats && usageStats.changes && (
                    <span className={`inline-flex items-center gap-0.5 text-xs font-bold ${usageStats.changes.lecturesCreated >= 0 ? 'text-sky-700 dark:text-foreground' : 'text-rose-600 dark:text-rose-300'}`}>
                      {usageStats.changes.lecturesCreated >= 0 ? <ArrowUpRight className="h-3 w-3" /> : <ArrowDownRight className="h-3 w-3" />}
                      {Math.abs(usageStats.changes.lecturesCreated)}%
                    </span>
                  )}
                </div>
              </div>
            </div>
          </div>
        </motion.div>

        {/* Assignments Created */}
        <motion.div {...cardHover}>
          <div className="rounded-xl border bg-card p-3 sm:p-4 shadow-sm relative overflow-hidden">
            <div className="absolute top-0 start-0 w-full h-1 bg-orange-600 dark:bg-white/10 dark:border dark:border-border" />
            <div className="flex items-center gap-2 sm:gap-3">
              <div className="flex h-9 w-9 sm:h-11 sm:w-11 shrink-0 items-center justify-center rounded-xl bg-orange-100 dark:bg-white/15 dark:border dark:border-border dark:bg-white/15 dark:border dark:border-border dark:border dark:border-border">
                <ClipboardList className="h-4 w-4 sm:h-5 sm:w-5 text-orange-600 dark:text-foreground" />
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-[10px] sm:text-xs text-muted-foreground">{t('admin.newAssignments')} ({getPeriodLabel(usagePeriod)})</p>
                <div className="flex items-center gap-1 sm:gap-2">
                  <p className="text-lg sm:text-2xl font-bold text-foreground">
                    {loadingUsageStats ? <Loader2 className="h-5 w-5 animate-spin text-orange-600 inline dark:text-foreground" /> : (usageStats?.assignmentsCreated ?? 0)}
                  </p>
                  {usageStats && usageStats.changes && (
                    <span className={`inline-flex items-center gap-0.5 text-xs font-bold ${usageStats.changes.assignmentsCreated >= 0 ? 'text-sky-700 dark:text-foreground' : 'text-rose-600 dark:text-rose-300'}`}>
                      {usageStats.changes.assignmentsCreated >= 0 ? <ArrowUpRight className="h-3 w-3" /> : <ArrowDownRight className="h-3 w-3" />}
                      {Math.abs(usageStats.changes.assignmentsCreated)}%
                    </span>
                  )}
                </div>
              </div>
            </div>
          </div>
        </motion.div>
      </motion.div>

      {/* ─── Period Filter ─── */}
      <motion.div variants={itemVariants}>
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-xs sm:text-sm font-medium text-muted-foreground ms-1">{t('admin.timePeriod')}:</span>
          {(['day', 'month', 'year'] as const).map((p) => (
            <button
              key={p}
              onClick={() => setUsagePeriod(p)}
              className={`rounded-lg border px-3 py-1.5 sm:px-4 sm:py-2 text-xs sm:text-sm font-medium transition-all whitespace-nowrap ${
                usagePeriod === p
                  ? 'border-sky-600 bg-sky-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-sky-800 dark:text-foreground shadow-sm'
                  : 'border-border text-muted-foreground hover:bg-muted/50'
              }`}
            >
              {getPeriodLabel(p)}
            </button>
          ))}
        </div>
      </motion.div>

      {/* ─── Charts Section ─── */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-6 min-w-0">
        {/* Daily Activity Bar Chart */}
        <motion.div variants={itemVariants} className="min-w-0">
          <div className="rounded-xl border bg-card shadow-sm p-3 sm:p-5 overflow-hidden">
            <h3 className="font-semibold text-sm sm:text-base text-foreground mb-3 sm:mb-4 flex items-center gap-2">
              <BarChart3 className="h-4 w-4 text-sky-700 dark:text-foreground" />
              {t('admin.dailyActivity')}
              <span className="text-[10px] sm:text-xs font-normal text-muted-foreground ms-1 hidden sm:inline">{t('admin.last30Days')}</span>
            </h3>
            {usageStats && usageStats.chartData && usageStats.chartData.some((d) => d.users > 0 || d.sessions > 0 || d.quizzes > 0) ? (
              <div className="relative h-52 sm:h-72 min-h-[200px] sm:min-h-[280px] w-full overflow-hidden">
                <ResponsiveContainer width="100%" height="100%">
                  <RechartsBarChart data={usageStats.chartData} margin={{ top: 5, right: 5, left: -10, bottom: 5 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                    <XAxis
                      dataKey="date"
                      tick={{ fontSize: 9, fill: 'var(--muted-foreground)' }}
                      tickLine={false}
                      tickFormatter={(val: string) => {
                        const d = new Date(val);
                        return `${d.getDate()}/${d.getMonth() + 1}`;
                      }}
                      interval={6}
                    />
                    <YAxis
                      tick={{ fontSize: 10, fill: 'var(--muted-foreground)' }}
                      tickLine={false}
                      allowDecimals={false}
                      width={35}
                    />
                    <Tooltip
                      contentStyle={{
                        borderRadius: '8px',
                        border: '1px solid var(--border)',
                        fontSize: '11px',
                        direction: 'rtl',
                        maxWidth: '180px',
                      }}
                      labelFormatter={(val: unknown) => {
                        const d = new Date(String(val));
                        return d.toLocaleDateString(locale, { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' });
                      }}
                    />
                    <Bar dataKey="users" name={t('admin.newRegistrationsChart')} fill="#f59e0b" radius={[2, 2, 0, 0]} />
                    <Bar dataKey="sessions" name={t('admin.attendanceSessionsChart')} fill="#8b5cf6" radius={[2, 2, 0, 0]} />
                    <Bar dataKey="quizzes" name={t('admin.quizzesChart')} fill="#0284c7" radius={[2, 2, 0, 0]} />
                    <Legend
                      content={({ payload }) => (
                        <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 pt-2" style={{ direction: 'rtl' }}>
                          {payload?.map((entry, index) => (
                            <span key={index} className="flex items-center gap-1 text-[9px] sm:text-[10px] text-muted-foreground whitespace-nowrap">
                              <span className="inline-block h-2 w-2 rounded-full shrink-0" style={{ backgroundColor: entry.color }} />
                              {entry.value}
                            </span>
                          ))}
                        </div>
                      )}
                    />
                  </RechartsBarChart>
                </ResponsiveContainer>
              </div>
            ) : (
              <div className="h-52 sm:h-72 flex items-center justify-center text-muted-foreground text-xs sm:text-sm">
                <div className="flex flex-col items-center gap-2">
                  <BarChart3 className="h-8 w-8 sm:h-10 sm:w-10 opacity-30" />
                  <span>{t('admin.noActivityData')}</span>
                </div>
              </div>
            )}
          </div>
        </motion.div>

        {/* Registration Trends Line Chart */}
        <motion.div variants={itemVariants} className="min-w-0">
          <div className="rounded-xl border bg-card shadow-sm p-3 sm:p-5 overflow-hidden">
            <h3 className="font-semibold text-sm sm:text-base text-foreground mb-3 sm:mb-4 flex items-center gap-2">
              <TrendingUp className="h-4 w-4 text-teal-600 dark:text-foreground" />
              {t('admin.registrationTrends')}
              <span className="text-[10px] sm:text-xs font-normal text-muted-foreground ms-1 hidden sm:inline">{t('admin.last12Months')}</span>
            </h3>
            {usageStats && usageStats.registrationTrends && usageStats.registrationTrends.some((d) => d.count > 0) ? (
              <div className="relative h-52 sm:h-72 min-h-[200px] sm:min-h-[280px] w-full overflow-hidden">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={usageStats.registrationTrends} margin={{ top: 5, right: 5, left: -10, bottom: 5 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                    <XAxis
                      dataKey="label"
                      tick={{ fontSize: 9, fill: 'var(--muted-foreground)' }}
                      tickLine={false}
                      interval={2}
                    />
                    <YAxis
                      tick={{ fontSize: 10, fill: 'var(--muted-foreground)' }}
                      tickLine={false}
                      allowDecimals={false}
                      width={35}
                    />
                    <Tooltip
                      contentStyle={{
                        borderRadius: '8px',
                        border: '1px solid var(--border)',
                        fontSize: '11px',
                        direction: 'rtl',
                        maxWidth: '180px',
                      }}
                    />
                    <Line
                      type="monotone"
                      dataKey="count"
                      name={t('admin.registrationCount')}
                      stroke="#14b8a6"
                      strokeWidth={2}
                      dot={{ r: 3, fill: '#14b8a6', stroke: '#fff', strokeWidth: 2 }}
                      activeDot={{ r: 5, fill: '#0d9488' }}
                    />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            ) : (
              <div className="h-52 sm:h-72 flex items-center justify-center text-muted-foreground text-xs sm:text-sm">
                <div className="flex flex-col items-center gap-2">
                  <TrendingUp className="h-8 w-8 sm:h-10 sm:w-10 opacity-30" />
                  <span>{t('admin.noRegistrationData')}</span>
                </div>
              </div>
            )}
          </div>
        </motion.div>
      </div>

      {/* ─── Score Distribution + Quiz Performance ─── */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-6 min-w-0">
        {/* Score Distribution Pie Chart */}
        <motion.div variants={itemVariants} className="min-w-0">
          <div className="rounded-xl border bg-card shadow-sm p-3 sm:p-5 overflow-hidden">
            <h3 className="font-semibold text-sm sm:text-base text-foreground mb-3 sm:mb-4 flex items-center gap-2">
              <Award className="h-4 w-4 text-amber-600 dark:text-foreground" />
              {t('admin.scoreDistribution')}
            </h3>
            {scoreBuckets.total > 0 ? (
              <div className="relative h-48 sm:h-72 min-h-[180px] sm:min-h-[250px] w-full overflow-hidden">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={(() => {
                        const { excellent, veryGood, good, weak } = scoreBuckets;
                        return [
                          { name: t('admin.excellent'), value: excellent },
                          { name: t('admin.veryGood'), value: veryGood },
                          { name: t('admin.good'), value: good },
                          { name: t('admin.weak'), value: weak },
                        ].filter((d) => d.value > 0);
                      })()}
                      cx="50%"
                      cy="45%"
                      innerRadius={30}
                      outerRadius={55}
                      paddingAngle={3}
                      dataKey="value"
                    >
                      <Cell fill="#0284c7" />
                      <Cell fill="#14b8a6" />
                      <Cell fill="#f59e0b" />
                      <Cell fill="#ef4444" />
                    </Pie>
                    <Tooltip
                      contentStyle={{
                        borderRadius: '8px',
                        border: '1px solid #e5e7eb',
                        fontSize: '11px',
                        direction: 'rtl',
                        maxWidth: '160px',
                      }}
                      formatter={((value: unknown, name: unknown) => [value, name]) as never}
                    />
                    <Legend
                      content={({ payload }) => (
                        <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 pt-1" style={{ direction: 'rtl' }}>
                          {payload?.map((entry, index) => (
                            <span key={index} className="flex items-center gap-1 text-[9px] sm:text-[10px] text-muted-foreground whitespace-nowrap">
                              <span className="inline-block h-2 w-2 rounded-full shrink-0" style={{ backgroundColor: entry.color }} />
                              {entry.value}
                            </span>
                          ))}
                        </div>
                      )}
                    />
                  </PieChart>
                </ResponsiveContainer>
              </div>
            ) : (
              <div className="h-48 flex items-center justify-center text-muted-foreground text-xs sm:text-sm">
                {t('admin.noResultsYet')}
              </div>
            )}
          </div>
        </motion.div>

        {/* Quiz performance overview */}
        <motion.div variants={itemVariants} className="min-w-0">
          <div className="rounded-xl border bg-card shadow-sm overflow-hidden">
            <div className="flex items-center justify-between border-b p-3 sm:p-4">
              <h3 className="font-semibold text-sm sm:text-base text-foreground flex items-center gap-2">
                <Award className="h-4 w-4 text-amber-600 dark:text-foreground" />
                {t('admin.quizPerformance')}
              </h3>
              <span className="text-[10px] sm:text-xs text-muted-foreground">{t('admin.resultsCount', { count: scoreBuckets.total })}</span>
            </div>
            <div className="p-3 sm:p-5">
              {scoreBuckets.total === 0 ? (
                <div className="flex flex-col items-center justify-center py-8 text-muted-foreground">
                  <Award className="h-10 w-10 mb-2 opacity-40" />
                  <p className="text-sm">{t('admin.noQuizResults')}</p>
                </div>
              ) : (
                <div className="space-y-4">
                  <div>
                    <p className="text-sm font-medium text-foreground mb-3">{t('admin.scoreDistribution')}</p>
                    {(() => {
                      const { excellent, veryGood, good, weak } = scoreBuckets;
                      const total = scoreBuckets.total;
                      return (
                        <div className="space-y-2">
                          <div className="flex items-center gap-3">
                            <div className="h-3 w-3 rounded-full bg-sky-600 shrink-0 dark:bg-white/10 dark:border dark:border-border" />
                            <span className="text-sm text-muted-foreground flex-1">{t('admin.excellent90')}</span>
                            <span className="text-sm font-bold text-foreground">{excellent}</span>
                            <span className="text-xs text-muted-foreground">({total > 0 ? Math.round((excellent / total) * 100) : 0}%)</span>
                          </div>
                          <div className="flex items-center gap-3">
                            <div className="h-3 w-3 rounded-full bg-teal-500 shrink-0 dark:bg-white/10 dark:border dark:border-border" />
                            <span className="text-sm text-muted-foreground flex-1">{t('admin.veryGood75')}</span>
                            <span className="text-sm font-bold text-foreground">{veryGood}</span>
                            <span className="text-xs text-muted-foreground">({total > 0 ? Math.round((veryGood / total) * 100) : 0}%)</span>
                          </div>
                          <div className="flex items-center gap-3">
                            <div className="h-3 w-3 rounded-full bg-amber-500 shrink-0 dark:bg-white/10 dark:border dark:border-border" />
                            <span className="text-sm text-muted-foreground flex-1">{t('admin.good60')}</span>
                            <span className="text-sm font-bold text-foreground">{good}</span>
                            <span className="text-xs text-muted-foreground">({total > 0 ? Math.round((good / total) * 100) : 0}%)</span>
                          </div>
                          <div className="flex items-center gap-3">
                            <div className="h-3 w-3 rounded-full bg-rose-500 shrink-0 dark:bg-rose-500/20 dark:backdrop-blur-md dark:border dark:border-rose-500/30" />
                            <span className="text-sm text-muted-foreground flex-1">{t('admin.weakBelow60')}</span>
                            <span className="text-sm font-bold text-foreground">{weak}</span>
                            <span className="text-xs text-muted-foreground">({total > 0 ? Math.round((weak / total) * 100) : 0}%)</span>
                          </div>
                        </div>
                      );
                    })()}
                  </div>
                  <div className="pt-3 border-t">
                    <p className="text-sm font-medium text-foreground mb-3">{t('admin.latestResults')}</p>
                    <div className="space-y-2 max-h-48 overflow-y-auto custom-scrollbar">
                      {allScores.slice(0, 6).map((score) => {
                        const pct = scorePercentage(score.score, score.total);
                        return (
                          <div key={score.id} className="flex items-center gap-3 p-2 rounded-lg bg-muted/30">
                            <div className="min-w-0 flex-1">
                              <p className="text-sm font-medium text-foreground truncate">{score.quiz_title}</p>
                              <p className="text-xs text-muted-foreground">
                                {score.score}/{score.total} · {formatDate(score.completed_at)}
                              </p>
                            </div>
                            <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-xs font-bold ${pctColorClass(pct)}`}>
                              {pct}%
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        </motion.div>
      </div>

      {/* ─── Detailed Statistics Table ─── */}
      <motion.div variants={itemVariants}>
        <div className="rounded-xl border bg-card shadow-sm overflow-hidden">
          <div className="flex items-center justify-between border-b p-3 sm:p-4">
            <h3 className="font-semibold text-sm sm:text-base text-foreground flex items-center gap-2">
              <TrendingUp className="h-4 w-4 text-sky-700 dark:text-foreground" />
              {t('admin.detailedStats')}
            </h3>
            <span className="text-[10px] sm:text-xs text-muted-foreground hidden sm:inline">{t('admin.comparedToPrevious')}</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[400px]">
              <thead className="bg-muted/50 sticky top-0">
                <tr className="text-[10px] sm:text-xs text-muted-foreground">
                  <th className="text-end font-medium p-2 sm:p-3">{t('admin.indicator')}</th>
                  <th className="text-center font-medium p-2 sm:p-3">{t('admin.currentCount')}</th>
                  <th className="text-center font-medium p-2 sm:p-3">{t('admin.previousPeriod')}</th>
                  <th className="text-center font-medium p-2 sm:p-3">{t('admin.change')}</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {usageStats ? (
                  <>
                    <tr className="hover:bg-muted/30 transition-colors">
                      <td className="p-3">
                        <div className="flex items-center gap-2">
                          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-teal-100 dark:bg-white/15 dark:border dark:border-border">
                            <Activity className="h-3.5 w-3.5 text-teal-600 dark:text-foreground" />
                          </div>
                          <span className="text-sm font-medium text-foreground">{t('admin.activeUsers')}</span>
                        </div>
                      </td>
                      <td className="p-3 text-center">
                        <span className="text-sm font-bold text-foreground">{usageStats.activeUsers}</span>
                      </td>
                      <td className="p-3 text-center">
                        <span className="text-sm text-muted-foreground">{usageStats.prevData?.activeUsers ?? '—'}</span>
                      </td>
                      <td className="p-3 text-center">
                        {usageStats.changes && (
                          <span className={`inline-flex items-center gap-0.5 rounded-full px-2.5 py-0.5 text-xs font-bold ${usageStats.changes.activeUsers >= 0 ? 'bg-sky-100 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-sky-700 dark:text-foreground' : 'bg-rose-100 dark:bg-rose-500/15 text-rose-700 dark:text-rose-300'}`}>
                            {usageStats.changes.activeUsers >= 0 ? <ArrowUpRight className="h-3 w-3" /> : <ArrowDownRight className="h-3 w-3" />}
                            {Math.abs(usageStats.changes.activeUsers)}%
                          </span>
                        )}
                      </td>
                    </tr>
                    <tr className="hover:bg-muted/30 transition-colors">
                      <td className="p-3">
                        <div className="flex items-center gap-2">
                          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-amber-100 dark:bg-white/15 dark:border dark:border-border">
                            <Users className="h-3.5 w-3.5 text-amber-600 dark:text-foreground" />
                          </div>
                          <span className="text-sm font-medium text-foreground">{t('admin.newRegistrations')}</span>
                        </div>
                      </td>
                      <td className="p-3 text-center">
                        <span className="text-sm font-bold text-foreground">{usageStats.newRegistrations}</span>
                      </td>
                      <td className="p-3 text-center">
                        <span className="text-sm text-muted-foreground">{usageStats.prevData?.newRegistrations ?? '—'}</span>
                      </td>
                      <td className="p-3 text-center">
                        {usageStats.changes && (
                          <span className={`inline-flex items-center gap-0.5 rounded-full px-2.5 py-0.5 text-xs font-bold ${usageStats.changes.newRegistrations >= 0 ? 'bg-sky-100 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-sky-700 dark:text-foreground' : 'bg-rose-100 dark:bg-rose-500/15 text-rose-700 dark:text-rose-300'}`}>
                            {usageStats.changes.newRegistrations >= 0 ? <ArrowUpRight className="h-3 w-3" /> : <ArrowDownRight className="h-3 w-3" />}
                            {Math.abs(usageStats.changes.newRegistrations)}%
                          </span>
                        )}
                      </td>
                    </tr>
                    <tr className="hover:bg-muted/30 transition-colors">
                      <td className="p-3">
                        <div className="flex items-center gap-2">
                          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-sky-100 dark:bg-white/15 dark:border dark:border-border">
                            <ClipboardList className="h-3.5 w-3.5 text-sky-700 dark:text-foreground" />
                          </div>
                          <span className="text-sm font-medium text-foreground">{t('admin.attendanceSessions')}</span>
                        </div>
                      </td>
                      <td className="p-3 text-center">
                        <span className="text-sm font-bold text-foreground">{usageStats.attendanceSessions}</span>
                      </td>
                      <td className="p-3 text-center">
                        <span className="text-sm text-muted-foreground">{usageStats.prevData?.attendanceSessions ?? '—'}</span>
                      </td>
                      <td className="p-3 text-center">
                        {usageStats.changes && (
                          <span className={`inline-flex items-center gap-0.5 rounded-full px-2.5 py-0.5 text-xs font-bold ${usageStats.changes.attendanceSessions >= 0 ? 'bg-sky-100 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-sky-700 dark:text-foreground' : 'bg-rose-100 dark:bg-rose-500/15 text-rose-700 dark:text-rose-300'}`}>
                            {usageStats.changes.attendanceSessions >= 0 ? <ArrowUpRight className="h-3 w-3" /> : <ArrowDownRight className="h-3 w-3" />}
                            {Math.abs(usageStats.changes.attendanceSessions)}%
                          </span>
                        )}
                      </td>
                    </tr>
                    <tr className="hover:bg-muted/30 transition-colors">
                      <td className="p-3">
                        <div className="flex items-center gap-2">
                          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-sky-100 dark:bg-white/15 dark:border dark:border-border dark:bg-white/15 dark:border dark:border-border dark:border dark:border-border">
                            <Award className="h-3.5 w-3.5 text-sky-700 dark:text-foreground" />
                          </div>
                          <span className="text-sm font-medium text-foreground">{t('admin.completedQuizzes')}</span>
                        </div>
                      </td>
                      <td className="p-3 text-center">
                        <span className="text-sm font-bold text-foreground">{usageStats.quizzesTaken}</span>
                      </td>
                      <td className="p-3 text-center">
                        <span className="text-sm text-muted-foreground">{usageStats.prevData?.quizzesTaken ?? '—'}</span>
                      </td>
                      <td className="p-3 text-center">
                        {usageStats.changes && (
                          <span className={`inline-flex items-center gap-0.5 rounded-full px-2.5 py-0.5 text-xs font-bold ${usageStats.changes.quizzesTaken >= 0 ? 'bg-sky-100 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-sky-700 dark:text-foreground' : 'bg-rose-100 dark:bg-rose-500/15 text-rose-700 dark:text-rose-300'}`}>
                            {usageStats.changes.quizzesTaken >= 0 ? <ArrowUpRight className="h-3 w-3" /> : <ArrowDownRight className="h-3 w-3" />}
                            {Math.abs(usageStats.changes.quizzesTaken)}%
                          </span>
                        )}
                      </td>
                    </tr>
                    <tr className="hover:bg-muted/30 transition-colors">
                      <td className="p-3">
                        <div className="flex items-center gap-2">
                          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-rose-100 dark:bg-white/15 dark:border dark:border-border">
                            <Radio className="h-3.5 w-3.5 text-rose-600 dark:text-rose-300" />
                          </div>
                          <span className="text-sm font-medium text-foreground">{t('admin.currentlyActiveLectures')}</span>
                        </div>
                      </td>
                      <td className="p-3 text-center">
                        <span className="text-sm font-bold text-foreground flex items-center justify-center gap-1.5">
                          {usageStats.activeLectures}
                          {usageStats.activeLectures > 0 && (
                            <span className="relative flex h-2.5 w-2.5">
                              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-sky-400 opacity-75 dark:bg-white/10 dark:border dark:border-border" />
                              <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-sky-600 dark:bg-white/10 dark:border dark:border-border" />
                            </span>
                          )}
                        </span>
                      </td>
                      <td className="p-3 text-center">
                        <span className="text-xs text-muted-foreground">—</span>
                      </td>
                      <td className="p-3 text-center">
                        <span className="inline-flex rounded-full px-2.5 py-0.5 text-xs font-bold bg-sky-100 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-sky-700 dark:text-foreground">
                          {t('admin.live')}
                        </span>
                      </td>
                    </tr>
                  </>
                ) : (
                  <tr>
                    <td colSpan={4} className="p-6 text-center text-muted-foreground text-sm">
                      {loadingUsageStats ? (
                        <div className="flex items-center justify-center gap-2">
                          <Loader2 className="h-4 w-4 animate-spin" />
                          {t('admin.loadingStats')}
                        </div>
                      ) : (
                        t('common.noData')
                      )}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </motion.div>

      {/* ─── Platform Overview Summary ─── */}
      <motion.div variants={itemVariants}>
        <div className="rounded-xl border bg-card shadow-sm p-3 sm:p-5 overflow-hidden">
          <h3 className="font-semibold text-sm sm:text-base text-foreground mb-3 sm:mb-4 flex items-center gap-2">
            <BarChart3 className="h-4 w-4 text-sky-700 dark:text-foreground" />
            {t('admin.platformStatsSummary')}
          </h3>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 sm:gap-4">
            <div className="text-center p-2 sm:p-3 rounded-lg bg-sky-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm border border-sky-100 dark:border-border">
              <p className="text-lg sm:text-2xl font-bold text-sky-800 dark:text-foreground">{userTotals.total}</p>
              <p className="text-[10px] sm:text-xs text-sky-700 dark:text-foreground mt-0.5 sm:mt-1">{t('admin.userLabel')}</p>
            </div>
            <div className="text-center p-2 sm:p-3 rounded-lg bg-sky-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm border border-sky-100 dark:border-border">
              <p className="text-lg sm:text-2xl font-bold text-sky-700 dark:text-foreground">{allSubjects.length}</p>
              <p className="text-[10px] sm:text-xs text-sky-700 dark:text-foreground mt-0.5 sm:mt-1">{t('admin.subjectLabel')}</p>
            </div>
            <div className="text-center p-2 sm:p-3 rounded-lg bg-teal-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm border border-teal-100 dark:border-border">
              <p className="text-lg sm:text-2xl font-bold text-teal-700 dark:text-foreground">{totalQuizzes}</p>
              <p className="text-[10px] sm:text-xs text-teal-600 dark:text-foreground mt-0.5 sm:mt-1">{t('admin.quizLabel')}</p>
            </div>
            <div className="text-center p-2 sm:p-3 rounded-lg bg-amber-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm border border-amber-100 dark:border-border">
              <p className="text-lg sm:text-2xl font-bold text-amber-700 dark:text-foreground">{avgPlatformScore}%</p>
              <p className="text-[10px] sm:text-xs text-amber-600 dark:text-foreground mt-0.5 sm:mt-1">{t('admin.avgScore')}</p>
            </div>
          </div>
        </div>
      </motion.div>

      {/* ─── User Distribution Cards ─── */}
      <div className="grid grid-cols-3 gap-2 sm:gap-4">
        <motion.div variants={itemVariants}>
          <div className="rounded-xl border bg-card p-2 sm:p-5 shadow-sm">
            <div className="flex items-center gap-1.5 sm:gap-3 mb-1 sm:mb-3">
              <div className="flex h-7 w-7 sm:h-10 sm:w-10 shrink-0 items-center justify-center rounded-lg bg-sky-100 dark:bg-white/15 dark:border dark:border-border">
                <Shield className="h-3.5 w-3.5 sm:h-5 sm:w-5 text-sky-700 dark:text-foreground" />
              </div>
              <div className="min-w-0">
                <p className="text-[10px] sm:text-sm text-muted-foreground truncate">{t('admin.supervisors')}</p>
                <p className="text-base sm:text-2xl font-bold text-sky-800 dark:text-foreground">{adminCount}</p>
              </div>
            </div>
          </div>
        </motion.div>

        <motion.div variants={itemVariants}>
          <div className="rounded-xl border bg-card p-2 sm:p-5 shadow-sm">
            <div className="flex items-center gap-1.5 sm:gap-3 mb-1 sm:mb-3">
              <div className="flex h-7 w-7 sm:h-10 sm:w-10 shrink-0 items-center justify-center rounded-lg bg-sky-100 dark:bg-white/15 dark:border dark:border-border">
                <GraduationCap className="h-3.5 w-3.5 sm:h-5 sm:w-5 text-sky-700 dark:text-foreground" />
              </div>
              <div className="min-w-0">
                <p className="text-[10px] sm:text-sm text-muted-foreground truncate">{t('admin.statTeachers')}</p>
                <p className="text-base sm:text-2xl font-bold text-sky-800 dark:text-foreground">{teacherCount}</p>
              </div>
            </div>
          </div>
        </motion.div>

        <motion.div variants={itemVariants}>
          <div className="rounded-xl border bg-card p-2 sm:p-5 shadow-sm">
            <div className="flex items-center gap-1.5 sm:gap-3 mb-1 sm:mb-3">
              <div className="flex h-7 w-7 sm:h-10 sm:w-10 shrink-0 items-center justify-center rounded-lg bg-teal-100 dark:bg-white/15 dark:border dark:border-border">
                <Users className="h-3.5 w-3.5 sm:h-5 sm:w-5 text-teal-600 dark:text-foreground" />
              </div>
              <div className="min-w-0">
                <p className="text-[10px] sm:text-sm text-muted-foreground truncate">{t('admin.statStudents')}</p>
                <p className="text-base sm:text-2xl font-bold text-teal-700 dark:text-foreground">{studentCount}</p>
              </div>
            </div>
          </div>
        </motion.div>
      </div>
    </motion.div>
  );

  // -------------------------------------------------------
  // Main Render
  // -------------------------------------------------------
  return (
    <div className="flex min-h-screen overflow-x-hidden" dir={direction}>
      {/* Header */}
      <AppHeader
        userName={profile.name}
        userId={profile.id}
        userRole={profile.role as 'student' | 'teacher' | 'admin' | 'superadmin'}
        userGender={profile.gender}
        titleId={profile.title_id}
        avatarUrl={profile.avatar_url ?? undefined}
        onSignOut={onSignOut}
        onOpenSettings={() => handleSectionChange('settings')}
        onToggleSidebar={() => setSidebarOpen(!sidebarOpen)}
        sidebarCollapsed={!sidebarOpen}
      />

      {/* Sidebar */}
      <AppSidebar
        role={profile.role as 'student' | 'teacher' | 'admin'}
        activeSection={activeSection}
        onSectionChange={handleSectionChange}
        customNavItems={buildAdminNavItems(t as unknown as (key: string) => string, profile.role, capabilities)}
      />

      {/* Main content - dynamic offset for collapsible sidebar */}
      <main
        className={`flex-1 min-w-0 overflow-x-hidden pt-14 md:pt-16 pb-20 md:pb-0 transition-[margin,padding] duration-300 ease-in-out ${
          sidebarOpen ? 'md:ps-64' : 'md:ps-[68px]'
        }`}
        style={{ marginTop: bannerHeight ? `${bannerHeight}px` : 0 }}
      >
        <div className="mx-auto max-w-7xl p-3 md:p-8 min-w-0">
          <div className="mb-4 empty:hidden"><AnnouncementsBanner userId={profile.id} /></div>
          {loadingData ? renderLoading() : (
            <AnimatePresence mode="wait">
              {activeSection === 'dashboard' && (
                <motion.div key="dashboard" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }} transition={{ duration: 0.2 }}>
                  {renderDashboard()}
                </motion.div>
              )}
              {activeSection === 'goals' && (
                <motion.div key="goals" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }} transition={{ duration: 0.2 }}>
                  <AdminGoalsSection />
                </motion.div>
              )}
              {activeSection === 'users' && (
                <motion.div key="users" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }} transition={{ duration: 0.2 }}>
                  <TeacherVisibilityCard />
                  {renderUsers()}
                </motion.div>
              )}
              {activeSection === 'subjects' && (
                <motion.div key="subjects" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }} transition={{ duration: 0.2 }}>
                  {renderSubjects()}
                </motion.div>
              )}
              {activeSection === 'announcements' && (
                <motion.div key="announcements" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }} transition={{ duration: 0.2 }}>
                  {renderAnnouncements()}
                </motion.div>
              )}
              {activeSection === 'platformAnnouncements' && (
                <motion.div key="platformAnnouncements" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }} transition={{ duration: 0.2 }}>
                  <PlatformAnnouncementsSection profile={profile} />
                </motion.div>
              )}
              {activeSection === 'banned' && (
                <motion.div key="banned" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }} transition={{ duration: 0.2 }}>
                  {renderBannedUsers()}
                </motion.div>
              )}
              {activeSection === 'comments' && (
                <motion.div key="comments" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }} transition={{ duration: 0.2 }}>
                  {renderCommentModeration()}
                </motion.div>
              )}
              {activeSection === 'performanceTracking' && (
                <motion.div key="performanceTracking" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }} transition={{ duration: 0.2 }}>
                  <AdminPerformanceTrackingSection profile={profile} />
                </motion.div>
              )}
              {activeSection === 'visits' && (
                <motion.div key="visits" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }} transition={{ duration: 0.2 }} className="space-y-4">
                  <div className="flex flex-wrap gap-2">
                    {([['visits', 'admin.visits.tabVisits'], ['downloads', 'admin.visits.tabDownloads']] as const).map(([id, key]) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => { setVisitsTab(id); storeSetAdminSection('visits'); }}
                        className={`h-10 rounded-full border px-5 text-sm font-medium transition-colors ${visitsTab === id ? 'border-sky-600 bg-sky-600 text-white dark:bg-sky-600 dark:text-white' : 'bg-card text-foreground hover:bg-sky-50'}`}
                      >
                        {t(key)}
                      </button>
                    ))}
                  </div>
                  {visitsTab === 'downloads' ? <AdminDownloads /> : <AdminVisitsSection />}
                </motion.div>
              )}
              {activeSection === 'complaints' && (
                <motion.div key="complaints" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }} transition={{ duration: 0.2 }} className="space-y-4">
                  <div className="flex flex-wrap gap-2">
                    {([['complaints', 'admin.visits.tabComplaints'], ['comments', 'admin.visits.tabComments']] as const).map(([id, key]) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => { setFeedbackTab(id); storeSetAdminSection('complaints'); }}
                        className={`h-10 rounded-full border px-5 text-sm font-medium transition-colors ${feedbackTab === id ? 'border-sky-600 bg-sky-600 text-white dark:bg-sky-600 dark:text-white' : 'bg-card text-foreground hover:bg-sky-50'}`}
                      >
                        {t(key)}
                      </button>
                    ))}
                  </div>
                  {feedbackTab === 'comments' ? renderCommentModeration() : <ReportsSection profile={profile} role={profile.role as 'admin' | 'superadmin'} />}
                </motion.div>
              )}
              {activeSection === 'notifications' && (
                <motion.div key="notifications" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }} transition={{ duration: 0.2 }}>
                  <NotificationsSection />
                </motion.div>
              )}
              {activeSection === 'reports' && (
                <motion.div key="reports" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }} transition={{ duration: 0.2 }} className="min-w-0">
                  {renderReports()}
                </motion.div>
              )}
              {activeSection === 'chat' && (
                <motion.div key="chat" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }} transition={{ duration: 0.2 }}>
                  <ChatSection profile={profile} role="admin" />
                </motion.div>
              )}
              {activeSection === 'settings' && (
                <motion.div key="settings" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }} transition={{ duration: 0.2 }}>
                  <SettingsSection profile={profile} onUpdateProfile={handleUpdateProfile} onDeleteAccount={handleDeleteAccount} />
                </motion.div>
              )}
              {activeSection === 'institution' && (
                <motion.div key="institution" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }} transition={{ duration: 0.2 }}>
                  <InstitutionSection profile={profile} />
                </motion.div>
              )}
              {activeSection === 'financialManagement' && (
                <motion.div key="financialManagement" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }} transition={{ duration: 0.2 }}>
                  <AdminFinancialManagementSection profile={profile} />
                </motion.div>
              )}
              {activeSection === 'dataManagement' && (
                <motion.div key="dataManagement" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }} transition={{ duration: 0.2 }}>
                  <AdminDataManagementSection />
                </motion.div>
              )}
              {activeSection === 'paidServices' && (
                <motion.div key="paidServices" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }} transition={{ duration: 0.2 }}>
                  <AdminPaidServicesSection />
                </motion.div>
              )}
              {activeSection === 'pendingEnrollments' && (
                <motion.div key="pendingEnrollments" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }} transition={{ duration: 0.2 }}>
                  <AdminPendingEnrollmentsSection />
                </motion.div>
              )}
              {activeSection === 'guardians' && (
                <motion.div key="guardians" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }} transition={{ duration: 0.2 }}>
                  <AdminGuardiansSection />
                </motion.div>
              )}
              {activeSection === 'downloads' && (
                <motion.div key="downloads" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }} transition={{ duration: 0.2 }}>
                  <AdminDownloads />
                </motion.div>
              )}
              {activeSection === 'sendNotification' && (
                <motion.div key="sendNotification" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }} transition={{ duration: 0.2 }}>
                  <AdminSendNotificationSection />
                </motion.div>
              )}
              {activeSection === 'legalPolicies' && (
                <motion.div key="legalPolicies" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }} transition={{ duration: 0.2 }}>
                  <AdminLegalPoliciesSection />
                </motion.div>
              )}
              {activeSection === 'auditLog' && profile.role === 'superadmin' && (
                <motion.div key="auditLog" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }} transition={{ duration: 0.2 }}>
                  <AdminAuditLogSection />
                </motion.div>
              )}
              {activeSection === 'supervisorPermissions' && profile.role === 'superadmin' && (
                <motion.div key="supervisorPermissions" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }} transition={{ duration: 0.2 }}>
                  <AdminSupervisorPermissionsSection />
                </motion.div>
              )}
              {activeSection === 'sharedLabs' && profile.role === 'superadmin' && (
                <motion.div key="sharedLabs" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }} transition={{ duration: 0.2 }}>
                  <AdminSharedLabsSection />
                </motion.div>
              )}
            </AnimatePresence>
          )}
        </div>
      </main>

      {/* Mobile Bottom Navigation */}
      <MobileBottomNav
        role={profile.role as 'admin' | 'superadmin'}
        activeSection={activeSection}
        onSectionChange={handleSectionChange}
        onToggleSidebar={() => setSidebarOpen(!sidebarOpen)}
      />
    </div>
  );
}




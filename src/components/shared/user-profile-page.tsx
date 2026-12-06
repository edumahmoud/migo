'use client';

import { useState, useEffect, useCallback } from 'react';
import { fileServeUrl } from '@/lib/serve-url';
import { motion } from 'framer-motion';
import {
  ArrowRight,
  FileText,
  Download,
  Send,
  CheckCircle2,
  XCircle,
  Clock,
  User,
  Loader2,
  MessageSquare,
  Image as ImageIcon,
  FileVideo,
  FileAudio,
  File,
  Inbox,
  FolderOpen,
  CalendarDays,
  ZoomIn,
  X,
  Mail,
  Shield,
  Activity,
  Eye,
  BookOpen,
  GraduationCap,
  Hash,
  Copy,
  Phone,
  ChevronLeft,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { PROFILE_VISIBILITY_ALL, type ProfileVisibility } from '@/lib/profile-visibility';
import { Separator } from '@/components/ui/separator';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import UserAvatar, { getRoleLabel, getTitleLabel } from '@/components/shared/user-avatar';
import UserLink from '@/components/shared/user-link';
import { useAuthStore } from '@/stores/auth-store';
import { useAppStore } from '@/stores/app-store';
import { useStatusStore, getStatusColor as getStoreStatusColor, getStatusDotColor, getStatusLabel as getStoreStatusLabel, getStatusTextColor as getStoreStatusTextColor, getStatusBorderColor as getStoreStatusBorderColor, useInternetStore } from '@/stores/status-store';
import { toast } from 'sonner';
import type { UserProfile, UserFile, FileRequest, UserStatus, Subject } from '@/lib/types';
import { supabase } from '@/lib/supabase';
import { getCachedAuthHeaders, initAuthCacheListener } from '@/lib/client-auth';
import { useTranslations } from '@/i18n/use-translations';
import MascotLoader from '@/components/shared/mascot-loader';
import ReportButton from '@/components/reports/report-button';

// ─── Props ───────────────────────────────────────────────
interface UserProfilePageProps {
  userId: string;
  currentUser: UserProfile;
  onBack: () => void;
}

// ─── Types ───────────────────────────────────────────────
interface ProfileData {
  id: string;
  name: string;
  username?: string;
  role: string;
  avatar_url?: string | null;
  title_id?: string | null;
  gender?: string | null;
  created_at: string;
  student_code?: string | null;
  teacher_code?: string | null;
  email?: string;
  phone?: string | null;
  phone_verified?: boolean;
  account_status?: string;
}

interface PublicFile extends UserFile {
  requestStatus?: 'pending' | 'approved' | 'rejected' | null;
  requestId?: string;
}

interface FileRequestWithInfo extends FileRequest {
  requester_name?: string;
  requester_avatar?: string | null;
  file_name?: string;
  file_type?: string;
  file_size?: number;
}

// ─── Animation variants ─────────────────────────────────
const containerVariants = {
  hidden: { opacity: 0 },
  visible: {
    opacity: 1,
    transition: { staggerChildren: 0.06 },
  },
};

const itemVariants = {
  hidden: { opacity: 0, y: 14 },
  visible: { opacity: 1, y: 0, transition: { duration: 0.35, ease: 'easeOut' as const } },
};

const cardHover = {
  rest: { scale: 1 },
  hover: { scale: 1.012, transition: { duration: 0.2 } },
};

// ─── Helpers ─────────────────────────────────────────────
function formatFileSize(bytes: number): string {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  if (bytes < 1024 * 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  return (bytes / (1024 * 1024 * 1024)).toFixed(1) + ' GB';
}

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

function getFileIcon(fileType: string) {
  const lower = fileType.toLowerCase();
  if (
    lower.includes('pdf') ||
    lower.includes('word') ||
    lower.includes('document') ||
    lower.includes('doc') ||
    lower.includes('text') ||
    lower.includes('spreadsheet') ||
    lower.includes('presentation')
  ) {
    return <FileText className="h-5 w-5 text-rose-500" />;
  }
  if (
    lower.includes('image') ||
    lower.includes('png') ||
    lower.includes('jpg') ||
    lower.includes('jpeg') ||
    lower.includes('gif') ||
    lower.includes('svg') ||
    lower.includes('webp')
  ) {
    return <ImageIcon className="h-5 w-5 text-sky-600 dark:text-foreground" />;
  }
  if (lower.includes('video') || lower.includes('mp4') || lower.includes('avi') || lower.includes('mov')) {
    return <FileVideo className="h-5 w-5 text-sky-600 dark:text-foreground" />;
  }
  if (lower.includes('audio') || lower.includes('mp3') || lower.includes('wav') || lower.includes('ogg')) {
    return <FileAudio className="h-5 w-5 text-amber-500" />;
  }
  return <File className="h-5 w-5 text-muted-foreground" />;
}

function getRoleBadgeVariant(role: string): 'default' | 'secondary' | 'outline' | 'destructive' {
  switch (role) {
    case 'superadmin':
    case 'admin':
      return 'destructive';
    case 'teacher':
      return 'default';
    case 'student':
      return 'secondary';
    default:
      return 'outline';
  }
}

function getStatusColor(status: UserStatus) {
  return getStatusDotColor(status);
}

function getStatusLabel(status: UserStatus) {
  return getStoreStatusLabel(status);
}

function getStatusTextColor(status: UserStatus) {
  return getStoreStatusTextColor(status);
}

function getStatusBorderColor(status: UserStatus) {
  return getStoreStatusBorderColor(status);
}

// ─── Component ───────────────────────────────────────────
export default function UserProfilePage({ userId, currentUser, onBack }: UserProfilePageProps) {
  const { t, direction } = useTranslations('profile');
  const { t: tc } = useTranslations('common');
  // ─── State ───────────────────────────────────────────
  const [profile, setProfile] = useState<ProfileData | null>(null);
  const [publicFiles, setPublicFiles] = useState<PublicFile[]>([]);
  const [fileRequests, setFileRequests] = useState<FileRequestWithInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingRequests, setLoadingRequests] = useState(false);

  // Request dialog state
  const [requestDialogOpen, setRequestDialogOpen] = useState(false);
  const [requestingFileId, setRequestingFileId] = useState<string | null>(null);
  const [requestDescription, setRequestDescription] = useState('');
  const [sendingRequest, setSendingRequest] = useState(false);

  // Approve/reject loading
  const [processingRequestId, setProcessingRequestId] = useState<string | null>(null);

  // Photo enlargement state
  const [photoEnlarged, setPhotoEnlarged] = useState(false);

  // ─── Redesign: real counters, storage usage, list expansion ───
  const [stats, setStats] = useState<Record<string, number | null> | null>(null);
  // v237: counters show only when the profile owner allows it (owner and admins always).
  const [statsVisible, setStatsVisible] = useState(false);
  // v238: which items the owner lets visitors see (the API resolves it; the owner gets all).
  const [visibility, setVisibility] = useState<ProfileVisibility>(PROFILE_VISIBILITY_ALL);
  const [storage, setStorage] = useState<{ usedMb: number; quotaMb: number; pct: number } | null>(null);
  const [showAllInfo, setShowAllInfo] = useState(false);
  const [activeTab, setActiveTab] = useState('files');

  // Teacher subjects state
  const [teacherSubjects, setTeacherSubjects] = useState<Subject[]>([]);
  const [loadingSubjects, setLoadingSubjects] = useState(false);

  // User status from global store
  const { getUserStatus, init: initStatusStore, fetchUserStatuses } = useStatusStore();
  const profileUserStatus = getUserStatus(userId);

  const { openProfile } = useAppStore();

  // ─── Keep auth cache fresh ───
  useEffect(() => {
    initAuthCacheListener();
  }, []);

  // ─── Fetch profile data ───────────────────────────────
  const fetchProfile = useCallback(async () => {
    setLoading(true);
    try {
      const headers = await getCachedAuthHeaders();
      const res = await fetch(`/api/profile/${userId}`, { headers });
      if (!res.ok) {
        toast.error(tc('unexpectedError'));
        return;
      }
      const data = await res.json();
      setProfile(data.profile);
      if (data.visibility) {
        setVisibility({ ...PROFILE_VISIBILITY_ALL, ...(data.visibility as Partial<ProfileVisibility>) });
      }

      // Use server-side file request statuses (bypasses RLS)
      const fileRequestStatuses: Record<string, { status: string; requestId: string }> = data.fileRequestStatuses || {};

      const files: PublicFile[] = (data.publicFiles || []).map((f: UserFile) => {
        const reqStatus = fileRequestStatuses[f.id];
        return {
          ...f,
          requestStatus: reqStatus ? (reqStatus.status as 'pending' | 'approved' | 'rejected') : null,
          requestId: reqStatus?.requestId,
        };
      });

      setPublicFiles(files);
    } catch {
      toast.error(tc('unexpectedError'));
    } finally {
      setLoading(false);
    }
  }, [userId, currentUser.id, tc]);

  // ─── Fetch file requests (own profile only) ──────────
  const fetchFileRequests = useCallback(async () => {
    if (userId !== currentUser.id) return;
    setLoadingRequests(true);
    try {
      const headers = await getCachedAuthHeaders();
      const res = await fetch('/api/file-requests', {
        method: 'POST',
        headers,
        body: JSON.stringify({ action: 'list' }),
      });
      if (!res.ok) {
        return;
      }
      const data = await res.json();
      setFileRequests(data.requests || []);
    } catch {
      // Silent fail for requests
    } finally {
      setLoadingRequests(false);
    }
  }, [userId, currentUser.id]);

  // ─── Initialize status store & fetch user status ───
  useEffect(() => {
    if (currentUser.id) {
      initStatusStore(currentUser.id);
    }
  }, [initStatusStore, currentUser.id]);

  useEffect(() => {
    if (userId) {
      fetchUserStatuses([userId]);
    }
  }, [userId, fetchUserStatuses]);

  // ─── Initial load ─────────────────────────────────────
  useEffect(() => {
    fetchProfile();
  }, [fetchProfile]);

  useEffect(() => {
    if (userId === currentUser.id) {
      fetchFileRequests();
    }
  }, [userId, currentUser.id, fetchFileRequests]);

  // ─── Fetch teacher subjects ─────────────────────────────
  const fetchTeacherSubjects = useCallback(async () => {
    if (profile?.role !== 'teacher') return;
    setLoadingSubjects(true);
    try {
      const { data, error } = await supabase
        .from('subjects')
        .select('id, name, level, sub_level, color, created_at')
        .eq('teacher_id', userId)
        .order('created_at', { ascending: false });
      if (!error && data) {
        setTeacherSubjects(data as Subject[]);
      }
    } catch {
      // silent fail
    } finally {
      setLoadingSubjects(false);
    }
  }, [userId, profile?.role]);

  useEffect(() => {
    if (profile?.role === 'teacher') {
      fetchTeacherSubjects();
    }
  }, [profile?.role, fetchTeacherSubjects]);

  // ─── Send file request ────────────────────────────────
  const handleSendRequest = async () => {
    if (!requestingFileId) return;
    setSendingRequest(true);
    try {
      const headers = await getCachedAuthHeaders();
      const res = await fetch('/api/file-requests', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          action: 'create',
          fileId: requestingFileId,
          ownerId: userId,
          description: requestDescription.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        toast.success(t('fileRequestSent'));
        setPublicFiles((prev) =>
          prev.map((f) =>
            f.id === requestingFileId
              ? { ...f, requestStatus: 'pending' }
              : f
          )
        );
        setRequestDialogOpen(false);
        setRequestDescription('');
        setRequestingFileId(null);
      } else {
        toast.error(data.error || tc('unexpectedError'));
      }
    } catch {
      toast.error(tc('unexpectedError'));
    } finally {
      setSendingRequest(false);
    }
  };

  // ─── Approve / reject file request ───────────────────
  const handleRequestAction = async (requestId: string, action: 'approve' | 'reject') => {
    setProcessingRequestId(requestId);
    try {
      const headers = await getCachedAuthHeaders();
      const res = await fetch('/api/file-requests', {
        method: 'POST',
        headers,
        body: JSON.stringify({ action, requestId }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        toast.success(action === 'approve' ? t('requestApproved') : t('requestRejected'));
        setFileRequests((prev) => prev.filter((r) => r.id !== requestId));
      } else {
        toast.error(data.error || tc('unexpectedError'));
      }
    } catch {
      toast.error(tc('unexpectedError'));
    } finally {
      setProcessingRequestId(null);
    }
  };

  // ─── Is own profile ──────────────────────────────────
  const isOwnProfile = userId === currentUser.id;

  // ─── Role & title labels ──────────────────────────────
  const roleLabel = profile ? getRoleLabel(profile.role, profile.gender, profile.title_id, t) : '';
  const titleLabel = profile?.role === 'teacher' ? getTitleLabel(profile.title_id, profile.gender, t) : null;

  // ─── Real counters + storage usage ────────────────────
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const headers = await getCachedAuthHeaders();
        const res = await fetch(`/api/profile/${userId}/stats`, { headers });
        if (res.ok) {
          const json = await res.json();
          if (!cancelled && json?.success) {
            setStats(json.counts as Record<string, number | null>);
            setStatsVisible(json.visible !== false);
          }
        }
      } catch {
        // Counters are optional chrome; the page still works without them.
      }
      if (!isOwnProfile) return;
      try {
        const headers = await getCachedAuthHeaders();
        const res = await fetch('/api/storage/check', { headers });
        if (res.ok) {
          const json = await res.json();
          const src2 = (json?.data ?? json) as { used_mb?: number; total_quota?: number; pct?: number };
          if (!cancelled && typeof src2?.used_mb === 'number') {
            setStorage({
              usedMb: Number(src2.used_mb),
              quotaMb: Number(src2.total_quota ?? 0),
              pct: Number(src2.pct ?? 0),
            });
          }
        }
      } catch {
        // Storage card stays empty rather than showing a made-up number.
      }
    })();
    return () => { cancelled = true; };
  }, [userId, isOwnProfile]);

  // ─── Loading state ────────────────────────────────────
  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[60vh] gap-4">
        <MascotLoader kind="ai" size={104} />
        <p className="text-muted-foreground text-sm">{t("loadingProfile")}</p>
      </div>
    );
  }

  // ─── Not found state ──────────────────────────────────
  if (!profile) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[60vh] gap-4">
        <User className="h-16 w-16 text-muted-foreground/40" />
        <p className="text-muted-foreground text-lg">{t("userNotFound")}</p>
        <Button variant="outline" onClick={onBack} className="gap-2">
          <ArrowRight className="h-4 w-4" />
          {tc('returnBack')}
        </Button>
      </div>
    );
  }

  // ─── Greeting, stat cards, account rows ───────────────
  const greeting = new Date().getHours() < 12 ? t('greetingMorning') : t('greetingEvening');

  const statItems: Array<{ key: string; label: string; value: number | null | undefined; icon: typeof BookOpen }> = (() => {
    if (profile.role === 'student') {
      return [
        { key: 'courses', label: t('statCourses'), value: stats?.courses, icon: BookOpen },
        { key: 'quizzes', label: t('statQuizzes'), value: stats?.quizzes, icon: GraduationCap },
        { key: 'files', label: t('statFiles'), value: stats?.files ?? publicFiles.length, icon: FolderOpen },
      ];
    }
    if (profile.role === 'teacher') {
      return [
        { key: 'courses', label: t('statCourses'), value: stats?.courses, icon: BookOpen },
        { key: 'students', label: t('statStudents'), value: stats?.students, icon: User },
        { key: 'quizzes', label: t('statQuizzes'), value: stats?.quizzes, icon: GraduationCap },
      ];
    }
    return [
      { key: 'users', label: t('statUsers'), value: stats?.users, icon: User },
      { key: 'courses', label: t('statCourses'), value: stats?.courses, icon: BookOpen },
      { key: 'pending', label: t('statPending'), value: stats?.pending, icon: Clock },
    ];
  })();

  const accountStatusTone = profile.account_status === 'active'
    ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-foreground'
    : profile.account_status === 'pending' || profile.account_status === 'pending_verification'
      ? 'border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/15 dark:text-foreground'
      : profile.account_status === 'suspended' || profile.account_status === 'banned'
        ? 'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/15 dark:text-foreground'
        : 'border-border bg-muted/60 text-muted-foreground dark:border-border dark:bg-white/10';

  const accountStatusLabel = profile.account_status === 'active' ? t('accountStatusActive')
    : profile.account_status === 'pending' || profile.account_status === 'pending_verification' ? t('accountStatusPending')
    : profile.account_status === 'suspended' ? t('accountStatusSuspended')
    : profile.account_status === 'banned' ? t('accountStatusBanned')
    : (profile.account_status || '—');

  // v238: a row exists only when the owner allows that item (or for the owner
  // and admins, who receive every field). No empty rows for visitors.
  const infoRows: Array<{ key: string; label: string; value: string; icon: typeof Mail; ltr?: boolean; copy?: boolean; badge?: boolean }> = [
    ...(profile.email ? [{ key: 'email', label: t('emailLabel'), value: profile.email, icon: Mail, ltr: true }] : []),
    ...(profile.phone ? [{ key: 'phone', label: t('phoneLabel'), value: profile.phone, icon: Phone, ltr: true }] : []),
    ...(profile.role === 'student' && profile.student_code
      ? [{ key: 'code', label: t('studentCode'), value: profile.student_code, icon: Hash, ltr: true, copy: true }]
      : []),
    ...(profile.role === 'teacher' && profile.teacher_code
      ? [{ key: 'code', label: t('teacherCode'), value: profile.teacher_code, icon: Hash, ltr: true, copy: true }]
      : []),
    ...(visibility.joined && profile.created_at
      ? [{ key: 'joined', label: t('joinedAt'), value: formatDate(profile.created_at), icon: CalendarDays }]
      : []),
    ...(visibility.status
      ? [{ key: 'status', label: t('accountStatusLabel'), value: accountStatusLabel, icon: Activity, badge: true }]
      : []),
  ];

  return (
    <div dir={direction} className="relative mx-auto w-full max-w-5xl overflow-x-hidden px-2 pb-8 sm:px-0">
      {/* ─── Header: greeting, name, avatar ───────────── */}
      <motion.div
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.35 }}
        className="px-4 sm:px-10 pt-4"
      >
        <div className="rounded-3xl border border-border/60 bg-muted/40 p-5 dark:bg-none dark:bg-white/5 dark:border-border dark:backdrop-blur-md">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs text-muted-foreground">{greeting}</p>
              <h1 className="mt-1 truncate text-2xl font-bold text-foreground">{profile.name}</h1>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <Badge variant={getRoleBadgeVariant(profile.role)} className="gap-1 text-xs font-medium">
                  <Shield className="h-3 w-3" />
                  {roleLabel}
                </Badge>
                {titleLabel && (
                  <span className="rounded-md bg-background/70 px-2 py-0.5 text-[11px] font-semibold text-foreground/80 dark:bg-white/10">
                    {titleLabel}
                  </span>
                )}
                {visibility.presence && profileUserStatus && profileUserStatus !== 'invisible' && (
                  <Badge
                    variant="outline"
                    className={`gap-1.5 text-[11px] font-medium ${getStatusBorderColor(profileUserStatus)} ${getStatusTextColor(profileUserStatus)}`}
                  >
                    <span className={`h-2 w-2 rounded-full ${getStatusColor(profileUserStatus)}`} />
                    {getStatusLabel(profileUserStatus)}
                  </Badge>
                )}
              </div>
            </div>

            <div className="flex shrink-0 items-start gap-2">
              {!isOwnProfile && (
                <ReportButton
                  targetType="user"
                  targetId={userId}
                  className="!px-2 !py-1 text-xs"
                />
              )}
              <button
                type="button"
                onClick={() => profile.avatar_url && setPhotoEnlarged(true)}
                className="relative rounded-full"
                aria-label={profile.name}
              >
                <UserAvatar
                  name={profile.name}
                  avatarUrl={profile.avatar_url}
                  size="xl"
                  className="ring-2 ring-border/60 dark:ring-white/10"
                />
                {visibility.presence && (
                  <span
                    className={`absolute bottom-1 start-1 h-3.5 w-3.5 rounded-full ring-2 ring-background ${
                      profileUserStatus ? getStatusColor(profileUserStatus) : 'bg-muted-foreground/40'
                    } ${profileUserStatus === 'online' ? 'animate-pulse' : ''}`}
                  />
                )}
              </button>
            </div>
          </div>

          <div className="mt-4 flex items-center justify-between gap-2">
            <Button variant="outline" size="sm" onClick={onBack} className="gap-2 rounded-xl">
              <ArrowRight className="h-4 w-4" />
              {tc('back')}
            </Button>
            {profile.username && (
              <span className="truncate text-xs text-muted-foreground" dir="ltr">@{profile.username}</span>
            )}
          </div>
        </div>
      </motion.div>

      {/* ─── Stat cards (real counters per role) ──────── */}
      {statsVisible && (
      <div className="mt-3 grid grid-cols-3 gap-2.5 px-4 sm:gap-3 sm:px-10">
        {statItems.map((item) => {
          const StatIcon = item.icon;
          return (
            <div
              key={item.key}
              className="rounded-2xl border border-border/60 bg-muted/40 p-3 dark:bg-none dark:bg-white/5 dark:border-border dark:backdrop-blur-md"
            >
              <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-background/70 dark:bg-white/10">
                <StatIcon className="h-4 w-4 text-foreground/70" />
              </div>
              <p className="mt-2 text-xl font-bold leading-none text-foreground">
                {item.value === null || item.value === undefined ? '—' : item.value}
              </p>
              <p className="mt-1 text-[11px] leading-tight text-muted-foreground">{item.label}</p>
            </div>
          );
        })}
      </div>
      )}

      {/* ─── Highlight card: storage usage (own profile) ─ */}
      {isOwnProfile && (
        <div className="mt-3 px-4 sm:px-10">
          <div className="rounded-2xl border border-border/60 bg-muted/40 p-4 dark:bg-none dark:bg-white/5 dark:border-border dark:backdrop-blur-md">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-[11px] text-muted-foreground">{t('storageTitle')}</p>
                <p className="mt-1 text-lg font-bold text-foreground">
                  {storage ? t('storageOf', { used: Math.round(storage.usedMb), quota: Math.round(storage.quotaMb) }) : '—'}
                </p>
                <p className="mt-0.5 text-xs text-muted-foreground">{t('storageHint')}</p>
              </div>
              <button
                type="button"
                onClick={() => setActiveTab('files')}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-border/60 bg-background/70 text-foreground/70 transition hover:bg-background dark:bg-white/10"
                aria-label={t('seeAll')}
              >
                <ArrowRight className="h-4 w-4" />
              </button>
            </div>
            <div className="mt-3 h-2 overflow-hidden rounded-full bg-background/70 dark:bg-white/10">
              <div
                className="h-2 rounded-full bg-sky-700 dark:bg-white/40"
                style={{ width: `${Math.min(100, Math.max(0, storage?.pct ?? 0))}%` }}
              />
            </div>
            <p className="mt-1 text-[11px] text-muted-foreground">{Math.round(storage?.pct ?? 0)}%</p>
          </div>
        </div>
      )}

      {/* ─── Account info: heading + rows ─────────────── */}
      <div className="mt-5 px-4 sm:px-10">
        <div className="mb-2 flex items-center justify-between">
          <h2 className="text-base font-bold text-foreground">{t('accountInfo')}</h2>
          {infoRows.length > 3 && (
            <button
              type="button"
              onClick={() => setShowAllInfo((v) => !v)}
              className="text-xs font-medium text-sky-700 dark:text-foreground/80"
            >
              {showAllInfo ? t('showLess') : t('seeAll')}
            </button>
          )}
        </div>
        <div className="flex flex-col gap-2">
          {(showAllInfo ? infoRows : infoRows.slice(0, 3)).map((row) => {
            const RowIcon = row.icon;
            return (
              <div
                key={row.key}
                className="flex items-center gap-3 rounded-2xl border border-border/60 bg-muted/40 px-3 py-2.5 dark:bg-none dark:bg-white/5 dark:border-border"
              >
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-background/70 dark:bg-white/10">
                  <RowIcon className="h-4 w-4 text-foreground/70" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-xs text-muted-foreground">{row.label}</p>
                  {row.badge ? (
                    <Badge variant="outline" className={`mt-0.5 gap-1 text-[11px] font-medium ${accountStatusTone}`}>
                      {row.value}
                    </Badge>
                  ) : (
                    <p
                      className={`truncate text-sm font-medium text-foreground ${row.ltr ? 'font-mono' : ''}`}
                      dir={row.ltr ? 'ltr' : undefined}
                    >
                      {row.value}
                    </p>
                  )}
                </div>
                {row.copy ? (
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard?.writeText(row.value);
                      toast.success(t('codeCopied'));
                    }}
                    className="shrink-0 rounded-full p-1.5 text-muted-foreground hover:text-foreground"
                    title={t('copyCode')}
                  >
                    <Copy className="h-4 w-4" />
                  </button>
                ) : null}
              </div>
            );
          })}
        </div>
      </div>

      {/* ─── Separator ─────────────────────────────────── */}
      <div className="px-4 sm:px-10 mt-5">
        <Separator />
      </div>

      {/* ─── Content Tabs ──────────────────────────────── */}
      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.4, delay: 0.4 }}
        className="px-4 sm:px-10 mt-5"
      >
        {(visibility.files || isOwnProfile || (profile.role === 'teacher' && visibility.courses)) && (
        <Tabs value={activeTab} onValueChange={setActiveTab} dir={direction} className="w-full min-w-0">
          <TabsList className="mb-5 w-full max-w-full justify-start overflow-x-auto bg-muted/60 sm:w-auto">
            {visibility.files && (
            <TabsTrigger value="files" className="gap-1.5 text-xs sm:text-sm">
              <FolderOpen className="h-4 w-4" />
              {isOwnProfile ? t('myPublicFiles') : t('publicFiles')}
            </TabsTrigger>
            )}
            {isOwnProfile && (
              <TabsTrigger value="requests" className="gap-1.5 text-xs sm:text-sm">
                <Download className="h-4 w-4" />
                {t('fileRequests')}
                {fileRequests.length > 0 && (
                  <Badge className="h-5 min-w-5 px-1.5 text-[10px] bg-sky-700 text-white border-0 dark:bg-white/10 dark:border dark:border-border dark:text-foreground">
                    {fileRequests.length}
                  </Badge>
                )}
              </TabsTrigger>
            )}
            {profile?.role === 'teacher' && visibility.courses && (
              <TabsTrigger value="courses" className="gap-1.5 text-xs sm:text-sm">
                <BookOpen className="h-4 w-4" />
                {tc('subjects')}
              </TabsTrigger>
            )}
          </TabsList>

          {/* ─── Public Files Tab ──────────────────────── */}
          {visibility.files && (
          <TabsContent value="files">
            <motion.section
              variants={containerVariants}
              initial="hidden"
              animate="visible"
            >
              {publicFiles.length === 0 ? (
                <motion.div variants={itemVariants}>
                  <Card className="border-dashed border-2 bg-muted/20">
                    <CardContent className="py-16 flex flex-col items-center gap-4">
                      <div className="h-16 w-16 rounded-2xl bg-sky-100 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm flex items-center justify-center">
                        <Inbox className="h-8 w-8 text-sky-600 dark:text-foreground" />
                      </div>
                      <div className="text-center">
                        <p className="text-muted-foreground text-sm font-medium">{tc('noPublicFiles')}</p>
                        <p className="text-muted-foreground/60 text-xs mt-1">
                          {isOwnProfile
                            ? t('noPublicFilesOwn')
                            : t('noPublicFilesOther')}
                        </p>
                      </div>
                    </CardContent>
                  </Card>
                </motion.div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4">
                  {publicFiles.map((file) => (
                    <motion.div key={file.id} variants={itemVariants}>
                      <motion.div
                        variants={cardHover}
                        initial="rest"
                        whileHover="hover"
                      >
                        <Card className="h-full border shadow-sm hover:shadow-md transition-all duration-200 bg-card group">
                          <CardContent className="p-4 flex flex-col gap-3">
                            {/* File info row */}
                            <div className="flex items-start gap-3">
                              <div className="shrink-0 h-11 w-11 rounded-xl bg-muted/60 flex items-center justify-center group-hover:bg-muted/80 transition-colors">
                                {getFileIcon(file.file_type)}
                              </div>
                              <div className="flex-1 min-w-0">
                                <p className="text-sm font-semibold text-foreground truncate" title={file.file_name}>
                                  {file.file_name}
                                </p>
                                <div className="flex items-center gap-2 mt-0.5">
                                  <span className="text-[11px] text-muted-foreground font-medium uppercase">
                                    {file.file_type.split('/').pop()?.substring(0, 8) || tc('noData')}
                                  </span>
                                  <span className="text-[11px] text-muted-foreground/40">•</span>
                                  <span className="text-[11px] text-muted-foreground">
                                    {formatFileSize(file.file_size)}
                                  </span>
                                </div>
                              </div>
                            </div>

                            {/* Date */}
                            <p className="text-[11px] text-muted-foreground/50 flex items-center gap-1">
                              <CalendarDays className="h-3 w-3" />
                              {formatDate(file.created_at)}
                            </p>

                            {/* Action area */}
                            {!isOwnProfile && (
                              <div className="mt-auto pt-1">
                                {file.requestStatus === 'approved' ? (
                                  <Badge
                                    className="w-full justify-center gap-1.5 bg-sky-100 text-sky-800 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm dark:text-foreground border-0 text-xs py-1.5"
                                  >
                                    <CheckCircle2 className="h-3.5 w-3.5" />
                                    {t('requestApproved')}
                                  </Badge>
                                ) : file.requestStatus === 'pending' ? (
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    className="w-full gap-1.5 text-xs h-8 border-amber-300 text-amber-700 hover:bg-amber-50 dark:border-amber-500/30 dark:text-foreground dark:hover:bg-amber-900/30"
                                    disabled={processingRequestId === file.requestId}
                                    onClick={async () => {
                                      if (!file.requestId) return;
                                      setProcessingRequestId(file.requestId);
                                      try {
                                        const headers = await getCachedAuthHeaders();
                                        const res = await fetch('/api/file-requests', {
                                          method: 'POST',
                                          headers,
                                          body: JSON.stringify({ action: 'cancel', requestId: file.requestId }),
                                        });
                                        const data = await res.json();
                                        if (res.ok && data.success) {
                                          toast.success(t('requestCancelled'));
                                          setPublicFiles((prev) =>
                                            prev.map((f) =>
                                              f.id === file.id ? { ...f, requestStatus: null, requestId: undefined } : f
                                            )
                                          );
                                        } else {
                                          toast.error(data.error || tc('unexpectedError'));
                                        }
                                      } catch {
                                        toast.error(tc('unexpectedError'));
                                      } finally {
                                        setProcessingRequestId(null);
                                      }
                                    }}
                                  >
                                    {processingRequestId === file.requestId ? (
                                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                    ) : (
                                      <XCircle className="h-3.5 w-3.5" />
                                    )}
                                    {tc('cancel')}
                                  </Button>
                                ) : file.requestStatus === 'rejected' ? (
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    className="w-full gap-1.5 text-xs h-8 border-red-300 text-red-700 hover:bg-red-50 dark:border-rose-500/30 dark:text-rose-300 dark:hover:bg-red-900/30"
                                    disabled={processingRequestId === file.requestId}
                                    onClick={async () => {
                                      if (!file.requestId) return;
                                      setProcessingRequestId(file.requestId);
                                      try {
                                        const headers = await getCachedAuthHeaders();
                                        const res = await fetch('/api/file-requests', {
                                          method: 'POST',
                                          headers,
                                          body: JSON.stringify({ action: 'dismiss', requestId: file.requestId }),
                                        });
                                        const data = await res.json();
                                        if (res.ok && data.success) {
                                          toast.success(t('requestDismissed'));
                                          setPublicFiles((prev) =>
                                            prev.map((f) =>
                                              f.id === file.id ? { ...f, requestStatus: null, requestId: undefined } : f
                                            )
                                          );
                                        } else {
                                          toast.error(data.error || tc('unexpectedError'));
                                        }
                                      } catch {
                                        toast.error(tc('unexpectedError'));
                                      } finally {
                                        setProcessingRequestId(null);
                                      }
                                    }}
                                  >
                                    {processingRequestId === file.requestId ? (
                                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                    ) : (
                                      <XCircle className="h-3.5 w-3.5" />
                                    )}
                                    {t('remove')}
                                  </Button>
                                ) : (
                                  <Dialog
                                    open={requestDialogOpen && requestingFileId === file.id}
                                    onOpenChange={(open) => {
                                      setRequestDialogOpen(open);
                                      if (!open) {
                                        setRequestDescription('');
                                        setRequestingFileId(null);
                                      }
                                    }}
                                  >
                                    <DialogTrigger asChild>
                                      <Button
                                        size="sm"
                                        className="w-full gap-1.5 bg-sky-700 hover:bg-sky-800 text-white text-xs h-8 dark:bg-white/10 dark:border dark:border-border dark:text-foreground"
                                        onClick={() => setRequestingFileId(file.id)}
                                      >
                                        <Send className="h-3.5 w-3.5" />
                                        {t('requestFile')}
                                      </Button>
                                    </DialogTrigger>
                                    <DialogContent dir={direction} className="sm:max-w-md">
                                      <DialogHeader>
                                        <DialogTitle className="flex items-center gap-2 text-end">
                                          <MessageSquare className="h-5 w-5 text-sky-700 dark:text-foreground" />
                                          {t('requestFile')}
                                        </DialogTitle>
                                      </DialogHeader>
                                      <div className="space-y-4 pt-2">
                                        {/* File info */}
                                        <div className="flex items-center gap-3 p-3 rounded-lg bg-muted/50">
                                          <div className="shrink-0 h-9 w-9 rounded-md bg-background flex items-center justify-center shadow-sm">
                                            {getFileIcon(file.file_type)}
                                          </div>
                                          <div className="min-w-0 flex-1">
                                            <p className="text-sm font-medium truncate">{file.file_name}</p>
                                            <p className="text-xs text-muted-foreground">
                                              {formatFileSize(file.file_size)} • {formatDate(file.created_at)}
                                            </p>
                                          </div>
                                          {/* Preview button */}
                                          <Button
                                            variant="outline"
                                            size="sm"
                                            className="shrink-0 gap-1.5 text-xs h-7"
                                            onClick={() => window.open(fileServeUrl(file.file_url), '_blank')}
                                          >
                                            <ZoomIn className="h-3.5 w-3.5" />
                                            {tc('preview')}
                                          </Button>
                                        </div>

                                        {/* Description textarea */}
                                        <div>
                                          <label className="text-sm font-medium text-foreground mb-1.5 block">
                                            {t('descriptionOptional')}
                                          </label>
                                          <Textarea
                                            value={requestDescription}
                                            onChange={(e) => setRequestDescription(e.target.value)}
                                            placeholder={t('tellOwnerWhy')}
                                            className="resize-none min-h-[80px] text-sm"
                                            maxLength={500}
                                          />
                                          <p className="text-[11px] text-muted-foreground/60 mt-1 text-start" dir="ltr">
                                            {requestDescription.length}/500
                                          </p>
                                        </div>

                                        {/* Submit button */}
                                        <Button
                                          onClick={handleSendRequest}
                                          disabled={sendingRequest}
                                          className="w-full gap-2 bg-sky-700 hover:bg-sky-800 text-white dark:bg-white/10 dark:border dark:border-border dark:text-foreground"
                                        >
                                          {sendingRequest ? (
                                            <>
                                              <Loader2 className="h-4 w-4 animate-spin" />
                                              {t('sending')}
                                            </>
                                          ) : (
                                            <>
                                              <Send className="h-4 w-4" />
                                              {t('sendRequest')}
                                            </>
                                          )}
                                        </Button>
                                      </div>
                                    </DialogContent>
                                  </Dialog>
                                )}
                              </div>
                            )}
                          </CardContent>
                        </Card>
                      </motion.div>
                    </motion.div>
                  ))}
                </div>
              )}
            </motion.section>
          </TabsContent>
          )}

          {/* ─── Courses Tab (teacher profile only) ────── */}
          {profile?.role === 'teacher' && visibility.courses && (
            <TabsContent value="courses">
              {loadingSubjects ? (
                <div className="flex items-center justify-center py-12">
                  <MascotLoader kind="ai" size={72} />
                </div>
              ) : teacherSubjects.length === 0 ? (
                <Card className="border-dashed border-2 bg-muted/20">
                  <CardContent className="py-12 flex flex-col items-center gap-3">
                    <div className="h-14 w-14 rounded-2xl bg-sky-100 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm flex items-center justify-center">
                      <BookOpen className="h-7 w-7 text-sky-600 dark:text-foreground" />
                    </div>
                    <p className="text-muted-foreground text-sm">{t('noCoursesYet')}</p>
                  </CardContent>
                </Card>
              ) : (
                <motion.section variants={containerVariants} initial="hidden" animate="visible">
                  <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
                    {teacherSubjects.map((subject) => {
                      const color = subject.color || '#0D9488';
                      return (
                        <motion.div key={subject.id} variants={itemVariants}>
                          <Card className="border shadow-sm hover:shadow-md transition-all duration-200">
                            <CardContent className="p-4">
                              <div className="flex items-center gap-3">
                                <div
                                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-white font-bold text-sm"
                                  style={{ backgroundColor: color }}
                                >
                                  {subject.name.charAt(0)}
                                </div>
                                <div className="min-w-0 flex-1">
                                  <p className="text-sm font-semibold text-foreground truncate">{subject.name}</p>
                                  <div className="flex items-center gap-1.5 mt-1 flex-wrap">
                                    {subject.level && (
                                      <span className="inline-flex items-center gap-1 rounded-full bg-blue-50 border border-blue-200 px-2 py-0.5 text-[10px] text-blue-700 dark:bg-blue-500/15 dark:border-border dark:text-foreground dark:bg-white/10 dark:border dark:border-border">
                                        <GraduationCap className="h-2.5 w-2.5" />
                                        {subject.level}
                                      </span>
                                    )}
                                    {subject.sub_level && (
                                      <span className="inline-flex items-center gap-1 rounded-full bg-sky-50 border border-sky-200 px-2 py-0.5 text-[10px] text-sky-800 dark:bg-sky-500/15 dark:border-border dark:text-foreground dark:bg-white/10 dark:border dark:border-border">
                                        {subject.sub_level}
                                      </span>
                                    )}
                                  </div>
                                </div>
                              </div>
                            </CardContent>
                          </Card>
                        </motion.div>
                      );
                    })}
                  </div>
                </motion.section>
              )}
            </TabsContent>
          )}

          {/* ─── File Requests Tab (own profile only) ──── */}
          {isOwnProfile && (
            <TabsContent value="requests">
              <motion.section
                initial={{ opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.35 }}
              >
                {loadingRequests ? (
                  <div className="flex items-center justify-center py-16">
                    <MascotLoader kind="ai" size={96} />
                  </div>
                ) : fileRequests.length === 0 ? (
                  <Card className="border-dashed border-2 bg-muted/20">
                    <CardContent className="py-16 flex flex-col items-center gap-4">
                      <div className="h-16 w-16 rounded-2xl bg-teal-100 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm flex items-center justify-center">
                        <CheckCircle2 className="h-8 w-8 text-teal-500" />
                      </div>
                      <div className="text-center">
                        <p className="text-muted-foreground text-sm font-medium">{t('noPendingRequests')}</p>
                        <p className="text-muted-foreground/60 text-xs mt-1">
                          {t('noPendingRequestsDesc')}
                        </p>
                      </div>
                    </CardContent>
                  </Card>
                ) : (
                  <div className="space-y-3 max-h-[500px] overflow-y-auto scrollbar-thin">
                    {fileRequests.map((req, index) => (
                      <motion.div
                        key={req.id}
                        initial={{ opacity: 0, x: -12 }}
                        animate={{ opacity: 1, x: 0 }}
                        transition={{ duration: 0.3, delay: index * 0.05 }}
                      >
                        <Card className="border shadow-sm hover:shadow-md transition-all duration-200">
                          <CardContent className="p-4">
                            <div className="flex flex-col sm:flex-row items-start sm:items-center gap-3">
                              {/* Requester info */}
                              <div className="flex items-center gap-2.5 flex-1 min-w-0">
                                <UserLink
                                  userId={req.requester_id}
                                  name={req.requester_name || tc('defaultUser')}
                                  avatarUrl={req.requester_avatar}
                                  size="sm"
                                  showAvatar={true}
                                  showRole={false}
                                />
                                <span className="text-muted-foreground text-xs shrink-0">{t('request')}</span>
                              </div>

                              {/* File name */}
                              <div className="flex items-center gap-2 shrink-0 bg-muted/50 rounded-lg px-3 py-1.5">
                                <FileText className="h-3.5 w-3.5 text-rose-500 shrink-0" />
                                <span className="text-xs font-medium truncate max-w-[180px]">
                                  {req.file_name || tc('noData')}
                                </span>
                              </div>

                              {/* Description */}
                              {req.description && (
                                <p className="text-xs text-muted-foreground italic truncate max-w-[200px]">
                                  &ldquo;{req.description}&rdquo;
                                </p>
                              )}

                              {/* Actions */}
                              <div className="flex items-center gap-2 shrink-0 ms-auto sm:ms-0">
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="h-8 text-xs gap-1.5 border-sky-300 text-sky-800 hover:bg-sky-50 dark:border-border dark:text-foreground dark:hover:bg-sky-900/30"
                                  disabled={processingRequestId === req.id}
                                  onClick={() => handleRequestAction(req.id, 'approve')}
                                >
                                  {processingRequestId === req.id ? (
                                    <Loader2 className="h-3 w-3 animate-spin" />
                                  ) : (
                                    <CheckCircle2 className="h-3.5 w-3.5" />
                                  )}
                                  {t('approve')}
                                </Button>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="h-8 text-xs gap-1.5 border-red-300 text-red-700 hover:bg-red-50 dark:border-rose-500/30 dark:text-rose-300 dark:hover:bg-red-900/30"
                                  disabled={processingRequestId === req.id}
                                  onClick={() => handleRequestAction(req.id, 'reject')}
                                >
                                  {processingRequestId === req.id ? (
                                    <Loader2 className="h-3 w-3 animate-spin" />
                                  ) : (
                                    <XCircle className="h-3.5 w-3.5" />
                                  )}
                                  {t('reject')}
                                </Button>
                              </div>
                            </div>

                            {/* Request date */}
                            <p className="text-[11px] text-muted-foreground/40 mt-2.5 flex items-center gap-1">
                              <Clock className="h-3 w-3" />
                              {formatDate(req.created_at)}
                            </p>
                          </CardContent>
                        </Card>
                      </motion.div>
                    ))}
                  </div>
                )}
              </motion.section>
            </TabsContent>
          )}
        </Tabs>
        )}
      </motion.div>

      {/* Photo enlargement dialog */}
      <Dialog open={photoEnlarged} onOpenChange={setPhotoEnlarged}>
        <DialogContent className="full-bleed-dialog max-w-lg p-0 border-0 bg-transparent shadow-none" dir={direction}>
          <div className="relative">
            <img loading="lazy" decoding="async"
              src={fileServeUrl(profile.avatar_url || '')}
              alt={profile.name}
              className="w-full h-auto rounded-2xl object-contain"
            />
            <button
              onClick={() => setPhotoEnlarged(false)}
              className="absolute top-2 start-2 h-8 w-8 rounded-full bg-black/50 text-white flex items-center justify-center hover:bg-black/70 transition-colors"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

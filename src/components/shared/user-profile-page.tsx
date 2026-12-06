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
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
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

  return (
    <div dir={direction} className="relative max-w-5xl mx-auto pb-8 px-2 sm:px-0">
      {/* ─── Cover Banner ─────────────────────────────── */}
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.5 }}
        className="relative"
      >
        {/* Back button - positioned over the banner */}
        <Button
          variant="ghost"
          size="sm"
          onClick={onBack}
          className="absolute top-4 end-4 gap-2 text-white/90 hover:text-white hover:bg-white/20 bg-black/20 backdrop-blur-sm z-10"
        >
          <ArrowRight className="h-4 w-4" />
          <span className="hidden sm:inline">{tc("back")}</span>
        </Button>

        {/* Report this user (any visitor, never on your own profile) */}
        {!isOwnProfile && (
          <div className="absolute top-4 start-4 z-10">
            <ReportButton
              targetType="user"
              targetId={userId}
              className="!text-white/90 hover:!text-white bg-black/20 backdrop-blur-sm !px-3 !py-1.5 text-sm"
            />
          </div>
        )}

        {/* Banner gradient */}
        <div className="h-40 sm:h-52 rounded-b-2xl bg-gradient-to-bl from-sky-700 via-teal-500 to-sky-800 relative overflow-hidden dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border">
          {/* Decorative patterns */}
          <div className="absolute inset-0 opacity-10">
            <div className="absolute top-0 start-0 w-64 h-64 bg-white rounded-full -translate-x-1/2 -translate-y-1/2" />
            <div className="absolute bottom-0 end-0 w-48 h-48 bg-white rounded-full translate-x-1/4 translate-y-1/4" />
            <div className="absolute top-1/2 start-1/2 w-32 h-32 bg-white rounded-full -translate-x-1/2 -translate-y-1/2" />
          </div>
          {/* Subtle grid pattern */}
          <div className="absolute inset-0 opacity-5" style={{
            backgroundImage: 'radial-gradient(circle, white 1px, transparent 1px)',
            backgroundSize: '24px 24px'
          }} />
        </div>

        {/* Avatar - overlapping the banner */}
        <div className="absolute -bottom-16 end-6 sm:end-10 sm:-bottom-20">
          <motion.div
            initial={{ scale: 0.8, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            transition={{ duration: 0.4, delay: 0.2 }}
            className="relative cursor-pointer group"
            onClick={() => profile.avatar_url && setPhotoEnlarged(true)}
          >
            <div className="rounded-full p-1 bg-white dark:bg-gray-900 shadow-xl">
              <UserAvatar
                name={profile.name}
                avatarUrl={profile.avatar_url}
                size="xl"
                className="ring-4 ring-sky-400/30 dark:ring-white/10"
              />
            </div>
            {/* Zoom overlay */}
            {profile.avatar_url && (
              <div className="absolute inset-0 flex items-center justify-center rounded-full bg-black/0 group-hover:bg-black/30 transition-all duration-200 p-1">
                <ZoomIn className="h-6 w-6 text-white opacity-0 group-hover:opacity-100 transition-opacity duration-200" />
              </div>
            )}
            {/* Status indicator */}
            <span className={`absolute bottom-2 start-2 h-5 w-5 rounded-full ring-3 ring-white dark:ring-gray-900 ${
              getStatusColor(profileUserStatus)
            } ${profileUserStatus === 'online' ? 'animate-pulse' : ''}`} />
          </motion.div>
        </div>
      </motion.div>

      {/* ─── Profile Info Section ──────────────────────── */}
      {/* Back button on the banner (right-4) is the primary way back.
          The profile info section is spaced to clear the avatar overlay. */}
      <motion.div
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.4, delay: 0.3 }}
        className="mt-20 sm:mt-24 px-4 sm:px-10"
      >
        <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
          {/* Name & identity */}
          <div className="flex-1 min-w-0">
            {/* Name with title */}
            <div className="flex flex-wrap items-center gap-2 mb-1">
              {titleLabel && (
                <span className="text-sky-700 dark:text-foreground text-sm font-semibold bg-sky-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm px-2 py-0.5 rounded-md">
                  {titleLabel}
                </span>
              )}
              <h1 className="text-2xl sm:text-3xl font-bold text-foreground">
                {profile.name}
              </h1>
            </div>

            {/* Username */}
            {profile.username && (
              <p className="text-muted-foreground text-sm mb-2 flex items-center gap-1.5">
                <span dir="ltr">@{profile.username}</span>
              </p>
            )}

            {/* Student/Teacher code — prominent display */}
            {profile.role === 'student' && profile.student_code && (
              <div className="mb-3 inline-flex items-center gap-2 rounded-lg bg-sky-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm border border-sky-200 dark:border-border px-3 py-1.5">
                <Hash className="h-3.5 w-3.5 text-sky-700 dark:text-foreground shrink-0" />
                <span className="text-xs text-muted-foreground">{t('studentCode')}</span>
                <code className="font-mono font-bold text-sm text-sky-800 dark:text-foreground" dir="ltr">
                  {profile.student_code}
                </code>
                <button
                  type="button"
                  onClick={() => {
                    if (profile.student_code) {
                      navigator.clipboard?.writeText(profile.student_code);
                      toast.success(t('codeCopied'));
                    }
                  }}
                  className="text-sky-600 hover:text-sky-700 dark:text-foreground dark:hover:text-foreground shrink-0"
                  title={t('copyCode')}
                >
                  <Copy className="h-3 w-3" />
                </button>
              </div>
            )}
            {profile.role === 'teacher' && profile.teacher_code && (
              <div className="mb-3 inline-flex items-center gap-2 rounded-lg bg-teal-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm border border-teal-200 dark:border-border px-3 py-1.5">
                <Hash className="h-3.5 w-3.5 text-teal-700 dark:text-foreground shrink-0" />
                <span className="text-xs text-muted-foreground">{t('teacherCode')}</span>
                <code className="font-mono font-bold text-sm text-teal-800 dark:text-foreground" dir="ltr">
                  {profile.teacher_code}
                </code>
                <button
                  type="button"
                  onClick={() => {
                    if (profile.teacher_code) {
                      navigator.clipboard?.writeText(profile.teacher_code);
                      toast.success(t('codeCopied'));
                    }
                  }}
                  className="text-teal-600 hover:text-teal-700 dark:text-foreground dark:hover:text-foreground shrink-0"
                  title={t('copyCode')}
                >
                  <Copy className="h-3 w-3" />
                </button>
              </div>
            )}

            {/* Badges row */}
            <div className="flex flex-wrap items-center gap-2">
              <Badge
                variant={getRoleBadgeVariant(profile.role)}
                className="text-xs font-medium gap-1"
              >
                <Shield className="h-3 w-3" />
                {roleLabel}
              </Badge>
              {profileUserStatus && profileUserStatus !== 'invisible' && (
                <Badge
                  variant="outline"
                  className={`text-[11px] font-medium gap-1.5 ${getStatusBorderColor(profileUserStatus)} ${getStatusTextColor(profileUserStatus)}`}
                >
                  <span className={`h-2 w-2 rounded-full ${getStatusColor(profileUserStatus)}`} />
                  {getStatusLabel(profileUserStatus)}
                </Badge>
              )}
            </div>
          </div>

          {/* Quick info cards */}
          <div className="flex items-center gap-3 text-sm text-muted-foreground shrink-0">
            <div className="flex items-center gap-1.5 bg-muted/50 rounded-lg px-3 py-1.5">
              <CalendarDays className="h-4 w-4 text-sky-600 dark:text-foreground" />
              <span className="text-xs">{formatDate(profile.created_at)}</span>
            </div>
            <div className="flex items-center gap-1.5 bg-muted/50 rounded-lg px-3 py-1.5">
              <FolderOpen className="h-4 w-4 text-sky-600 dark:text-foreground" />
              <span className="text-xs">{t("fileCount", { count: publicFiles.length })}</span>
            </div>
          </div>
        </div>
      </motion.div>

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
        <Tabs defaultValue="files" dir={direction} className="w-full">
          <TabsList className="mb-5 bg-muted/60">
            <TabsTrigger value="files" className="gap-1.5 text-xs sm:text-sm">
              <FolderOpen className="h-4 w-4" />
              {isOwnProfile ? t('myPublicFiles') : t('publicFiles')}
            </TabsTrigger>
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
            {profile?.role === 'teacher' && (
              <TabsTrigger value="courses" className="gap-1.5 text-xs sm:text-sm">
                <BookOpen className="h-4 w-4" />
                {tc('subjects')}
              </TabsTrigger>
            )}
          </TabsList>

          {/* ─── Public Files Tab ──────────────────────── */}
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

          {/* ─── Courses Tab (teacher profile only) ────── */}
          {profile?.role === 'teacher' && (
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

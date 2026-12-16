'use client';

import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { fileServeUrl } from '@/lib/serve-url';
import { motion, AnimatePresence } from 'framer-motion';
import { usePWALifecycle } from '@/hooks/use-pwa-lifecycle';
import {
  FileText,
  Image as ImageIcon,
  FileVideo,
  FileAudio,
  File,
  Upload,
  Trash2,
  Share2,
  Search,
  X,
  Loader2,
  Eye,
  Pencil,
  Download,
  Mail,
  UserMinus,
  Calendar,
  HardDrive,
  CheckCircle2,
  MoreVertical,
  Lock,
  Globe,
  FolderPlus,
  Folder as FolderIcon,
  ChevronLeft,
  ChevronRight,
  Home,
  Info,
  CheckSquare,
  Square,
  Maximize2,
  EyeOff,
  Users,
  Copy,
  LayoutGrid,
  Archive,
} from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { waitForSession, getAuthHeaders } from '@/lib/client-auth';
import { escapePostgrestIlike } from '@/lib/api-security';
import { toast } from 'sonner';
import { Progress } from '@/components/ui/progress';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogScrollArea,
  DialogFooter,
} from '@/components/ui/dialog';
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
import type { UserProfile, UserFile, UserFolder, FileShare, Subject } from '@/lib/types';
import { useIsMobile } from '@/hooks/use-mobile';
import { useTranslations } from '@/i18n/use-translations';
import UserAvatar, { getRoleLabel, getTitleLabel, formatNameWithTitle } from '@/components/shared/user-avatar';
import { useAppStore } from '@/stores/app-store';
import { useFileUploadStore } from '@/stores/file-upload-store';
import MascotLoader from '@/components/shared/mascot-loader';

// -------------------------------------------------------
// Props
// -------------------------------------------------------
interface PersonalFilesSectionProps {
  profile: UserProfile;
  role: 'student' | 'teacher';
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
// File type categories
// -------------------------------------------------------
type FileCategory = 'folders' | 'all' | 'images' | 'documents' | 'videos' | 'audio' | 'other';

const FILE_CATEGORIES: FileCategory[] = ['folders', 'all', 'images', 'documents', 'videos', 'audio', 'other'];

function getFileCategory(fileType: string): FileCategory {
  const lower = fileType.toLowerCase();
  if (
    lower.includes('image') ||
    lower.includes('png') ||
    lower.includes('jpg') ||
    lower.includes('jpeg') ||
    lower.includes('gif') ||
    lower.includes('svg') ||
    lower.includes('webp')
  ) {
    return 'images';
  }
  if (
    lower.includes('pdf') ||
    lower.includes('word') ||
    lower.includes('document') ||
    lower.includes('doc') ||
    lower.includes('text') ||
    lower.includes('spreadsheet') ||
    lower.includes('excel') ||
    lower.includes('presentation') ||
    lower.includes('powerpoint') ||
    lower.includes('sheet')
  ) {
    return 'documents';
  }
  if (lower.includes('video') || lower.includes('mp4') || lower.includes('avi') || lower.includes('mov') || lower.includes('webm')) {
    return 'videos';
  }
  if (lower.includes('audio') || lower.includes('mp3') || lower.includes('wav') || lower.includes('ogg') || lower.includes('mpeg')) {
    return 'audio';
  }
  return 'other';
}

// -------------------------------------------------------
// File icon helper
// -------------------------------------------------------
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
    return <FileText className="h-5 w-5 text-rose-500 dark:text-rose-300" />;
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
    return <ImageIcon className="h-5 w-5 text-sky-600 dark:text-foreground dark:text-foreground" />;
  }
  if (lower.includes('video') || lower.includes('mp4') || lower.includes('avi') || lower.includes('mov')) {
    return <FileVideo className="h-5 w-5 text-sky-600 dark:text-foreground dark:text-foreground" />;
  }
  if (lower.includes('audio') || lower.includes('mp3') || lower.includes('wav') || lower.includes('ogg')) {
    return <FileAudio className="h-5 w-5 text-amber-500 dark:text-foreground" />;
  }
  return <File className="h-5 w-5 text-muted-foreground" />;
}

// -------------------------------------------------------
// File size helper: bytes → KB / MB / GB
// -------------------------------------------------------
function formatFileSize(bytes: number): string {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  if (bytes < 1024 * 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  return (bytes / (1024 * 1024 * 1024)).toFixed(1) + ' GB';
}

// -------------------------------------------------------
// Date helper (Arabic locale)
// -------------------------------------------------------
function formatDate(dateStr: string, locale: string = 'ar'): string {
  try {
    const date = new Date(dateStr);
    return date.toLocaleDateString(locale === 'ar' ? 'ar-SA' : 'en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    });
  } catch {
    return dateStr;
  }
}

// -------------------------------------------------------
// Get file extension from name
// -------------------------------------------------------
function getFileExtension(fileName: string): string {
  if (!fileName.includes('.')) return '';
  return fileName.split('.').pop()?.toLowerCase() || '';
}

// -------------------------------------------------------
// Get file name without extension
// -------------------------------------------------------
function getFileNameWithoutExt(fileName: string): string {
  if (!fileName.includes('.')) return fileName;
  return fileName.substring(0, fileName.lastIndexOf('.'));
}

// -------------------------------------------------------
// Shared file with user info
// -------------------------------------------------------
interface SharedFileRecipient {
  id: string;
  name: string;
  avatar_url: string | null;
  role: string;
  title_id: string | null;
  gender: string | null;
  permission: string;
}

interface SharedFileWithInfo extends UserFile {
  shared_by_user?: UserProfile;
  shared_at?: string;
  permission?: 'view' | 'edit' | 'download';
  other_recipients?: SharedFileRecipient[];
  total_recipients_count?: number;
}

// -------------------------------------------------------
// Pending upload item
// -------------------------------------------------------
interface PendingUpload {
  id: string;
  file: File;
  fileData: ArrayBuffer | null; // Pre-read data (critical for mobile PWA where File objects can become invalid)
  fileName: string; // Store file name separately in case File object is invalidated
  fileType: string; // Store MIME type separately
  fileSize: number; // Store file size separately
  customName: string;
  extension: string;
  progress: number; // -1 = failed, 0-100 = progress
  uploading: boolean;
  done: boolean;
}

// -------------------------------------------------------
// Main Component
// -------------------------------------------------------
export default function PersonalFilesSection({ profile, role }: PersonalFilesSectionProps) {
  const { t, direction, locale } = useTranslations();
  const { openProfile } = useAppStore();
  const isMobile = useIsMobile();

  // Category label mapping for i18n
  const categoryLabels: Record<FileCategory, string> = {
    all: t('files.categoryAll'),
    folders: t('files.categoryFolders'),
    images: t('files.categoryImages'),
    documents: t('files.categoryDocuments'),
    videos: t('files.categoryVideos'),
    audio: t('files.categoryAudio'),
    other: t('files.categoryOther'),
  };

  // ─── Tab state ───
  const [activeTab, setActiveTab] = useState<'my-files' | 'shared'>('my-files');
  const [categoryFilter, setCategoryFilter] = useState<FileCategory>('folders');
  const [visibilityFilter, setVisibilityFilter] = useState<'all' | 'public' | 'private'>('all');

  // ─── My files state ───
  const [files, setFiles] = useState<UserFile[]>([]);
  const [loadingFiles, setLoadingFiles] = useState(true);
  const [foldersLoaded, setFoldersLoaded] = useState(false);
  const autoTabDoneRef = useRef(false);

  // ─── Shared files state ───
  const [sharedWithMe, setSharedWithMe] = useState<SharedFileWithInfo[]>([]);
  const [loadingShared, setLoadingShared] = useState(false);

  // ─── Upload state ───
  const [uploadModalOpen, setUploadModalOpen] = useState(false);
  const [pendingUploads, setPendingUploads] = useState<PendingUpload[]>([]);
  const pendingUploadsRef = useRef<PendingUpload[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // ─── Global file upload store (background uploads) ───
  const { tasks: uploadTasks, addTask: addUploadTask } = useFileUploadStore();
  const hasActiveUploads = uploadTasks.some(t => t.status === 'uploading');


  // ─── Hydration is now handled globally by FileUploadIndicator in layout.tsx ───

  // ─── PWA Lifecycle protection ───
  // Prevents page reload while files are being uploaded (modal or background)
  usePWALifecycle({
    stateKey: `personal-files-${profile.id}`,
    isBusy: uploadModalOpen || hasActiveUploads,
    onSave: undefined,
    onRestore: undefined,
  });

  // ─── Clear stale SW reload flag on mount ───
  // When navigating between sections, a stale _sw_reload_pending flag
  // in localStorage can cause checkAndApplyPendingSWReload() to trigger
  // a full page reload. Clear it on mount to prevent this.
  useEffect(() => {
    try {
      localStorage.removeItem('_sw_reload_pending');
    } catch {}
  }, []);

  // ─── Course assignment state ───
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [loadingSubjects, setLoadingSubjects] = useState(false);
  const [selectedSubjectForUploadIds, setSelectedSubjectForUploadIds] = useState<Set<string>>(new Set());

  // ─── Delete state ───
  const [deletingFileId, setDeletingFileId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // ─── Rename state ───
  const [renamingFileId, setRenamingFileId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [renaming, setRenaming] = useState(false);

  // ─── Details modal state ───
  const [detailsFile, setDetailsFile] = useState<UserFile | null>(null);
  const [detailsFileCourses, setDetailsFileCourses] = useState<{name: string; assignedAt: string; visibility: string}[]>([]);
  const [detailsFileShares, setDetailsFileShares] = useState<(FileShare & { shared_with_user?: UserProfile })[]>([]);

  // ─── Share modal state ───
  const [shareModalOpen, setShareModalOpen] = useState(false);
  const [sharingFileId, setSharingFileId] = useState<string | null>(null);
  const [shareSearchQuery, setShareSearchQuery] = useState('');
  const [shareSearchResults, setShareSearchResults] = useState<UserProfile[]>([]);
  const [searchingUsers, setSearchingUsers] = useState(false);
  const [selectedShareUsers, setSelectedShareUsers] = useState<UserProfile[]>([]);
  const [selectedPermission, setSelectedPermission] = useState<'view' | 'edit' | 'download'>('view');
  const [sharingUsers, setSharingUsers] = useState(false);

  // ─── Already shared with users ───
  const [fileShares, setFileShares] = useState<(FileShare & { shared_with_user?: UserProfile })[]>([]);
  const [loadingShares, setLoadingShares] = useState(false);
  const [removingShareId, setRemovingShareId] = useState<string | null>(null);

  // ─── Assign to course modal ───
  const [assignModalOpen, setAssignModalOpen] = useState(false);
  const [assigningFileId, setAssigningFileId] = useState<string | null>(null);
  const [assignSubjectIds, setAssignSubjectIds] = useState<Set<string>>(new Set());
  const [assigning, setAssigning] = useState(false);
  // A video can only enter a course through a lesson, so the modal asks for one per chosen course.
  const [assignIsVideo, setAssignIsVideo] = useState(false);
  const [assignLessons, setAssignLessons] = useState<Record<string, string>>({});
  const [assignLessonOptions, setAssignLessonOptions] = useState<Record<string, { id: string; title: string }[]>>({});
  const [assignSubjects, setAssignSubjects] = useState<Subject[]>([]);
  const [bulkAssignMode, setBulkAssignMode] = useState(false);

  // ─── Share by email state ───
  const [shareByEmail, setShareByEmail] = useState('');
  const [shareByEmailPermission, setShareByEmailPermission] = useState<'view' | 'edit' | 'download'>('view');
  const [shareByEmailLoading, setShareByEmailLoading] = useState(false);

  // ─── Bulk share by email state ───
  const [bulkShareByEmail, setBulkShareByEmail] = useState('');
  const [bulkShareByEmailPermission, setBulkShareByEmailPermission] = useState<'view' | 'edit' | 'download'>('view');
  const [bulkShareByEmailLoading, setBulkShareByEmailLoading] = useState(false);

  // ─── Bulk share modal state ───
  const [bulkShareModalOpen, setBulkShareModalOpen] = useState(false);
  const [bulkShareSearchQuery, setBulkShareSearchQuery] = useState('');
  const [bulkShareSearchResults, setBulkShareSearchResults] = useState<UserProfile[]>([]);
  const [bulkShareSearching, setBulkShareSearching] = useState(false);
  const [bulkShareSelectedUsers, setBulkShareSelectedUsers] = useState<UserProfile[]>([]);
  const [bulkSharePermission, setBulkSharePermission] = useState<'view' | 'edit' | 'download'>('view');
  const [bulkShareLoading, setBulkShareLoading] = useState(false);

  // ─── Multi-select state ───
  const [selectedFileIds, setSelectedFileIds] = useState<Set<string>>(new Set());
  const [selectedFolderIds, setSelectedFolderIds] = useState<Set<string>>(new Set());
  const [selectionMode, setSelectionMode] = useState(false);
  const [bulkActionLoading, setBulkActionLoading] = useState(false);
  const [confirmBulkDelete, setConfirmBulkDelete] = useState(false);

  // ─── File metadata (share & course counts) ───
  const [fileShareCounts, setFileShareCounts] = useState<Record<string, number>>({});
  const [fileCourseCounts, setFileCourseCounts] = useState<Record<string, number>>({});

  // ─── Preview modal state ───
  const [previewFile, setPreviewFile] = useState<(UserFile & { other_recipients?: SharedFileRecipient[]; shared_by_user?: UserProfile }) | null>(null);

  // ─── Shared file recipients modal ───
  const [showRecipientsFile, setShowRecipientsFile] = useState<SharedFileWithInfo | null>(null);

  // ─── Folder state ───
  const [folders, setFolders] = useState<UserFolder[]>([]);
  const [currentFolderId, setCurrentFolderId] = useState<string | null>(null); // null = root
  const [newFolderName, setNewFolderName] = useState('');
  const [newFolderVisibility, setNewFolderVisibility] = useState<'public' | 'private'>('public');
  const [createFolderDialogOpen, setCreateFolderDialogOpen] = useState(false);
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [renamingFolderId, setRenamingFolderId] = useState<string | null>(null);
  const [renameFolderValue, setRenameFolderValue] = useState('');
  const [renamingFolder, setRenamingFolder] = useState(false);
  const [confirmDeleteFolderId, setConfirmDeleteFolderId] = useState<string | null>(null);
  const [deletingFolderId, setDeletingFolderId] = useState<string | null>(null);

  // ─── Folder picker modal state (for move/copy) ───
  const [folderPickerOpen, setFolderPickerOpen] = useState(false);
  const [folderPickerMode, setFolderPickerMode] = useState<'move' | 'copy'>('move');
  const [folderPickerFileIds, setFolderPickerFileIds] = useState<string[]>([]);
  const [folderPickerCurrentParentId, setFolderPickerCurrentParentId] = useState<string | null>(null); // navigation within modal
  const [folderPickerProgress, setFolderPickerProgress] = useState<number | null>(null); // 0-100 progress for move/copy

  // -------------------------------------------------------
  // Fetch my files
  // -------------------------------------------------------
  const fetchFiles = useCallback(async (showLoading = true) => {
    if (showLoading) setLoadingFiles(true);
    try {
      const { data, error } = await supabase
        .from('user_files')
        .select('*')
        .eq('user_id', profile.id)
        .order('created_at', { ascending: false });
      if (error) {
        console.error('Error fetching files:', error);
      } else {
        setFiles((data as UserFile[]) || []);
      }
    } catch (err) {
      console.error('Fetch files error:', err);
    } finally {
      setLoadingFiles(false);
    }
  }, [profile.id]);

  // -------------------------------------------------------
  // Fetch my folders
  // -------------------------------------------------------
  const fetchFolders = useCallback(async () => {
    try {
      const { data, error } = await supabase
        .from('user_folders')
        .select('*')
        .eq('user_id', profile.id)
        .order('name');
      if (!error && data) {
        setFolders(data as UserFolder[]);
      }
    } catch (err) {
      console.error('Fetch folders error:', err);
    } finally {
      setFoldersLoaded(true);
    }
  }, [profile.id]);

  // Land on "All" when the user has files but no folders yet (the Folders tab would look empty).
  useEffect(() => {
    if (autoTabDoneRef.current || loadingFiles || !foldersLoaded) return;
    autoTabDoneRef.current = true;
    if (folders.length === 0 && files.length > 0) setCategoryFilter('all');
  }, [loadingFiles, foldersLoaded, folders.length, files.length]);

  // -------------------------------------------------------
  // Auto-refresh files when background uploads complete
  // Instantly adds files with fileRecord to local state for
  // immediate appearance in the current folder. Falls back to
  // debounced fetchFiles for tasks without fileRecord data.
  // -------------------------------------------------------
  const prevCompletedIdsRef = useRef<Set<string>>(new Set());
  const lastFetchTimeRef = useRef(0);
  useEffect(() => {
    const completedTasks = uploadTasks.filter(t => t.status === 'success');
    const completedIds = new Set(completedTasks.map(t => t.id));

    // Find newly completed tasks (not seen before)
    const newCompleted = completedTasks.filter(t => !prevCompletedIdsRef.current.has(t.id));

    if (newCompleted.length > 0) {
      // Add files with fileRecord to local state instantly
      for (const task of newCompleted) {
        if (task.fileRecord && task.fileRecord.id) {
          const fileRecord = task.fileRecord as unknown as UserFile;
          // Avoid duplicates
          setFiles(prev => {
            if (prev.some(f => f.id === fileRecord.id)) return prev;
            return [fileRecord, ...prev];
          });
        }
      }

      // For tasks without fileRecord, fall back to debounced fetch
      const needsFetch = newCompleted.some(t => !t.fileRecord || !t.fileRecord.id);
      if (needsFetch) {
        const now = Date.now();
        if (now - lastFetchTimeRef.current > 500) {
          lastFetchTimeRef.current = now;
          fetchFiles(false);
        }
      }
    }

    prevCompletedIdsRef.current = completedIds;
  }, [uploadTasks, fetchFiles]);

  // -------------------------------------------------------
  // Fetch shared with me files
  // -------------------------------------------------------
  const fetchSharedFiles = useCallback(async () => {
    setLoadingShared(true);
    try {
      // Get auth token — use waitForSession for mobile PWA where session hydration can be slow
      const headers = await getAuthHeaders(15000, { userId: profile.id });

      const res = await fetch('/api/files/shared-with-me', { headers });

      if (!res.ok) {
        console.error('Fetch shared files failed:', res.status);
        setSharedWithMe([]);
        return;
      }

      const data = await res.json();
      if (data.shares) {
        setSharedWithMe(data.shares as SharedFileWithInfo[]);
      } else {
        setSharedWithMe([]);
      }
    } catch (err) {
      console.error('Fetch shared files error:', err);
      setSharedWithMe([]);
    } finally {
      setLoadingShared(false);
    }
  }, [profile.id]);

  // -------------------------------------------------------
  // Fetch file shares (for share modal)
  // -------------------------------------------------------
  const fetchFileShares = useCallback(async (fileId: string) => {
    setLoadingShares(true);
    try {
      const { data, error } = await supabase
        .from('file_shares')
        .select('*')
        .eq('file_id', fileId);

      if (error) {
        console.error('Error fetching file shares:', error);
        setFileShares([]);
      } else if (data && data.length > 0) {
        const sharesWithUsers: (FileShare & { shared_with_user?: UserProfile })[] = [];
        // One query for all recipients instead of one per share
        const recipientIds = [...new Set(data.map((sh: { shared_with: string }) => sh.shared_with))];
        const { data: recipientRows } = await supabase.from('users_safe').select('*').in('id', recipientIds);
        const recipientMap = new Map((recipientRows || []).map((u: { id: string }) => [u.id, u as unknown as UserProfile]));
        for (const share of data) {
          sharesWithUsers.push({
            ...share,
            shared_with_user: recipientMap.get(share.shared_with) || undefined,
          });
        }
        setFileShares(sharesWithUsers);
      } else {
        setFileShares([]);
      }
    } catch (err) {
      console.error('Fetch file shares error:', err);
    } finally {
      setLoadingShares(false);
    }
  }, []);

  // -------------------------------------------------------
  // Fetch subjects for course assignment
  // -------------------------------------------------------
  const fetchSubjects = useCallback(async () => {
    setLoadingSubjects(true);
    try {
      if (role === 'teacher') {
        const { data, error } = await supabase
          .from('subjects')
          .select('*')
          .eq('teacher_id', profile.id)
          .order('created_at', { ascending: false });
        if (!error && data) {
          setSubjects(data as Subject[]);
        }
      } else {
        // Student: get enrolled subjects
        const { data: enrollments, error: enrollError } = await supabase
          .from('subject_students')
          .select('subject_id')
          .eq('student_id', profile.id);
        if (!enrollError && enrollments && enrollments.length > 0) {
          const subjectIds = enrollments.map((e) => e.subject_id);
          const { data: subjectData, error: subjectError } = await supabase
            .from('subjects')
            .select('*')
            .in('id', subjectIds)
            .order('created_at', { ascending: false });
          if (!subjectError && subjectData) {
            setSubjects(subjectData as Subject[]);
          }
        }
      }
    } catch (err) {
      console.error('Fetch subjects error:', err);
    } finally {
      setLoadingSubjects(false);
    }
  }, [profile.id, role]);

  // -------------------------------------------------------
  // Initial data load
  // -------------------------------------------------------
  useEffect(() => {
    const init = async () => {
      await fetchFiles();
      fetchFolders();
      fetchSharedFiles();
    };
    init();
  }, [fetchFiles, fetchFolders, fetchSharedFiles]);

  // -------------------------------------------------------
  // Real-time subscription for user_files (personal files)
  // NOTE: fetchFiles removed from deps — callbacks use setFiles directly
  // -------------------------------------------------------
  useEffect(() => {
    let channel: ReturnType<typeof supabase.channel> | null = null;
    try {
      channel = supabase
        .channel(`user-files-${profile.id}`)
        .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'user_files', filter: `user_id=eq.${profile.id}` }, (payload) => {
          const deletedId = payload.old?.id;
          if (deletedId) {
            setFiles(prev => prev.filter(f => f.id !== deletedId));
            setSelectedFileIds(prev => { const next = new Set(prev); next.delete(deletedId); return next; });
          }
        })
        .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'user_files', filter: `user_id=eq.${profile.id}` }, (payload) => {
          const updated = payload.new as UserFile;
          if (updated) {
            setFiles(prev => prev.map(f => f.id === updated.id ? { ...f, ...updated } : f));
          }
        })
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'user_files', filter: `user_id=eq.${profile.id}` }, (payload) => {
          const newFile = payload.new as UserFile;
          if (newFile?.id) {
            setFiles(prev => {
              if (prev.some(f => f.id === newFile.id)) return prev;
              return [newFile, ...prev];
            });
          }
        })
        .subscribe((status) => {
          if (status === 'CHANNEL_ERROR') {
            console.warn('[Realtime] user_files channel error — Realtime may not be enabled for this table');
          }
        });
    } catch (err) {
      console.warn('[Realtime] Failed to subscribe to user_files:', err);
    }
    return () => { if (channel) supabase.removeChannel(channel); };
  }, [profile.id]);

  // -------------------------------------------------------
  // Real-time subscription for user_folders
  // NOTE: currentFolderId removed from deps to avoid re-subscribing
  // on every folder navigation. The DELETE handler uses a ref instead.
  // -------------------------------------------------------
  const currentFolderIdRef = useRef(currentFolderId);
  useEffect(() => { currentFolderIdRef.current = currentFolderId; }, [currentFolderId]);

  useEffect(() => {
    let channel: ReturnType<typeof supabase.channel> | null = null;
    try {
      channel = supabase
        .channel(`user-folders-${profile.id}`)
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'user_folders', filter: `user_id=eq.${profile.id}` }, (payload) => {
          const newFolder = payload.new as UserFolder;
          if (newFolder) {
            setFolders(prev => {
              if (prev.some(f => f.id === newFolder.id)) return prev;
              return [...prev, newFolder].sort((a, b) => a.name.localeCompare(b.name));
            });
          }
        })
        .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'user_folders', filter: `user_id=eq.${profile.id}` }, (payload) => {
          const updated = payload.new as UserFolder;
          if (updated) {
            setFolders(prev => prev.map(f => f.id === updated.id ? { ...f, ...updated } : f).sort((a, b) => a.name.localeCompare(b.name)));
          }
        })
        .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'user_folders', filter: `user_id=eq.${profile.id}` }, (payload) => {
          const deletedId = payload.old?.id;
          if (deletedId) {
            setFolders(prev => prev.filter(f => f.id !== deletedId));
            // Use ref to avoid re-subscribing on folder navigation
            if (currentFolderIdRef.current === deletedId) setCurrentFolderId(null);
          }
        })
        .subscribe((status) => {
          if (status === 'CHANNEL_ERROR') {
            console.warn('[Realtime] user_folders channel error — Realtime may not be enabled for this table');
          }
        });
    } catch (err) {
      console.warn('[Realtime] Failed to subscribe to user_folders:', err);
    }
    return () => { if (channel) supabase.removeChannel(channel); };
  }, [profile.id]);

  // -------------------------------------------------------
  // Fetch file share & course counts (batch)
  // -------------------------------------------------------
  const fetchFileCounts = useCallback(async (fileList: UserFile[]) => {
    if (fileList.length === 0) return;
    try {
      const fileIds = fileList.map(f => f.id);

      // Fetch share counts
      const { data: sharesData } = await supabase
        .from('file_shares')
        .select('file_id')
        .in('file_id', fileIds);

      const shareCounts: Record<string, number> = {};
      if (sharesData) {
        for (const s of sharesData) {
          shareCounts[s.file_id] = (shareCounts[s.file_id] || 0) + 1;
        }
      }
      setFileShareCounts(shareCounts);

      // Fetch course assignment counts
      const { data: coursesData } = await supabase
        .from('subject_files')
        .select('user_file_id')
        .in('user_file_id', fileIds);

      const courseCounts: Record<string, number> = {};
      if (coursesData) {
        for (const c of coursesData) {
          if (c.user_file_id) {
            courseCounts[c.user_file_id] = (courseCounts[c.user_file_id] || 0) + 1;
          }
        }
      }
      setFileCourseCounts(courseCounts);
    } catch (err) {
      console.error('Fetch file counts error:', err);
    }
  }, []);

  // Fetch share/course counts when files change
  useEffect(() => {
    if (files.length > 0) {
      fetchFileCounts(files);
    } else {
      setFileShareCounts({});
      setFileCourseCounts({});
    }
  }, [files, fetchFileCounts]);

  // -------------------------------------------------------
  // Real-time subscription for file_shares (shared with me updates)
  // NOTE: fetchSharedFiles kept as ref to avoid stale closure
  // -------------------------------------------------------
  const fetchSharedFilesRef = useRef(fetchSharedFiles);
  useEffect(() => { fetchSharedFilesRef.current = fetchSharedFiles; }, [fetchSharedFiles]);

  useEffect(() => {
    let channel: ReturnType<typeof supabase.channel> | null = null;
    try {
      channel = supabase
        .channel(`file-shares-${profile.id}`)
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'file_shares', filter: `shared_with=eq.${profile.id}` }, () => {
          fetchSharedFilesRef.current();
        })
        .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'file_shares', filter: `shared_with=eq.${profile.id}` }, () => {
          fetchSharedFilesRef.current();
        })
        .subscribe((status) => {
          if (status === 'CHANNEL_ERROR') {
            console.warn('[Realtime] file_shares channel error — Realtime may not be enabled for this table');
          }
        });
    } catch (err) {
      console.warn('[Realtime] Failed to subscribe to file_shares:', err);
    }
    return () => { if (channel) supabase.removeChannel(channel); };
  }, [profile.id]);

  // Keep pendingUploads ref in sync for reliable reads in async handlers
  useEffect(() => {
    pendingUploadsRef.current = pendingUploads;
  }, [pendingUploads]);

  useEffect(() => {
    if (activeTab === 'shared') {
      fetchSharedFiles();
    }
  }, [activeTab, fetchSharedFiles]);

  // -------------------------------------------------------
  // Filtered files by category and visibility
  // -------------------------------------------------------
  const filteredFiles = useMemo(() => {
    let result = files;
    // "All" tab with no folder context = show ALL files flat (no folder filter)
    // Inside a folder (currentFolderId set) = show only files in that folder
    // Other category tabs with no folder = show that type across all folders
    if (currentFolderId !== null) {
      result = result.filter((f) => (f.folder_id ?? null) === currentFolderId);
    }
    // Filter by visibility
    if (visibilityFilter === 'public') {
      result = result.filter((f) => f.visibility === 'public');
    } else if (visibilityFilter === 'private') {
      result = result.filter((f) => f.visibility !== 'public');
    }
    // Filter by category (not 'all' and not 'folders')
    if (categoryFilter !== 'all' && categoryFilter !== 'folders') {
      result = result.filter((f) => getFileCategory(f.file_type) === categoryFilter);
    }
    return result;
  }, [files, categoryFilter, visibilityFilter, currentFolderId]);

  // Compute file count per folder (for display on folder cards)
  const folderFileCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const f of files) {
      if (f.folder_id) {
        counts[f.folder_id] = (counts[f.folder_id] || 0) + 1;
      }
    }
    return counts;
  }, [files]);

  // Root-level files count (not in any folder)
  const rootFilesCount = useMemo(() => {
    return files.filter(f => !f.folder_id).length;
  }, [files]);

  // Compute sub-folders for a given parent (null = root)
  const getSubFolders = useCallback((parentId: string | null) => {
    return folders.filter(f => (f.parent_folder_id ?? null) === parentId);
  }, [folders]);

  // Resolve the full folder path from root to a given folder (for tooltip display)
  const getFolderPath = useCallback((folderId: string): { rootFolder: UserFolder | null; path: UserFolder[] } => {
    const path: UserFolder[] = [];
    let cur: string | null = folderId;
    const visited = new Set<string>();
    while (cur) {
      if (visited.has(cur)) break; // cycle protection
      visited.add(cur);
      const folder = folders.find(f => f.id === cur);
      if (!folder) break;
      path.unshift(folder);
      cur = folder.parent_folder_id;
    }
    return { rootFolder: path.length > 0 ? path[0] : null, path };
  }, [folders]);

  // Folders visible in current view (root or inside a folder)
  const visibleFolders = useMemo(() => {
    let result = getSubFolders(currentFolderId);
    // Apply visibility filter when in folders tab
    if (categoryFilter === 'folders') {
      if (visibilityFilter === 'public') {
        result = result.filter(f => f.visibility === 'public');
      } else if (visibilityFilter === 'private') {
        result = result.filter(f => f.visibility !== 'public');
      }
    }
    return result;
  }, [currentFolderId, getSubFolders, categoryFilter, visibilityFilter, folders]);

  // -------------------------------------------------------
  // Open upload modal
  // -------------------------------------------------------
  const openUploadModal = () => {
    setPendingUploads([]);
    setSelectedSubjectForUploadIds(new Set());
    setUploadModalOpen(true);
    fetchSubjects();
  };

  // -------------------------------------------------------
  // Handle file selection for upload
  // -------------------------------------------------------
  // No size ceiling here: storage decides what it accepts, and the app reports its answer. Refusing
  // a file the teacher has decided to upload (a full lecture, split across several videos) is exactly
  // what this used to do wrong.
  const handleFileSelect = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const validFiles: File[] = Array.from(fileList);

    // Client-side pre-validation: check for duplicate file names (same name + same extension)
    // Same name + DIFFERENT extension is ALLOWED (e.g., "report.pdf" and "report.docx" can coexist)
    // Same name + SAME extension is BLOCKED — user must rename before uploading
    const duplicateNames: string[] = [];
    for (const file of validFiles) {
      const originalExt = file.name.includes('.') ? '.' + file.name.split('.').pop() : '';
      const customName = file.name.includes('.') ? file.name.substring(0, file.name.lastIndexOf('.')) : file.name;
      const displayName = customName.trim() + originalExt;
      // Check only for EXACT name+extension match (case-insensitive)
      const isDuplicate = files.some(f => f.file_name.toLowerCase() === displayName.toLowerCase());
      const isDuplicateInPending = pendingUploads.some(p => {
        const pfDisplayName = p.customName.trim() + (p.extension ? '.' + p.extension : '');
        return pfDisplayName.toLowerCase() === displayName.toLowerCase();
      });
      if (isDuplicate || isDuplicateInPending) {
        duplicateNames.push(displayName);
      }
    }
    if (duplicateNames.length > 0) {
      toast.warning(t('files.toastDuplicateNames', { files: duplicateNames.join(t('common.listSeparator')) }));
    }

    // Filter out duplicate files — they should NOT be added to the pending list
    const nonDuplicateFiles = validFiles.filter((file) => {
      const originalExt = file.name.includes('.') ? '.' + file.name.split('.').pop() : '';
      const customName = file.name.includes('.') ? file.name.substring(0, file.name.lastIndexOf('.')) : file.name;
      const displayName = customName.trim() + originalExt;
      const isDuplicate = files.some(f => f.file_name.toLowerCase() === displayName.toLowerCase());
      const isDuplicateInPending = pendingUploads.some(p => {
        const pfDisplayName = p.customName.trim() + (p.extension ? '.' + p.extension : '');
        return pfDisplayName.toLowerCase() === displayName.toLowerCase();
      });
      return !isDuplicate && !isDuplicateInPending;
    });

    if (nonDuplicateFiles.length === 0) {
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }

    // ─── CRITICAL MOBILE FIX: Pre-read file data into ArrayBuffers ───
    // On mobile PWA, File objects can become invalid after the <input> is cleared
    // or the component re-renders. By reading the ArrayBuffer NOW, we ensure
    // the file data is captured in memory regardless of what happens to the File ref.
    // This is the SAME fix used in the summary/transcription flow.
    const newUploads: PendingUpload[] = await Promise.all(
      nonDuplicateFiles.map(async (file) => {
        let fileData: ArrayBuffer | null = null;
        try {
          fileData = await file.arrayBuffer();
          console.log(`[Upload] Pre-read file "${file.name}", size: ${fileData.byteLength} bytes`);
        } catch (readErr) {
          console.error(`[Upload] Failed to pre-read file "${file.name}":`, readErr);
        }
        const customName = file.name.includes('.') ? file.name.substring(0, file.name.lastIndexOf('.')) : file.name;
        return {
          id: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
          file,
          fileData,
          fileName: file.name,
          fileType: file.type || 'application/octet-stream',
          fileSize: file.size,
          customName,
          extension: getFileExtension(file.name),
          progress: 0,
          uploading: false,
          done: false,
        };
      })
    );
    setPendingUploads((prev) => [...prev, ...newUploads]);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  // -------------------------------------------------------
  // Remove a pending upload
  // -------------------------------------------------------
  const removePendingUpload = (id: string) => {
    setPendingUploads((prev) => prev.filter((p) => p.id !== id));
  };

  // -------------------------------------------------------
  // Update pending upload custom name
  // -------------------------------------------------------
  const updatePendingName = (id: string, name: string) => {
    setPendingUploads((prev) =>
      prev.map((p) => {
        if (p.id !== id) return p;
        return { ...p, customName: name };
      })
    );
  };

  // -------------------------------------------------------
  // Determine file type category (mirrors server-side logic)
  // -------------------------------------------------------
  const getFileTypeCategory = (mimeType: string): string => {
    const lower = mimeType.toLowerCase();
    if (lower.startsWith('image/')) return 'image';
    if (lower.startsWith('video/')) return 'video';
    if (lower.startsWith('audio/')) return 'audio';
    if (lower === 'application/pdf') return 'pdf';
    if (lower.includes('word') || lower.includes('document')) return 'document';
    if (lower.includes('sheet') || lower.includes('excel')) return 'spreadsheet';
    if (lower.includes('presentation') || lower.includes('powerpoint')) return 'presentation';
    if (lower === 'text/plain' || lower === 'text/csv') return 'text';
    if (lower.includes('zip') || lower.includes('rar') || lower.includes('compressed')) return 'archive';
    return 'other';
  };

  // -------------------------------------------------------
  // Upload all pending files — delegates to global background store
  // Modal closes immediately; uploads continue in the background.
  // -------------------------------------------------------
  const handleUploadAll = async () => {
    const toUpload = pendingUploadsRef.current.filter(
      (p) => !p.done && !p.uploading
    );
    if (toUpload.length === 0) {
      toast.info(t('files.toastNoFilesToUpload'));
      return;
    }

    // v134k: Pre-check TOTAL size of all pending files vs remaining storage.
    // Each file individually might fit, but the combined total might exceed
    // the remaining quota. We block the entire batch if the total doesn't fit.
    const totalBatchSize = toUpload.reduce((sum, item) => sum + (item.fileSize || 0), 0);
    const totalBatchSizeMb = totalBatchSize / (1024 * 1024);
    try {
      const { getCachedAuthHeaders } = await import('@/lib/client-auth');
      const headers = await getCachedAuthHeaders();
      const checkRes = await fetch('/api/storage/check', { headers });
      const checkJson = await checkRes.json();
      if (checkJson.success) {
        const remainingMb = checkJson.remaining_mb ?? 0;
        // The plan allowance is a number the admin sets per account, not a wall. Warn, then let the
        // upload run: the owner has said he will raise it rather than have files refused.
        if (totalBatchSizeMb > remainingMb) {
          toast.warning(t('files.toastBatchTooLarge', { size: totalBatchSizeMb.toFixed(1), remaining: remainingMb }));
        }
      }
    } catch {
      // Non-critical — if the check fails, proceed with the upload.
    }

    const subjectIds = Array.from(selectedSubjectForUploadIds);

    // Add each file to the global upload store — auto-starts in background
    for (const item of toUpload) {
      addUploadTask({
        id: '', // assigned by addTask
        file: item.file,
        fileData: item.fileData,
        fileName: item.fileName,
        fileType: item.fileType,
        fileSize: item.fileSize,
        customName: item.customName,
        extension: item.extension,
        profileId: profile.id,
        subjectIds,
        folderId: currentFolderId,
      });
    }

    // Close modal immediately — uploads continue in background
    setUploadModalOpen(false);
    setPendingUploads([]);
    setSelectedSubjectForUploadIds(new Set());

    toast.info(t('files.toastUploadStarted'));
  };

  // -------------------------------------------------------
  // Delete file (also deletes linked course files via user_file_id)
  // -------------------------------------------------------
  const handleDeleteFile = async (fileId: string) => {
    setDeletingFileId(fileId);
    try {
      const fileToDelete = files.find((f) => f.id === fileId);
      if (fileToDelete) {
        // 1. Find all subject_files linked to this user_file via user_file_id
        const { data: linkedSubjectFiles } = await supabase
          .from('subject_files')
          .select('id, file_url')
          .eq('user_file_id', fileId);

        // 2. Delete storage for linked subject files
        if (linkedSubjectFiles && linkedSubjectFiles.length > 0) {
          for (const sf of linkedSubjectFiles) {
            const sfStoragePath = sf.file_url.split('/user-files/')[1];
            if (sfStoragePath) {
              await supabase.storage.from('user-files').remove([sfStoragePath]);
            }
          }
          // Delete linked subject_files records
          await supabase.from('subject_files').delete().eq('user_file_id', fileId);
        }

        // 3. Delete the personal file from storage
        const storagePath = fileToDelete.file_url.split('/user-files/')[1];
        if (storagePath) {
          await supabase.storage.from('user-files').remove([storagePath]);
        }
      }
      // 4. Delete file shares
      await supabase.from('file_shares').delete().eq('file_id', fileId);
      // 5. Delete the user_files record
      const { error } = await supabase.from('user_files').delete().eq('id', fileId);
      if (error) {
        toast.error(t('files.toastDeleteFailed'));
      } else {
        toast.success(t('files.toastDeleteSuccess'));
      }
    } catch {
      toast.error(t('common.errorUnexpected'));
    } finally {
      setDeletingFileId(null);
      setConfirmDeleteId(null);
    }
  };

  // -------------------------------------------------------
  // Rename file
  // -------------------------------------------------------
  const handleRenameFile = async (fileId: string) => {
    if (!renameValue.trim()) return;
    setRenaming(true);
    try {
      const file = files.find((f) => f.id === fileId);
      if (!file) return;
      const ext = getFileExtension(file.file_name);
      const oldName = file.file_name;
      const newName = renameValue.trim() + (ext ? '.' + ext : '');

      // Use server-side API for reliable auth (avoids RLS issues with expired sessions)
      const headers = await getAuthHeaders(10000, { userId: profile.id });
      const res = await fetch('/api/files/rename', {
        method: 'PUT',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileId, newName }),
      });

      const data = await res.json();
      if (res.ok && data.success) {
        // Update confirmed by server (includes post-update verification)
        // Apply to local state immediately for responsive UI
        setFiles(prev => prev.map(f => f.id === fileId ? { ...f, file_name: newName, updated_at: new Date().toISOString() } : f));
        toast.success(t('files.toastRenameSuccess'));

        // Notify other components (course files, question bank, summaries) about the rename
        // so they can refresh their file lists immediately
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('file-renamed', {
            detail: { fileId, oldName, newName, userFileId: fileId },
          }));
        }

        // Background verification: re-fetch from DB after a short delay to confirm persistence
        // If the DB reverted (shouldn't happen with the new verification step), the Realtime
        // subscription will also catch the discrepancy
        setTimeout(() => {
          supabase
            .from('user_files')
            .select('id, file_name')
            .eq('id', fileId)
            .single()
            .then(({ data: verified }) => {
              if (verified && verified.file_name !== newName) {
                console.warn('[rename] DB name mismatch after rename! Expected:', newName, 'Got:', verified.file_name);
                // Revert local state to match DB reality
                setFiles(prev => prev.map(f => f.id === fileId ? { ...f, file_name: verified.file_name } : f));
                toast.error(t('files.toastRenameFailed'));
              }
            }, () => {/* verification failed silently */});
        }, 1500);
      } else {
        console.error('Rename failed:', data.error);
        toast.error(data.error || t('files.toastRenameFailed'));
      }
    } catch {
      toast.error(t('common.errorUnexpected'));
    } finally {
      setRenaming(false);
      setRenamingFileId(null);
    }
  };

  // -------------------------------------------------------
  // Toggle file visibility
  // -------------------------------------------------------
  const handleToggleVisibility = async (fileId: string, currentVisibility: string) => {
    try {
      const newVisibility = currentVisibility === 'public' ? 'private' : 'public';

      // Prevent making file private if it's assigned to courses
      if (newVisibility === 'private') {
        const { data: linkedSubjectFiles } = await supabase
          .from('subject_files')
          .select('id')
          .eq('user_file_id', fileId);
        if (linkedSubjectFiles && linkedSubjectFiles.length > 0) {
          toast.error(t('files.toastCannotMakePrivate'));
          return;
        }
      }

      const { error } = await supabase
        .from('user_files')
        .update({ visibility: newVisibility, updated_at: new Date().toISOString() })
        .eq('id', fileId);
      if (error) {
        // Column might not exist yet
        toast.error(t('files.toastVisibilityError'));
      } else {
        toast.success(t('files.toastVisibilityChanged'));
      }
    } catch {
      toast.error(t('common.errorUnexpected'));
    }
  };

  // -------------------------------------------------------
  // Create folder
  // -------------------------------------------------------
  const handleCreateFolder = async (parentFolderId?: string | null) => {
    if (!newFolderName.trim()) {
      toast.error(t('files.toastFolderNameRequired'));
      return;
    }
    setCreatingFolder(true);
    try {
      const insertData: { user_id: string; name: string; parent_folder_id?: string | null; visibility?: string } = {
        user_id: profile.id,
        name: newFolderName.trim(),
        visibility: newFolderVisibility,
      };
      // Use currentFolderId as parent if no explicit parentFolderId is provided
      const effectiveParentId = parentFolderId !== undefined ? parentFolderId : currentFolderId;
      if (effectiveParentId) {
        insertData.parent_folder_id = effectiveParentId;
      }
      const { data, error } = await supabase
        .from('user_folders')
        .insert(insertData)
        .select()
        .single();
      if (error) {
        toast.error(t('files.toastFolderCreateFailed'));
      } else if (data) {
        // Avoid duplicate if realtime already added it
        setFolders(prev => {
          if (prev.some(f => f.id === data.id)) return prev;
          return [...prev, data as UserFolder].sort((a, b) => a.name.localeCompare(b.name));
        });
        toast.success(t('files.toastFolderCreated'));
        setNewFolderName('');
        setNewFolderVisibility('public');
        // Auto-close the create folder dialog
        setCreateFolderDialogOpen(false);
      }
    } catch {
      toast.error(t('files.toastFolderCreateFailed'));
    } finally {
      setCreatingFolder(false);
    }
  };

  // -------------------------------------------------------
  // Change folder visibility
  // -------------------------------------------------------
  const handleFolderVisibilityChange = async (folderId: string, newVisibility: 'public' | 'private') => {
    try {
      const { error } = await supabase
        .from('user_folders')
        .update({ visibility: newVisibility })
        .eq('id', folderId);
      if (error) {
        toast.error(t('files.toastFolderUpdateFailed'));
        return;
      }
      // Update local state
      setFolders(prev => prev.map(f => f.id === folderId ? { ...f, visibility: newVisibility } : f));
      // If changing to private, auto-change all files in this folder to private
      if (newVisibility === 'private') {
        const filesInFolder = files.filter(f => f.folder_id === folderId && f.visibility !== 'private');
        if (filesInFolder.length > 0) {
          for (const file of filesInFolder) {
            await supabase
              .from('user_files')
              .update({ visibility: 'private' })
              .eq('id', file.id);
          }
          setFiles(prev => prev.map(f => f.folder_id === folderId ? { ...f, visibility: 'private' } : f));
          toast.success(t('files.toastFolderAndFilesPrivate'));
        } else {
          toast.success(t('files.toastFolderVisibilityChanged'));
        }
      } else {
        toast.success(t('files.toastFolderVisibilityChanged'));
      }
    } catch {
      toast.error(t('files.toastFolderUpdateFailed'));
    }
  };

  // -------------------------------------------------------
  // Rename folder
  // -------------------------------------------------------
  const handleRenameFolder = async (folderId: string) => {
    if (!renameFolderValue.trim()) return;
    setRenamingFolder(true);
    try {
      const { error } = await supabase
        .from('user_folders')
        .update({ name: renameFolderValue.trim() })
        .eq('id', folderId);
      if (error) {
        toast.error(t('files.toastFolderRenameFailed'));
      } else {
        setFolders(prev => prev.map(f => f.id === folderId ? { ...f, name: renameFolderValue.trim() } : f).sort((a, b) => a.name.localeCompare(b.name)));
        toast.success(t('files.toastFolderRenamed'));
        // Auto-close the rename dialog
        setRenamingFolderId(null);
      }
    } catch {
      toast.error(t('files.toastFolderRenameFailed'));
    } finally {
      setRenamingFolder(false);
    }
  };

  // -------------------------------------------------------
  // Delete folder (moves files to root)
  // -------------------------------------------------------
  const handleDeleteFolder = async (folderId: string) => {
    setDeletingFolderId(folderId);
    try {
      // Move all files in this folder to root (folder_id = null)
      await supabase
        .from('user_files')
        .update({ folder_id: null })
        .eq('folder_id', folderId);
      // Delete the folder
      const { error } = await supabase
        .from('user_folders')
        .delete()
        .eq('id', folderId);
      if (error) {
        toast.error(t('files.toastFolderDeleteFailed'));
      } else {
        setFolders(prev => prev.filter(f => f.id !== folderId));
        setFiles(prev => prev.map(f => f.folder_id === folderId ? { ...f, folder_id: null } : f));
        if (currentFolderId === folderId) setCurrentFolderId(null);
        toast.success(t('files.toastFolderDeleted'));
      }
    } catch {
      toast.error(t('files.toastFolderDeleteFailed'));
    } finally {
      setDeletingFolderId(null);
      setConfirmDeleteFolderId(null);
    }
  };

  // -------------------------------------------------------
  // Move file to folder
  // -------------------------------------------------------
  const handleMoveFileToFolder = async (fileId: string, targetFolderId: string | null) => {
    setFolderPickerProgress(10);
    try {
      setFolderPickerProgress(40);
      // Check if target folder is private — auto-change file visibility
      const updateData: Record<string, unknown> = { folder_id: targetFolderId };
      if (targetFolderId) {
        const targetFolder = folders.find(f => f.id === targetFolderId);
        if (targetFolder?.visibility === 'private') {
          const file = files.find(f => f.id === fileId);
          if (file && file.visibility !== 'private') {
            updateData.visibility = 'private';
          }
        }
      }
      const { error } = await supabase
        .from('user_files')
        .update(updateData)
        .eq('id', fileId);
      if (error) {
        toast.error(t('files.toastFileMoveFailed'));
      } else {
        setFolderPickerProgress(80);
        setFiles(prev => prev.map(f => f.id === fileId ? { ...f, ...updateData } : f));
        setFolderPickerProgress(100);
        toast.success(t('files.toastFileMoved'));
      }
    } catch {
      toast.error(t('files.toastFileMoveFailed'));
    } finally {
      // Close modal after a brief delay to show the 100% progress
      setTimeout(() => {
        setFolderPickerProgress(null);
        setFolderPickerOpen(false);
        setFolderPickerCurrentParentId(null);
      }, 400);
    }
  };

  // -------------------------------------------------------
  // Copy file to folder (creates a new user_files record)
  // -------------------------------------------------------
  const handleCopyFileToFolder = async (fileId: string, targetFolderId: string | null) => {
    setFolderPickerProgress(10);
    try {
      const sourceFile = files.find(f => f.id === fileId);
      if (!sourceFile) return;
      setFolderPickerProgress(30);
      const { id: _id, created_at: _ca, updated_at: _ua, ...rest } = sourceFile;
      const newFile = {
        ...rest,
        folder_id: targetFolderId,
        file_name: sourceFile.file_name,
      };
      setFolderPickerProgress(50);
      const { data, error } = await supabase
        .from('user_files')
        .insert(newFile)
        .select()
        .single();
      if (error) {
        toast.error(t('files.toastFileCopyFailed'));
      } else if (data) {
        setFolderPickerProgress(90);
        // Avoid duplicate if realtime already added it
        setFiles(prev => {
          if (prev.some(f => f.id === data.id)) return prev;
          return [data as UserFile, ...prev];
        });
        setFolderPickerProgress(100);
        toast.success(t('files.toastFileCopied'));
      }
    } catch {
      toast.error(t('files.toastFileCopyFailed'));
    } finally {
      // Close modal after a brief delay to show the 100% progress
      setTimeout(() => {
        setFolderPickerProgress(null);
        setFolderPickerOpen(false);
        setFolderPickerCurrentParentId(null);
      }, 400);
    }
  };

  // -------------------------------------------------------
  // Bulk move files to folder
  // -------------------------------------------------------
  const handleBulkMoveToFolder = async (fileIds: string[], targetFolderId: string | null) => {
    setFolderPickerProgress(5);
    try {
      const total = fileIds.length;
      // Check if target folder is private
      const targetFolder = targetFolderId ? folders.find(f => f.id === targetFolderId) : null;
      const isPrivateFolder = targetFolder?.visibility === 'private';
      for (let i = 0; i < total; i++) {
        const fileId = fileIds[i];
        setFolderPickerProgress(Math.round(((i) / total) * 90) + 5);
        const updateData: Record<string, unknown> = { folder_id: targetFolderId };
        // Auto-change file visibility when moving to private folder
        if (isPrivateFolder) {
          const file = files.find(f => f.id === fileId);
          if (file && file.visibility !== 'private') {
            updateData.visibility = 'private';
          }
        }
        const { error } = await supabase
          .from('user_files')
          .update(updateData)
          .eq('id', fileId);
        if (!error) {
          setFiles(prev => prev.map(f => f.id === fileId ? { ...f, ...updateData } : f));
        }
      }
      setFolderPickerProgress(100);
      toast.success(t('files.toastBulkFileMoved', { count: total }));
    } catch {
      toast.error(t('files.toastFileMoveFailed'));
    } finally {
      setTimeout(() => {
        setFolderPickerProgress(null);
        setFolderPickerOpen(false);
        setFolderPickerCurrentParentId(null);
        setSelectedFileIds(new Set());
        setSelectedFolderIds(new Set());
        setSelectionMode(false);
      }, 600);
    }
  };

  // -------------------------------------------------------
  // Bulk copy files to folder
  // -------------------------------------------------------
  const handleBulkCopyToFolder = async (fileIds: string[], targetFolderId: string | null) => {
    setFolderPickerProgress(5);
    try {
      const total = fileIds.length;
      const newFiles: UserFile[] = [];
      for (let i = 0; i < total; i++) {
        const fileId = fileIds[i];
        const sourceFile = files.find(f => f.id === fileId);
        if (!sourceFile) continue;
        setFolderPickerProgress(Math.round(((i) / total) * 85) + 5);
        const { id: _id, created_at: _ca, updated_at: _ua, ...rest } = sourceFile;
        const newFile = { ...rest, folder_id: targetFolderId, file_name: sourceFile.file_name };
        const { data, error } = await supabase
          .from('user_files')
          .insert(newFile)
          .select()
          .single();
        if (!error && data) {
          newFiles.push(data as UserFile);
        }
      }
      setFolderPickerProgress(95);
      if (newFiles.length > 0) {
        setFiles(prev => {
          const existingIds = new Set(prev.map(f => f.id));
          const uniqueNew = newFiles.filter(f => !existingIds.has(f.id));
          return [...uniqueNew, ...prev];
        });
      }
      setFolderPickerProgress(100);
      toast.success(t('files.toastBulkFileCopied', { count: total }));
    } catch {
      toast.error(t('files.toastFileCopyFailed'));
    } finally {
      setTimeout(() => {
        setFolderPickerProgress(null);
        setFolderPickerOpen(false);
        setFolderPickerCurrentParentId(null);
        setSelectedFileIds(new Set());
        setSelectedFolderIds(new Set());
        setSelectionMode(false);
      }, 600);
    }
  };

  // -------------------------------------------------------
  // Share files with selected users (using server API to bypass RLS issues)
  // -------------------------------------------------------
  const handleShareWithSelected = async () => {
    if (!sharingFileId || selectedShareUsers.length === 0) return;
    setSharingUsers(true);
    try {
      const alreadySharedIds = new Set(fileShares.map((s) => s.shared_with));
      const newUsers = selectedShareUsers.filter((u) => !alreadySharedIds.has(u.id));

      if (newUsers.length === 0) {
        toast.info(t('files.toastAlreadyShared'));
        setSelectedShareUsers([]);
        setShareSearchQuery('');
        setShareSearchResults([]);
        return;
      }

      // Use server-side API to create shares (bypasses RLS)
      const headers = await getAuthHeaders(15000);

      const res = await fetch('/api/files/bulk-share', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          fileIds: [sharingFileId],
          userIds: newUsers.map((u) => u.id),
          permission: selectedPermission,
          sharedBy: profile.id,
        }),
      });

      let result: { success: boolean; data?: { created: number; skipped: number }; error?: string };
      try { result = await res.json(); } catch { result = { success: false, error: t('files.toastUnexpectedServerResponse') }; }
      if (result.success && result.data) {
        const { created, skipped } = result.data;
        let msg = t('files.toastShareSuccess');
        if (created > 0) msg += t('files.toastShareNewCount', { created });
        if (skipped > 0) msg += t('files.toastShareSkipped', { skipped });
        toast.success(msg);
      } else {
        toast.error(result.error || t('files.toastShareFailed'));
      }

      setSelectedShareUsers([]);
      setShareSearchQuery('');
      setShareSearchResults([]);
      if (sharingFileId) fetchFileShares(sharingFileId);
    } catch {
      toast.error(t('files.toastShareFailed'));
    } finally {
      setSharingUsers(false);
    }
  };

  // -------------------------------------------------------
  // Share file by email (uses server API, works for any owned file)
  // -------------------------------------------------------
  const handleShareByEmail = async () => {
    if (!sharingFileId || !shareByEmail.trim()) return;
    setShareByEmailLoading(true);
    try {
      const headers = await getAuthHeaders(15000);

      const res = await fetch('/api/files/share-by-email', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          fileId: sharingFileId,
          email: shareByEmail.trim(),
          permission: shareByEmailPermission,
          sharedBy: profile.id,
        }),
      });

      let result: { success: boolean; data?: { created: number; updated: number; user: { name?: string; email?: string } }; error?: string };
      try { result = await res.json(); } catch { result = { success: false, error: t('files.toastUnexpectedServerResponse') }; }
      if (result.success && result.data) {
        const { created, updated, user } = result.data;
        if (created > 0) {
          toast.success(t('files.toastShareWithEmailSuccess', { name: user?.name || user?.email || t('common.user') }));
        } else if (updated > 0) {
          toast.success(t('files.toastSharePermissionUpdated', { name: user?.name || user?.email || t('common.user') }));
        } else {
          toast.info(t('files.toastShareExists'));
        }
        setShareByEmail('');
        setShareByEmailPermission('view');
        if (sharingFileId) fetchFileShares(sharingFileId);
      } else {
        toast.error(result.error || t('files.toastShareFailed'));
      }
    } catch {
      toast.error(t('common.errorUnexpected'));
    } finally {
      setShareByEmailLoading(false);
    }
  };

  // -------------------------------------------------------
  // Bulk share files by email
  // -------------------------------------------------------
  const handleBulkShareByEmail = async () => {
    if (selectedFileIds.size === 0 || !bulkShareByEmail.trim()) return;
    setBulkShareByEmailLoading(true);
    try {
      const headers = await getAuthHeaders(15000);

      const fileIds = Array.from(selectedFileIds);
      let totalCreated = 0;
      let totalUpdated = 0;
      let lastError = '';

      for (const fileId of fileIds) {
        const res = await fetch('/api/files/share-by-email', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            fileId,
            email: bulkShareByEmail.trim(),
            permission: bulkShareByEmailPermission,
            sharedBy: profile.id,
          }),
        });

        let result: { success: boolean; data?: { created: number; updated: number }; error?: string };
        try { result = await res.json(); } catch { result = { success: false, error: t('files.toastUnexpectedServerResponse') }; }
        if (result.success && result.data) {
          totalCreated += result.data.created || 0;
          totalUpdated += result.data.updated || 0;
        } else {
          lastError = result.error || t('common.errorUnexpected');
        }
      }

      if (totalCreated > 0) {
        toast.success(t('files.toastBulkShareSuccess', { created: totalCreated }));
      } else if (totalUpdated > 0) {
        toast.success(t('files.toastBulkShareUpdated', { updated: totalUpdated }));
      } else if (lastError) {
        toast.error(lastError);
      }

      setBulkShareByEmail('');
      setBulkShareByEmailPermission('view');
    } catch {
      toast.error(t('common.errorUnexpected'));
    } finally {
      setBulkShareByEmailLoading(false);
    }
  };

  // -------------------------------------------------------
  // Remove share
  // -------------------------------------------------------
  const handleRemoveShare = async (shareId: string) => {
    setRemovingShareId(shareId);
    try {
      const { error } = await supabase.from('file_shares').delete().eq('id', shareId);
      if (error) {
        toast.error(t('files.toastRemoveShareFailed'));
      } else {
        toast.success(t('files.toastRemoveShareSuccess'));
        if (sharingFileId) fetchFileShares(sharingFileId);
      }
    } catch {
      toast.error(t('common.errorUnexpected'));
    } finally {
      setRemovingShareId(null);
    }
  };

  // -------------------------------------------------------
  // Search users for sharing (with debounce)
  // -------------------------------------------------------
  const searchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const handleSearchUsers = useCallback(
    (query: string) => {
      setShareSearchQuery(query);
      if (searchTimerRef.current) clearTimeout(searchTimerRef.current);

      if (!query.trim()) {
        setShareSearchResults([]);
        return;
      }

      searchTimerRef.current = setTimeout(async () => {
        setSearchingUsers(true);
        try {
          const alreadySharedIds = new Set([
            ...fileShares.map((s) => s.shared_with),
            ...selectedShareUsers.map((u) => u.id),
            profile.id,
          ]);

          const safeQuery = escapePostgrestIlike(query.trim());
          const { data, error } = await supabase
            .from('users_safe')
            .select('*')
            .or(`name.ilike.%${safeQuery}%,username.ilike.%${safeQuery}%,email.ilike.%${safeQuery}%`)
            .limit(10);
          if (error) {
            console.error('Error searching users:', error);
            setShareSearchResults([]);
          } else {
            setShareSearchResults(
              ((data as UserProfile[]) || []).filter((u) => !alreadySharedIds.has(u.id))
            );
          }
        } catch (err) {
          console.error('Search users error:', err);
          setShareSearchResults([]);
        } finally {
          setSearchingUsers(false);
        }
      }, 300);
    },
    [profile.id, fileShares, selectedShareUsers]
  );

  // -------------------------------------------------------
  // Add user to selected share list
  // -------------------------------------------------------
  const addShareUser = (user: UserProfile) => {
    setSelectedShareUsers((prev) => {
      if (prev.find((u) => u.id === user.id)) return prev;
      return [...prev, user];
    });
    setShareSearchQuery('');
    setShareSearchResults([]);
  };

  // -------------------------------------------------------
  // Remove user from selected share list
  // -------------------------------------------------------
  const removeShareUser = (userId: string) => {
    setSelectedShareUsers((prev) => prev.filter((u) => u.id !== userId));
  };

  // -------------------------------------------------------
  // Open share modal
  // -------------------------------------------------------
  const openShareModal = (fileId: string) => {
    const file = files.find((f) => f.id === fileId);
    if (!file) return;
    setSharingFileId(fileId);
    setShareSearchQuery('');
    setShareSearchResults([]);
    setSelectedShareUsers([]);
    setSelectedPermission('view');
    setShareByEmail('');
    setShareByEmailPermission('view');
    setShareModalOpen(true);
    fetchFileShares(fileId);
  };

  // -------------------------------------------------------
  // Close share modal
  // -------------------------------------------------------
  const closeShareModal = () => {
    setShareModalOpen(false);
    setSharingFileId(null);
    setShareSearchQuery('');
    setShareSearchResults([]);
    setSelectedShareUsers([]);
    setFileShares([]);
    setShareByEmail('');
    setShareByEmailPermission('view');
  };

  // -------------------------------------------------------
  // Open details modal with assigned courses info
  // -------------------------------------------------------
  const openDetailsModal = async (file: UserFile) => {
    setDetailsFile(file);
    // Fetch linked courses and shared users in parallel
    try {
      // Try with full columns first (user_file_id, visibility), fall back to basic query
      let coursesResult = await supabase
        .from('subject_files')
        .select('subject_id, created_at, visibility, subjects(name)')
        .eq('user_file_id', file.id);

      // If user_file_id column doesn't exist, try without it (migration not yet applied)
      if (coursesResult.error && (coursesResult.error.message?.includes('does not exist') || coursesResult.error.message?.includes('schema cache'))) {
        coursesResult = await supabase
          .from('subject_files')
          .select('subject_id, created_at, subjects(name)')
          .eq('file_url', file.file_url) as typeof coursesResult;
      }

      const sharesResult = await supabase
        .from('file_shares')
        .select('*')
        .eq('file_id', file.id);

      // Process courses
      const linkedFiles = coursesResult.data;
      if (linkedFiles && linkedFiles.length > 0) {
        setDetailsFileCourses(linkedFiles.map((sf: Record<string, unknown>) => ({
          name: (sf.subjects as Record<string, string>)?.name || t('common.deletedCourse'),
          assignedAt: sf.created_at as string,
          visibility: (sf.visibility as string) ?? 'public',
        })));
      } else {
        setDetailsFileCourses([]);
      }

      // Process shares
      const sharesData = sharesResult.data;
      if (sharesData && sharesData.length > 0) {
        const sharesWithUsers: (FileShare & { shared_with_user?: UserProfile })[] = [];
        // One query for all recipients instead of one per share
        const recipientIds = [...new Set(sharesData.map((sh: { shared_with: string }) => sh.shared_with))];
        const { data: recipientRows } = await supabase.from('users_safe').select('*').in('id', recipientIds);
        const recipientMap = new Map((recipientRows || []).map((u: { id: string }) => [u.id, u as unknown as UserProfile]));
        for (const share of sharesData) {
          sharesWithUsers.push({
            ...share,
            shared_with_user: recipientMap.get(share.shared_with) || undefined,
          });
        }
        setDetailsFileShares(sharesWithUsers);
      } else {
        setDetailsFileShares([]);
      }
    } catch {
      setDetailsFileCourses([]);
      setDetailsFileShares([]);
    }
  };

  // -------------------------------------------------------
  // Open assign to course modal
  // -------------------------------------------------------
  const openAssignModal = (fileId: string | null, isBulk = false) => {
    if (!isBulk) {
      const file = files.find((f) => f.id === fileId);
      if (!file || file.visibility !== 'public') {
        toast.error(t('files.toastOnlyPublicFiles'));
        return;
      }
    }
    const chosenFiles = isBulk
      ? files.filter((f) => selectedFileIds.has(f.id))
      : files.filter((f) => f.id === fileId);
    const looksLikeVideo = (type?: string) => {
      const value = String(type ?? '').toLowerCase();
      return value === 'video' || value.startsWith('video/');
    };
    setAssigningFileId(fileId);
    setAssignSubjectIds(new Set());
    setAssignIsVideo(chosenFiles.some((f) => looksLikeVideo(f.file_type)));
    setAssignLessons({});
    setAssignLessonOptions({});
    setBulkAssignMode(isBulk);
    setAssignModalOpen(true);
    const loadSubjects = async () => {
      try {
        if (role === 'teacher') {
          const { data } = await supabase
            .from('subjects')
            .select('*')
            .eq('teacher_id', profile.id)
            .order('name');
          if (data) setAssignSubjects(data as Subject[]);
        } else {
          const { data: enrollments } = await supabase
            .from('subject_students')
            .select('subject_id')
            .eq('student_id', profile.id);
          if (enrollments && enrollments.length > 0) {
            const ids = enrollments.map((e) => e.subject_id);
            const { data: subs } = await supabase
              .from('subjects')
              .select('*')
              .in('id', ids)
              .order('name');
            if (subs) setAssignSubjects(subs as Subject[]);
          }
        }
      } catch (err) {
        console.error('Error loading subjects:', err);
      }
    };
    loadSubjects();
  };

  // -------------------------------------------------------
  // Assign file to course (using bulk-assign API - no re-upload)
  // -------------------------------------------------------
  /** Lessons of a chosen course, loaded once, so a video can be attached to one of them. */
  const loadAssignLessons = async (subjectId: string) => {
    if (assignLessonOptions[subjectId]) return;
    try {
      const { data } = await supabase
        .from('lessons')
        .select('id, title')
        .eq('subject_id', subjectId)
        .order('order_index', { ascending: true });
      setAssignLessonOptions((prev) => ({ ...prev, [subjectId]: (data ?? []) as { id: string; title: string }[] }));
    } catch {
      setAssignLessonOptions((prev) => ({ ...prev, [subjectId]: [] }));
    }
  };

  /** Every chosen course has its lesson when a video is in the selection. */
  const assignLessonsReady =
    !assignIsVideo || Array.from(assignSubjectIds).every((id) => Boolean(assignLessons[id]));

  const handleAssignToCourse = async () => {
    if (assignSubjectIds.size === 0) return;
    if (!assignLessonsReady) {
      toast.error(t('files.toastLessonRequired'));
      return;
    }
    const fileIdsToAssign = bulkAssignMode ? Array.from(selectedFileIds) : (assigningFileId ? [assigningFileId] : []);
    if (fileIdsToAssign.length === 0) return;
    setAssigning(true);
    try {
      // Get auth token for API request
      const { waitForSession } = await import('@/lib/client-auth');
      const token = await waitForSession(10000);

      const res = await fetch('/api/files/bulk-assign', {
        method: 'POST',
        headers: {
          ...(token ? { 'Authorization': `Bearer ${token}` } : {}),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          fileIds: fileIdsToAssign,
          subjectIds: Array.from(assignSubjectIds),
          userId: profile.id,
          ...(assignIsVideo ? { lessonBySubject: assignLessons } : {}),
        }),
      });
      let result: { success: boolean; data?: { created: number; skipped: number }; error?: string };
      try { result = await res.json(); } catch { result = { success: false, error: t('files.toastUnexpectedServerResponse') }; }
      if (result.success && result.data) {
        const { created, skipped } = result.data;
        let msg = t('files.toastAssignSuccess', { created });
        if (skipped > 0) msg += t('files.toastAssignSkipped', { skipped });
        toast.success(msg);
      } else {
        toast.error(result.error || t('files.toastAssignFailed'));
      }
      setAssignModalOpen(false);
      setBulkAssignMode(false);
      setSelectedFileIds(new Set());
      fetchFiles();
    } catch {
      toast.error(t('common.errorUnexpected'));
    } finally {
      setAssigning(false);
    }
  };

  // -------------------------------------------------------
  // Open bulk share modal
  // -------------------------------------------------------
  const openBulkShareModal = () => {
    setBulkShareModalOpen(true);
    setBulkShareSearchQuery('');
    setBulkShareSearchResults([]);
    setBulkShareSelectedUsers([]);
    setBulkSharePermission('view');
    setBulkShareByEmail('');
    setBulkShareByEmailPermission('view');
  };

  // -------------------------------------------------------
  // Bulk share search users
  // -------------------------------------------------------
  const bulkShareSearchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const handleBulkShareSearch = useCallback(
    (query: string) => {
      setBulkShareSearchQuery(query);
      if (bulkShareSearchTimerRef.current) clearTimeout(bulkShareSearchTimerRef.current);
      if (!query.trim()) {
        setBulkShareSearchResults([]);
        return;
      }
      bulkShareSearchTimerRef.current = setTimeout(async () => {
        setBulkShareSearching(true);
        try {
          const alreadySelectedIds = new Set([
            ...bulkShareSelectedUsers.map((u) => u.id),
            profile.id,
          ]);
          const safeQueryBulk = escapePostgrestIlike(query.trim());
          const { data, error } = await supabase
            .from('users_safe')
            .select('*')
            .or(`name.ilike.%${safeQueryBulk}%,email.ilike.%${safeQueryBulk}%`)
            .limit(10);
          if (error) {
            setBulkShareSearchResults([]);
          } else {
            setBulkShareSearchResults(
              ((data as UserProfile[]) || []).filter((u) => !alreadySelectedIds.has(u.id))
            );
          }
        } catch {
          setBulkShareSearchResults([]);
        } finally {
          setBulkShareSearching(false);
        }
      }, 300);
    },
    [profile.id, bulkShareSelectedUsers]
  );

  // -------------------------------------------------------
  // Add user to bulk share selected list
  // -------------------------------------------------------
  const addBulkShareUser = (user: UserProfile) => {
    setBulkShareSelectedUsers((prev) => {
      if (prev.find((u) => u.id === user.id)) return prev;
      return [...prev, user];
    });
    setBulkShareSearchQuery('');
    setBulkShareSearchResults([]);
  };

  // -------------------------------------------------------
  // Remove user from bulk share selected list
  // -------------------------------------------------------
  const removeBulkShareUser = (userId: string) => {
    setBulkShareSelectedUsers((prev) => prev.filter((u) => u.id !== userId));
  };

  // -------------------------------------------------------
  // Handle bulk share submit
  // -------------------------------------------------------
  const handleBulkShare = async () => {
    if (selectedFileIds.size === 0 || bulkShareSelectedUsers.length === 0) return;
    setBulkShareLoading(true);
    try {
      const fileIdsToShare = Array.from(selectedFileIds);
      if (fileIdsToShare.length === 0) {
        toast.error(t('files.toastNoFilesToShare'));
        return;
      }
      const headers = await getAuthHeaders(15000);

      const res = await fetch('/api/files/bulk-share', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          fileIds: fileIdsToShare,
          userIds: bulkShareSelectedUsers.map((u) => u.id),
          permission: bulkSharePermission,
          sharedBy: profile.id,
        }),
      });
      let result: { success: boolean; data?: { created: number; skipped: number }; error?: string };
      try { result = await res.json(); } catch { result = { success: false, error: t('files.toastUnexpectedServerResponse') }; }
      if (result.success && result.data) {
        const { created, skipped } = result.data;
        let msg = t('files.toastBulkShareSuccess', { created });
        if (skipped > 0) msg += t('files.toastShareSkipped', { skipped });
        toast.success(msg);
        setBulkShareModalOpen(false);
        setBulkShareSelectedUsers([]);
        setSelectedFileIds(new Set());
      } else {
        toast.error(result.error || t('files.toastShareFailed'));
      }
    } catch {
      toast.error(t('common.errorUnexpected'));
    } finally {
      setBulkShareLoading(false);
    }
  };

  // -------------------------------------------------------
  // Toggle file selection
  // -------------------------------------------------------
  const toggleFileSelection = (fileId: string) => {
    setSelectedFileIds(prev => {
      const next = new Set(prev);
      if (next.has(fileId)) next.delete(fileId); else next.add(fileId);
      return next;
    });
  };

  // -------------------------------------------------------
  // Toggle select all — applies to the currently active tab's items
  // -------------------------------------------------------
  const isInFolderTab = categoryFilter === 'folders' && currentFolderId === null;

  const toggleSelectAll = () => {
    if (isInFolderTab) {
      // In folders tab: select/deselect folders
      if (selectedFolderIds.size === visibleFolders.length && visibleFolders.length > 0) {
        setSelectedFolderIds(new Set());
      } else {
        setSelectedFolderIds(new Set(visibleFolders.map(f => f.id)));
      }
    } else {
      // In other tabs: select/deselect files
      if (selectedFileIds.size === filteredFiles.length && filteredFiles.length > 0) {
        setSelectedFileIds(new Set());
      } else {
        setSelectedFileIds(new Set(filteredFiles.map(f => f.id)));
      }
    }
  };

  // Total selected count (files + folders)
  const totalSelectedCount = selectedFileIds.size + selectedFolderIds.size;

  // Toggle folder selection
  const toggleFolderSelection = (folderId: string) => {
    setSelectedFolderIds(prev => {
      const next = new Set(prev);
      if (next.has(folderId)) next.delete(folderId); else next.add(folderId);
      return next;
    });
  };

  // -------------------------------------------------------
  // Bulk delete folders
  // -------------------------------------------------------
  const handleBulkFolderDelete = async () => {
    if (selectedFolderIds.size === 0) return;
    setBulkActionLoading(true);
    try {
      let deletedCount = 0;
      for (const folderId of selectedFolderIds) {
        // Move all files in this folder to root
        await supabase
          .from('user_files')
          .update({ folder_id: null })
          .eq('folder_id', folderId);
        // Delete the folder
        const { error } = await supabase
          .from('user_folders')
          .delete()
          .eq('id', folderId);
        if (!error) {
          deletedCount++;
        }
      }
      // Update local state
      setFolders(prev => prev.filter(f => !selectedFolderIds.has(f.id)));
      setFiles(prev => prev.map(f => selectedFolderIds.has(f.folder_id || '') ? { ...f, folder_id: null } : f));
      if (currentFolderId && selectedFolderIds.has(currentFolderId)) setCurrentFolderId(null);
      toast.success(t('files.toastFolderDeleted'));
      setSelectedFolderIds(new Set());
      setConfirmBulkDelete(false);
    } catch {
      toast.error(t('files.toastFolderDeleteFailed'));
    } finally {
      setBulkActionLoading(false);
    }
  };

  // -------------------------------------------------------
  // Bulk delete
  // -------------------------------------------------------
  const handleBulkDelete = async () => {
    if (selectedFileIds.size === 0) return;
    setBulkActionLoading(true);
    try {
      let deleted = 0;
      for (const fileId of selectedFileIds) {
        const fileToDelete = files.find((f) => f.id === fileId);
        if (fileToDelete) {
          const { data: linkedSubjectFiles } = await supabase
            .from('subject_files')
            .select('id, file_url')
            .eq('user_file_id', fileId);
          if (linkedSubjectFiles && linkedSubjectFiles.length > 0) {
            for (const sf of linkedSubjectFiles) {
              const sfStoragePath = sf.file_url.split('/user-files/')[1];
              if (sfStoragePath) await supabase.storage.from('user-files').remove([sfStoragePath]);
            }
            await supabase.from('subject_files').delete().eq('user_file_id', fileId);
          }
          const storagePath = fileToDelete.file_url.split('/user-files/')[1];
          if (storagePath) await supabase.storage.from('user-files').remove([storagePath]);
        }
        await supabase.from('file_shares').delete().eq('file_id', fileId);
        const { error } = await supabase.from('user_files').delete().eq('id', fileId);
        if (!error) deleted++;
      }
      toast.success(t('files.toastBulkDeleteSuccess', { count: deleted }));
      setSelectedFileIds(new Set());
      setConfirmBulkDelete(false);
    } catch {
      toast.error(t('common.errorUnexpected'));
    } finally {
      setBulkActionLoading(false);
    }
  };

  // -------------------------------------------------------
  // Bulk change visibility
  // -------------------------------------------------------
  const handleBulkVisibility = async (newVisibility: 'public' | 'private') => {
    if (selectedFileIds.size === 0) return;
    setBulkActionLoading(true);
    try {
      if (newVisibility === 'private') {
        // Check none are assigned to courses
        for (const fileId of selectedFileIds) {
          const { data: linked } = await supabase.from('subject_files').select('id').eq('user_file_id', fileId);
          if (linked && linked.length > 0) {
            toast.error(t('files.toastSomeFilesAssigned'));
            setBulkActionLoading(false);
            return;
          }
        }
      }
      let updated = 0;
      for (const fileId of selectedFileIds) {
        const { error } = await supabase
          .from('user_files')
          .update({ visibility: newVisibility, updated_at: new Date().toISOString() })
          .eq('id', fileId);
        if (!error) updated++;
      }
      toast.success(t('files.toastBulkVisibilityChanged', { count: updated }));
      setSelectedFileIds(new Set());
    } catch {
      toast.error(t('common.errorUnexpected'));
    } finally {
      setBulkActionLoading(false);
    }
  };

  // -------------------------------------------------------
  // Download file with custom name
  // -------------------------------------------------------
  const handleDownload = async (file: UserFile | SharedFileWithInfo) => {
    try {
      const response = await fetch(fileServeUrl(file.file_url));
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = file.file_name;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch {
      // Fallback: open in new tab
      window.open(fileServeUrl(file.file_url), '_blank');
    }
  };

  // -------------------------------------------------------
  // Preview file (works with both UserFile and SharedFileWithInfo)
  // -------------------------------------------------------
  const handlePreview = (file: UserFile | SharedFileWithInfo) => {
    const lower = file.file_type.toLowerCase();
    // Support preview for images, PDFs, videos, and audio files
    if (lower.includes('image') || lower.includes('pdf') || lower.includes('video') || lower.includes('audio')) {
      setPreviewFile(file as UserFile & { other_recipients?: SharedFileRecipient[]; shared_by_user?: UserProfile });
    } else {
      // For unsupported types, download directly
      handleDownload(file);
    }
  };

  // -------------------------------------------------------
  // Permission icon helper
  // -------------------------------------------------------
  function getPermissionIcon(permission: 'view' | 'edit' | 'download') {
    switch (permission) {
      case 'view': return <Eye className="h-4 w-4" />;
      case 'edit': return <Pencil className="h-4 w-4" />;
      case 'download': return <Download className="h-4 w-4" />;
    }
  }

  // -------------------------------------------------------
  // Permission label helper
  // -------------------------------------------------------
  function getPermissionLabel(permission: 'view' | 'edit' | 'download') {
    switch (permission) {
      case 'view': return t('common.view');
      case 'edit': return t('common.edit');
      case 'download': return t('common.download');
    }
  }

  // -------------------------------------------------------
  // Render: File Card
  // -------------------------------------------------------
  const renderFileCard = (file: UserFile) => {
    const isRenaming = renamingFileId === file.id;
    const fileCategory = getFileCategory(file.file_type);
    const shareCount = fileShareCounts[file.id] || 0;
    const courseCount = fileCourseCounts[file.id] || 0;
    const isPreviewable = file.file_type.toLowerCase().includes('image') || file.file_type.toLowerCase().includes('pdf') || file.file_type.toLowerCase().includes('video') || file.file_type.toLowerCase().includes('audio');

    return (
      <motion.div variants={itemVariants}>
        <div className="group relative rounded-xl border bg-card p-4 sm:p-5 shadow-sm hover:shadow-md transition-all">
          {/* Rename input */}
          {isRenaming ? (
            <div className="space-y-2 mb-3">
              <div className="flex items-center gap-2">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-muted/50">
                  {getFileIcon(file.file_type)}
                </div>
                <div className="flex-1 min-w-0 flex items-center gap-1.5">
                  <input
                    type="text"
                    value={renameValue}
                    onChange={(e) => setRenameValue(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handleRenameFile(file.id);
                      if (e.key === 'Escape') setRenamingFileId(null);
                    }}
                    className="flex-1 min-w-0 rounded-md border border-sky-600 bg-background px-2.5 py-1.5 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-sky-600/30"
                    autoFocus
                    dir={direction}
                  />
                </div>
              </div>
              <div className="flex items-center justify-end gap-2 me-11">
                <button
                  onClick={() => handleRenameFile(file.id)}
                  disabled={renaming}
                  className="flex items-center gap-1.5 rounded-md bg-sky-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-800 disabled:opacity-60 dark:bg-sky-700 dark:text-white"
                >
                  {renaming ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
                  {t('common.confirm')}
                </button>
                <button
                  onClick={() => setRenamingFileId(null)}
                  className="flex items-center gap-1.5 rounded-md bg-muted px-3 py-1.5 text-xs font-medium text-muted-foreground hover:bg-muted/80"
                >
                  <X className="h-3.5 w-3.5" />
                  {t('common.cancel')}
                </button>
              </div>
            </div>
          ) : null}

          {/* Row 1: File icon + file name + DropdownMenu */}
          {!isRenaming && (
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-muted/50">
              {getFileIcon(file.file_type)}
            </div>
            <h3 className="min-w-0 flex-1 text-sm font-bold text-foreground break-words line-clamp-2" title={file.file_name}>
              {getFileNameWithoutExt(file.file_name)}
            </h3>

            {/* Checkbox for multi-select — only visible in selection mode */}
            {selectionMode && (
              <button
                onClick={() => toggleFileSelection(file.id)}
                className={`touch-target shrink-0 flex items-center justify-center rounded-md transition-colors ${
                  selectedFileIds.has(file.id)
                    ? 'text-sky-700 dark:text-foreground'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {selectedFileIds.has(file.id) ? <CheckSquare className="h-4 w-4" /> : <Square className="h-4 w-4" />}
              </button>
            )}

            {/* Action menu */}
            <DropdownMenu dir={direction}>
              <DropdownMenuTrigger asChild>
                <button
                  className="touch-target shrink-0 flex items-center justify-center rounded-md text-muted-foreground hover:bg-muted transition-colors"
                  onClick={(e) => e.stopPropagation()}
                >
                  <MoreVertical className="h-4 w-4" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-52">
                {/* Preview action — moved from inline Eye button */}
                {isPreviewable && (
                  <DropdownMenuItem onClick={() => handlePreview(file)}>
                    <Eye className="h-4 w-4 me-2" />
                    {t('files.preview')}
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem
                  onClick={() => {
                    setRenamingFileId(file.id);
                    const ext = getFileExtension(file.file_name);
                    setRenameValue(file.file_name.replace(new RegExp(`\\.${ext}$`), ''));
                  }}
                >
                  <Pencil className="h-4 w-4 me-2" />
                  {t('files.edit')}
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => openDetailsModal(file)}>
                  <Info className="h-4 w-4 me-2" />
                  {t('files.details')}
                </DropdownMenuItem>
                {file.visibility === 'public' && (
                  <DropdownMenuItem onClick={() => openShareModal(file.id)}>
                    <Share2 className="h-4 w-4 me-2" />
                    {t('files.share')}
                  </DropdownMenuItem>
                )}
                {(profile.role === 'teacher' || profile.role === 'admin' || profile.role === 'superadmin') && file.visibility === 'public' && (
                  <DropdownMenuItem onClick={() => openAssignModal(file.id)}>
                    <FolderPlus className="h-4 w-4 me-2" />
                    {t('files.assignToCourseShort')}
                  </DropdownMenuItem>
                )}
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => handleToggleVisibility(file.id, file.visibility || 'private')}>
                  {file.visibility === 'public' ? (
                    <>
                      <Lock className="h-4 w-4 me-2" />
                      {t('files.makePrivateShort')}
                    </>
                  ) : (
                    <>
                      <Globe className="h-4 w-4 me-2" />
                      {t('files.makePublicShort')}
                    </>
                  )}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                {/* Move to folder */}
                <DropdownMenuItem
                  onClick={() => { setFolderPickerMode('move'); setFolderPickerFileIds([file.id]); setFolderPickerCurrentParentId(null); setFolderPickerOpen(true); }}
                  className="cursor-pointer"
                >
                  <FolderIcon className="h-4 w-4 me-2" />
                  {t('files.moveToFolder')}
                </DropdownMenuItem>
                {/* Copy to folder */}
                <DropdownMenuItem
                  onClick={() => { setFolderPickerMode('copy'); setFolderPickerFileIds([file.id]); setFolderPickerCurrentParentId(null); setFolderPickerOpen(true); }}
                  className="cursor-pointer"
                >
                  <Copy className="h-4 w-4 me-2" />
                  {t('files.copyToFolder')}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onClick={() => setConfirmDeleteId(file.id)}
                  className="text-rose-600 dark:text-rose-300 focus:text-rose-600 dark:focus:text-rose-400 focus:bg-rose-50 dark:focus:bg-rose-900/20/30"
                >
                  <Trash2 className="h-4 w-4 me-2" />
                  {t('common.delete')}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          )}

          {/* Row 2: Details - size • date • type badge • category badge */}
          <div className="flex items-center gap-1.5 flex-wrap mt-2.5">
            <span className="text-xs text-muted-foreground">{formatFileSize(file.file_size)}</span>
            <span className="text-xs text-muted-foreground">•</span>
            <span className="text-xs text-muted-foreground">{formatDate(file.created_at, locale)}</span>
            <span className="text-xs text-muted-foreground">•</span>
            <span className="inline-flex items-center rounded-md bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground uppercase">
              {file.file_type.split('/').pop() || file.file_type}
            </span>
            <span className="inline-flex items-center rounded-full bg-emerald-50 dark:bg-white/10 text-emerald-800 dark:text-foreground px-1.5 py-0.5 text-[10px] font-medium">
              {categoryLabels[fileCategory]}
            </span>
          </div>

          {/* Row 3: Badges - visibility + share count + course assignment count + folder */}
          <div className="flex items-center gap-1.5 flex-wrap mt-2">
            <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium ${
              file.visibility === 'public'
                ? 'bg-sky-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-sky-800 dark:text-foreground'
                : 'bg-amber-50 dark:bg-white/10 text-amber-700 dark:text-foreground'
            }`}>
              {file.visibility === 'public' ? <Globe className="h-3 w-3" /> : <Lock className="h-3 w-3" />}
              {file.visibility === 'public' ? t('files.public') : t('files.private')}
            </span>
            {file.folder_id && (() => {
              const { path } = getFolderPath(file.folder_id);
              const deepestFolder = path.length > 0 ? path[path.length - 1] : null;
              if (!deepestFolder) return null;
              const fullPath = path.map(f => f.name).join(' / ');
              const hasNestedPath = path.length > 1;
              return (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        // Navigate to the deepest folder containing this file
                        setCurrentFolderId(deepestFolder.id);
                        setCategoryFilter('all');
                      }}
                      className="rounded-full px-2 py-0.5 text-[10px] font-bold tracking-wide bg-amber-100 dark:bg-sky-700 text-amber-700 dark:text-white flex items-center gap-0.5 hover:bg-amber-200 dark:hover:bg-amber-700/50 transition-colors cursor-pointer dark:bg-sky-700"
                    >
                      <FolderIcon className="h-2.5 w-2.5" />
                      {deepestFolder.name}
                      {hasNestedPath && <span className="text-[8px] opacity-60">…</span>}
                    </button>
                  </TooltipTrigger>
                  {hasNestedPath && (
                    <TooltipContent side="bottom" className="text-xs max-w-[250px]">
                      {fullPath}
                    </TooltipContent>
                  )}
                </Tooltip>
              );
            })()}
            {shareCount > 0 && (
              <span className="inline-flex items-center gap-1 rounded-full bg-violet-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-violet-800 dark:text-white px-2 py-0.5 text-[10px] font-medium">
                <Users className="h-3 w-3" />
                {shareCount}
              </span>
            )}
            {courseCount > 0 && (
              <span className="inline-flex items-center gap-1 rounded-full bg-orange-50 dark:bg-sky-700 text-orange-800 dark:text-white px-2 py-0.5 text-[10px] font-medium">
                <FolderPlus className="h-3 w-3" />
                {courseCount}
              </span>
            )}
          </div>

          {/* Delete confirmation overlay */}
          {confirmDeleteId === file.id && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              className="absolute inset-0 flex items-center justify-center rounded-xl bg-background/90 backdrop-blur-sm z-20"
            >
              <div className="flex items-center gap-2 p-3">
                <span className="text-sm font-medium text-foreground">{t('files.deleteThisFile')}</span>
                <button
                  onClick={() => handleDeleteFile(file.id)}
                  disabled={deletingFileId === file.id}
                  className="flex items-center gap-1 rounded-md bg-rose-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-rose-700 disabled:opacity-60 dark:bg-rose-500/20 dark:backdrop-blur-md dark:border dark:border-rose-500/30 dark:text-rose-300"
                >
                  {deletingFileId === file.id ? <Loader2 className="h-3 w-3 animate-spin" /> : t('common.confirm')}
                </button>
                <button
                  onClick={() => setConfirmDeleteId(null)}
                  className="flex items-center rounded-md bg-muted px-3 py-1.5 text-xs font-medium text-muted-foreground hover:bg-muted/80"
                >
                  {t('common.cancel')}
                </button>
              </div>
            </motion.div>
          )}
        </div>
      </motion.div>
    );
  };

  // -------------------------------------------------------
  // Render: My Files Tab
  // -------------------------------------------------------
  const renderMyFiles = () => (
    <motion.div variants={containerVariants} initial="hidden" animate="visible" className="space-y-6">
      {/* Header */}
      <motion.div
        variants={itemVariants}
        className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4"
      >
        <div>
          <h2 className="text-2xl font-bold text-foreground">{t('files.title')}</h2>
          <p className="text-muted-foreground mt-1">{t('files.subtitle')}</p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => { setNewFolderName(''); setCreateFolderDialogOpen(true); }}
            className="flex items-center gap-1.5 rounded-lg border border-dashed border-amber-300 dark:border-border bg-amber-50/50 dark:bg-sky-700 px-3 py-1.5 text-xs font-medium text-amber-700 dark:text-white hover:bg-amber-100 dark:hover:bg-amber-900/20 transition-colors"
          >
            <FolderPlus className="h-3.5 w-3.5" />
            {t('files.newFolder')}
          </button>
          <button
            onClick={openUploadModal}
            className="flex items-center gap-2 rounded-lg bg-sky-700 px-4 py-2.5 text-sm font-medium text-white shadow-sm transition-colors hover:bg-sky-800 active:bg-sky-900 touch-manipulation dark:bg-sky-700 dark:text-white"
          >
            <Upload className="h-4 w-4" />
            {t('files.uploadFile')}
          </button>
        </div>
      </motion.div>

      {/* Visibility filter tabs — shown in all tabs with tab-relative counts */}
      <motion.div variants={itemVariants} className="flex items-center gap-2">
        {(() => {
          // Calculate visibility counts relative to the current tab
          let baseFiles = files;
          if (currentFolderId !== null) {
            baseFiles = baseFiles.filter((f) => (f.folder_id ?? null) === currentFolderId);
          }
          if (categoryFilter !== 'all' && categoryFilter !== 'folders') {
            baseFiles = baseFiles.filter((f) => getFileCategory(f.file_type) === categoryFilter);
          }

          const allCount = categoryFilter === 'folders'
            ? (currentFolderId ? visibleFolders.length : folders.length)
            : baseFiles.length;
          const publicCount = categoryFilter === 'folders'
            ? (currentFolderId ? visibleFolders.filter(f => f.visibility === 'public').length : folders.filter(f => f.visibility === 'public').length)
            : baseFiles.filter((f) => f.visibility === 'public').length;
          const privateCount = categoryFilter === 'folders'
            ? (currentFolderId ? visibleFolders.filter(f => f.visibility !== 'public').length : folders.filter(f => f.visibility !== 'public').length)
            : baseFiles.filter((f) => f.visibility !== 'public').length;

          return ([
            { key: 'all' as const, label: t('files.categoryAll'), icon: null, count: allCount },
            { key: 'public' as const, label: t('files.public'), icon: <Globe className="h-3 w-3" />, count: publicCount },
            { key: 'private' as const, label: t('files.private'), icon: <Lock className="h-3 w-3" />, count: privateCount },
          ]).map((vf) => (
            <button
              key={vf.key}
              onClick={() => setVisibilityFilter(vf.key)}
              className={`flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium transition-all whitespace-nowrap ${
                visibilityFilter === vf.key
                  ? vf.key === 'public'
                    ? 'bg-sky-100 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-sky-800 dark:text-foreground'
                    : vf.key === 'private'
                      ? 'bg-amber-100 dark:bg-white/10 text-amber-700 dark:text-foreground'
                      : 'bg-sky-100 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-sky-800 dark:text-foreground'
                  : 'bg-muted text-muted-foreground hover:bg-muted/80'
              }`}
            >
              {vf.icon}
              {vf.label}
              <span className={`text-[10px] ${visibilityFilter === vf.key ? (vf.key === 'private' ? 'text-amber-600' : 'text-sky-700 dark:text-foreground') : 'text-muted-foreground'}`}>
                ({vf.count})
              </span>
            </button>
          ));
        })()}
      </motion.div>

      {/* Category filter tabs */}
      <motion.div variants={itemVariants} className="flex items-center gap-2 overflow-x-auto pb-1">
        {FILE_CATEGORIES.map((cat) => {
          const count = cat === 'all' ? files.length : cat === 'folders' ? folders.length : files.filter((f) => getFileCategory(f.file_type) === cat).length;
          const isFolderCat = cat === 'folders';
          const isActive = categoryFilter === cat;
          // Icon for each category tab
          const getCategoryIcon = () => {
            switch (cat) {
              case 'all': return <LayoutGrid className="h-3.5 w-3.5" />;
              case 'folders': return <FolderIcon className="h-3.5 w-3.5" />;
              case 'images': return <ImageIcon className="h-3.5 w-3.5" />;
              case 'documents': return <FileText className="h-3.5 w-3.5" />;
              case 'videos': return <FileVideo className="h-3.5 w-3.5" />;
              case 'audio': return <FileAudio className="h-3.5 w-3.5" />;
              case 'other': return <Archive className="h-3.5 w-3.5" />;
            }
          };
          return (
            <button
              key={cat}
              onClick={() => { setCategoryFilter(cat); if (cat !== 'folders') setCurrentFolderId(null); setSelectedFolderIds(new Set()); }}
              className={`flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium transition-all whitespace-nowrap ${
                isActive
                  ? isFolderCat
                    ? 'bg-amber-100 dark:bg-white/10 text-amber-800 dark:text-foreground'
                    : 'bg-sky-100 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-sky-800 dark:text-foreground'
                  : 'bg-muted text-muted-foreground hover:bg-muted/80'
              }`}
            >
              {getCategoryIcon()}
              {categoryLabels[cat]}
              <span className={`text-[10px] ${isActive ? (isFolderCat ? 'text-amber-600' : 'text-sky-700 dark:text-foreground') : 'text-muted-foreground'}`}>
                ({count})
              </span>
            </button>
          );
        })}
      </motion.div>

      {/* Folder breadcrumb */}
      <AnimatePresence>
        {currentFolderId && (
          <motion.div
            variants={itemVariants}
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            className="flex items-center gap-1.5 rounded-lg border bg-muted/40 px-3 py-2 overflow-x-auto"
          >
            {/* Root / Home — goes back to all folders view */}
            <button
              onClick={() => { setCurrentFolderId(null); setCategoryFilter('folders'); }}
              className="flex items-center gap-1.5 rounded-md px-2 py-1 text-sm text-muted-foreground hover:text-foreground hover:bg-muted transition-all shrink-0"
            >
              <Home className="h-3.5 w-3.5" />
              <span>{t('files.allFolders')}</span>
            </button>
            {/* Path segments */}
            {(() => {
              const path: UserFolder[] = [];
              let cur: string | null | undefined = currentFolderId;
              const visited = new Set<string>();
              while (cur) {
                if (visited.has(cur)) break;
                visited.add(cur);
                const folder = folders.find(f => f.id === cur);
                if (!folder) break;
                path.unshift(folder);
                cur = folder.parent_folder_id;
              }
              return path.map((f, idx) => (
                <span key={f.id} className="flex items-center gap-1.5 shrink-0">
                  <ChevronRight className={`h-3.5 w-3.5 text-muted-foreground/50 ${direction === 'rtl' ? 'rotate-180' : ''}`} />
                  {idx === path.length - 1 ? (
                    <div className="flex items-center gap-1.5 rounded-md bg-amber-100 dark:bg-white/10 px-2.5 py-1 text-sm font-medium text-amber-800 dark:text-foreground">
                      <FolderIcon className="h-3.5 w-3.5" />
                      <span>{f.name}</span>
                      <span className="text-[10px] text-amber-600/70 dark:text-foreground/70">({filteredFiles.length})</span>
                    </div>
                  ) : (
                    <button
                      onClick={() => setCurrentFolderId(f.id)}
                      className="rounded-md px-2 py-1 text-sm text-muted-foreground hover:text-foreground hover:bg-muted transition-all"
                    >
                      {f.name}
                    </button>
                  )}
                </span>
              ));
            })()}
          </motion.div>
        )}
      </AnimatePresence>

      {/* Select mode toggle / Select all + count */}
      {!loadingFiles && (filteredFiles.length > 0 || (isInFolderTab && visibleFolders.length > 0)) && (
        <motion.div variants={itemVariants} className="flex items-center gap-3">
          {!selectionMode ? (
            <button
              onClick={() => setSelectionMode(true)}
              className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors"
            >
              <CheckSquare className="h-4 w-4" />
              {t('course.select')}
            </button>
          ) : (
            <>
              <button
                onClick={toggleSelectAll}
                className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors"
              >
                {isInFolderTab
                  ? (selectedFolderIds.size === visibleFolders.length && visibleFolders.length > 0 ? (
                      <CheckSquare className="h-4 w-4 text-sky-700 dark:text-foreground" />
                    ) : (
                      <Square className="h-4 w-4" />
                    ))
                  : (selectedFileIds.size === filteredFiles.length && filteredFiles.length > 0 ? (
                      <CheckSquare className="h-4 w-4 text-sky-700 dark:text-foreground" />
                    ) : (
                      <Square className="h-4 w-4" />
                    ))
                }
                {t('course.selectAll')}
              </button>
              {totalSelectedCount > 0 && (
                <span className="text-xs text-sky-700 dark:text-foreground font-medium">
                  {t('files.selectedCount', { count: totalSelectedCount })}
                </span>
              )}
              <button
                onClick={() => { setSelectionMode(false); setSelectedFileIds(new Set()); setSelectedFolderIds(new Set()); }}
                className="text-xs text-muted-foreground hover:text-foreground transition-colors"
              >
                {t('common.cancel')}
              </button>
            </>
          )}
        </motion.div>
      )}

      {/* Folders grid — only in 'folders' tab or when inside a folder */}
      {activeTab === 'my-files' && (categoryFilter === 'folders' || currentFolderId !== null) && visibleFolders.length > 0 && (
        <motion.div variants={containerVariants} className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
          {visibleFolders.map((folder) => (
            <motion.div key={folder.id} variants={itemVariants}>
              <div
                onClick={() => {
                  if (selectionMode && isInFolderTab) {
                    toggleFolderSelection(folder.id);
                  } else {
                    setCurrentFolderId(folder.id); if (categoryFilter === 'folders') setCategoryFilter('all');
                  }
                }}
                className={`group relative flex flex-col items-center justify-center gap-2 rounded-xl border bg-card p-4 shadow-sm hover:shadow-md hover:border-amber-300 dark:hover:border-amber-800/60 cursor-pointer transition-all ${
                  selectionMode && isInFolderTab && selectedFolderIds.has(folder.id) ? 'border-sky-400 dark:border-border ring-1 ring-sky-400/30 dark:ring-white/10' : ''
                }`}
              >
                {/* Checkbox for multi-select in folder tab — only visible in selection mode */}
                {selectionMode && isInFolderTab && (
                  <div className="absolute top-2 start-2 z-10">
                    <button
                      onClick={(e) => { e.stopPropagation(); toggleFolderSelection(folder.id); }}
                      className={`flex items-center justify-center rounded-md transition-colors ${
                        selectedFolderIds.has(folder.id)
                          ? 'text-sky-700 dark:text-foreground'
                          : 'text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      {selectedFolderIds.has(folder.id) ? <CheckSquare className="h-4 w-4" /> : <Square className="h-4 w-4" />}
                    </button>
                  </div>
                )}
                <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-amber-100 dark:bg-white/15">
                  <FolderIcon className="h-7 w-7 text-amber-600 dark:text-white" />
                </div>
                <div className="text-center min-w-0 w-full">
                  <p className="text-sm font-semibold text-foreground truncate">{folder.name}</p>
                  <div className="flex items-center justify-center gap-1.5">
                    <p className="text-[10px] text-muted-foreground">{t('files.folderFileCount', { count: folderFileCounts[folder.id] || 0 })}</p>
                    {folder.visibility === 'private' && (
                      <span className="inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[8px] font-medium bg-amber-100 dark:bg-sky-700 text-amber-700 dark:text-white">
                        <Lock className="h-2 w-2" />
                        {t('files.private')}
                      </span>
                    )}
                  </div>
                </div>
                {/* Folder actions dropdown */}
                <div className="absolute top-2 end-2 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity">
                  <DropdownMenu dir={direction}>
                    <DropdownMenuTrigger asChild>
                      <button
                        onClick={e => e.stopPropagation()}
                        className="flex items-center justify-center rounded-md p-1 text-muted-foreground hover:bg-muted transition-colors"
                      >
                        <MoreVertical className="h-3.5 w-3.5" />
                      </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-48">
                      <DropdownMenuItem
                        onClick={e => { e.stopPropagation(); setRenamingFolderId(folder.id); setRenameFolderValue(folder.name); }}
                        className="cursor-pointer"
                      >
                        <Pencil className="h-4 w-4 me-2" />
                        {t('files.renameFolder')}
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onClick={e => {
                          e.stopPropagation();
                          const newVis = folder.visibility === 'private' ? 'public' : 'private';
                          handleFolderVisibilityChange(folder.id, newVis);
                        }}
                        className="cursor-pointer"
                      >
                        {folder.visibility === 'private'
                          ? <><Globe className="h-4 w-4 me-2" />{t('files.makePublic')}</>
                          : <><Lock className="h-4 w-4 me-2" />{t('files.makePrivate')}</>
                        }
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        onClick={e => { e.stopPropagation(); setConfirmDeleteFolderId(folder.id); }}
                        className="text-rose-600 dark:text-rose-300 focus:text-rose-600 focus:bg-rose-50 cursor-pointer dark:focus:text-rose-300 dark:focus:bg-rose-500/15"
                      >
                        <Trash2 className="h-4 w-4 me-2" />
                        {t('files.deleteFolder')}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              </div>
            </motion.div>
          ))}
        </motion.div>
      )}

      {/* Folders tab empty state */}
      {categoryFilter === 'folders' && activeTab === 'my-files' && visibleFolders.length === 0 && (
        <motion.div
          variants={itemVariants}
          className="flex flex-col items-center justify-center rounded-xl border border-dashed border-amber-300 dark:border-border bg-amber-50/30 dark:bg-sky-700 py-16"
        >
          <div className="flex h-16 w-16 items-center justify-center rounded-full bg-amber-100 dark:bg-white/15 mb-4">
            <FolderIcon className="h-8 w-8 text-amber-600 dark:text-white" />
          </div>
          <p className="text-lg font-semibold text-foreground mb-1">{t('files.noFoldersYet')}</p>
          <p className="text-sm text-muted-foreground">{t('files.createFolderHint')}</p>
        </motion.div>
      )}

      {/* Files grid (hidden when 'folders' tab is selected) */}
      {categoryFilter !== 'folders' && (loadingFiles ? (
        <div className="flex items-center justify-center py-16">
          <MascotLoader kind="book" size={96} />
        </div>
      ) : filteredFiles.length === 0 && visibleFolders.length === 0 ? (
        <motion.div
          variants={itemVariants}
          className="flex flex-col items-center justify-center rounded-xl border border-dashed border-sky-300 dark:border-border bg-sky-50/30 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm py-16"
        >
          <div className="flex h-16 w-16 items-center justify-center rounded-full bg-sky-100 dark:bg-white/15 mb-4">
            <FileText className="h-8 w-8 text-sky-700 dark:text-white" />
          </div>
          <p className="text-lg font-semibold text-foreground mb-1">{t('files.noFilesYet')}</p>
          <p className="text-sm text-muted-foreground">
            {visibilityFilter !== 'all'
              ? (visibilityFilter === 'public' ? t('files.noPublicFiles') : t('files.noPrivateFiles'))
              : categoryFilter !== 'all' ? t('files.noFilesInCategory') : t('files.uploadFirstFiles')}
          </p>
        </motion.div>
      ) : (
        <motion.div
          variants={containerVariants}
          className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4"
        >
          {filteredFiles.map((file) => (
            <div key={file.id}>{renderFileCard(file)}</div>
          ))}
        </motion.div>
      ))}

      {/* Bulk Action Bar */}
      <AnimatePresence>
        {totalSelectedCount > 0 && (
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 20, pointerEvents: 'none' as const }}
            className="fixed bottom-20 left-3 right-3 sm:left-auto sm:right-auto sm:bottom-6 sm:start-1/2 sm:-translate-x-1/2 sm:w-auto z-40 flex items-center gap-3 rounded-2xl border bg-background/95 backdrop-blur-md shadow-lg px-4 py-2.5 sm:px-5 sm:py-3 overflow-x-auto"
            dir={direction}
          >
            <span className="text-sm font-medium text-foreground whitespace-nowrap">
              {t('files.selectedCount', { count: totalSelectedCount })}
            </span>
            <div className="h-6 w-px bg-border" />

            {/* Folder bulk actions */}
            {selectedFolderIds.size > 0 ? (
              confirmBulkDelete ? (
                <div className="flex items-center gap-2">
                  <span className="text-xs text-rose-600 dark:text-rose-300 font-medium">{t('files.deleteFolder')}</span>
                  <button
                    onClick={handleBulkFolderDelete}
                    disabled={bulkActionLoading}
                    className="flex items-center gap-1 rounded-md bg-rose-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-rose-700 disabled:opacity-60 dark:bg-rose-500/20 dark:backdrop-blur-md dark:border dark:border-rose-500/30 dark:text-rose-300"
                  >
                    {bulkActionLoading ? <Loader2 className="h-3 w-3 animate-spin" /> : t('common.confirm')}
                  </button>
                  <button
                    onClick={() => setConfirmBulkDelete(false)}
                    className="rounded-md bg-muted px-3 py-1.5 text-xs font-medium text-muted-foreground hover:bg-muted/80"
                  >
                    {t('common.cancel')}
                  </button>
                </div>
              ) : (
                <>
                  <button
                    onClick={() => setConfirmBulkDelete(true)}
                    className="flex items-center gap-1 rounded-md bg-rose-600 text-white px-3 py-1.5 text-xs font-medium hover:bg-rose-700 transition-colors dark:bg-rose-500/20 dark:backdrop-blur-md dark:border dark:border-rose-500/30 dark:text-rose-300"
                  >
                    <Trash2 className="h-3 w-3" />
                    {t('common.delete')}
                  </button>
                  <button
                    onClick={() => setSelectedFolderIds(new Set())}
                    className="flex items-center gap-1 rounded-md bg-muted text-muted-foreground px-3 py-1.5 text-xs font-medium hover:bg-muted/80 transition-colors"
                  >
                    <X className="h-3 w-3" />
                    {t('files.cancelSelection')}
                  </button>
                </>
              )
            ) : (
              /* File bulk actions (existing) */
              confirmBulkDelete ? (
                <div className="flex items-center gap-2">
                  <span className="text-xs text-rose-600 dark:text-rose-300 font-medium">{t('files.deleteSelectedFiles')}</span>
                  <button
                    onClick={handleBulkDelete}
                    disabled={bulkActionLoading}
                    className="flex items-center gap-1 rounded-md bg-rose-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-rose-700 disabled:opacity-60 dark:bg-rose-500/20 dark:backdrop-blur-md dark:border dark:border-rose-500/30 dark:text-rose-300"
                  >
                    {bulkActionLoading ? <Loader2 className="h-3 w-3 animate-spin" /> : t('common.confirm')}
                  </button>
                  <button
                    onClick={() => setConfirmBulkDelete(false)}
                    className="rounded-md bg-muted px-3 py-1.5 text-xs font-medium text-muted-foreground hover:bg-muted/80"
                  >
                    {t('common.cancel')}
                  </button>
                </div>
              ) : (
                <>
                  <DropdownMenu dir={direction}>
                    <DropdownMenuTrigger asChild>
                      <button className="flex items-center gap-1.5 rounded-md bg-sky-700 text-white px-3 py-1.5 text-xs font-medium hover:bg-sky-800 transition-colors dark:bg-sky-700 dark:text-white">
                        {t('files.bulkActions')}
                      </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start" className="w-48">
                      <DropdownMenuItem
                        onClick={() => setConfirmBulkDelete(true)}
                        className="text-rose-600 dark:text-rose-300 focus:text-rose-600 dark:focus:text-rose-400 focus:bg-rose-50 dark:focus:bg-rose-900/20/30 cursor-pointer"
                      >
                        <Trash2 className="h-4 w-4 me-2" />
                        {t('common.delete')}
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        onClick={() => { setFolderPickerMode('move'); setFolderPickerFileIds(Array.from(selectedFileIds)); setFolderPickerCurrentParentId(null); setFolderPickerOpen(true); }}
                        className="cursor-pointer"
                      >
                        <FolderIcon className="h-4 w-4 me-2" />
                        {t('files.moveToFolder')}
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onClick={() => { setFolderPickerMode('copy'); setFolderPickerFileIds(Array.from(selectedFileIds)); setFolderPickerCurrentParentId(null); setFolderPickerOpen(true); }}
                        className="cursor-pointer"
                      >
                        <Copy className="h-4 w-4 me-2" />
                        {t('files.copyToFolder')}
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      {Array.from(selectedFileIds).some(id => files.find(f => f.id === id)?.visibility !== 'public') && (
                        <DropdownMenuItem
                          onClick={() => handleBulkVisibility('public')}
                          disabled={bulkActionLoading}
                          className="cursor-pointer"
                        >
                          <Globe className="h-4 w-4 me-2" />
                          {t('files.makePublic')}
                        </DropdownMenuItem>
                      )}
                      {Array.from(selectedFileIds).some(id => files.find(f => f.id === id)?.visibility === 'public') && (
                        <DropdownMenuItem
                          onClick={() => handleBulkVisibility('private')}
                          disabled={bulkActionLoading}
                          className="cursor-pointer"
                        >
                          <Lock className="h-4 w-4 me-2" />
                          {t('files.makePrivate')}
                        </DropdownMenuItem>
                      )}
                      {(profile.role === 'teacher' || profile.role === 'admin' || profile.role === 'superadmin') && Array.from(selectedFileIds).every(id => files.find(f => f.id === id)?.visibility === 'public') && (
                        <DropdownMenuItem
                          onClick={() => openAssignModal(null, true)}
                          className="cursor-pointer"
                        >
                          <FolderPlus className="h-4 w-4 me-2" />
                          {t('files.assignToCourses')}
                        </DropdownMenuItem>
                      )}
                      <DropdownMenuItem
                        onClick={async () => {
                          for (const fileId of selectedFileIds) {
                            const file = files.find(f => f.id === fileId);
                            if (file) await handleDownload(file);
                          }
                        }}
                        className="cursor-pointer"
                      >
                        <Download className="h-4 w-4 me-2" />
                        {t('files.download')}
                      </DropdownMenuItem>
                      {Array.from(selectedFileIds).every(id => files.find(f => f.id === id)?.visibility === 'public') && (
                        <DropdownMenuItem
                          onClick={() => openBulkShareModal()}
                          className="cursor-pointer"
                        >
                          <Share2 className="h-4 w-4 me-2" />
                          {t('files.shareWithUsers')}
                        </DropdownMenuItem>
                      )}
                    </DropdownMenuContent>
                  </DropdownMenu>
                  <button
                    onClick={() => setSelectedFileIds(new Set())}
                    className="flex items-center gap-1 rounded-md bg-muted text-muted-foreground px-3 py-1.5 text-xs font-medium hover:bg-muted/80 transition-colors"
                  >
                    <X className="h-3 w-3" />
                    {t('files.cancelSelection')}
                  </button>
                </>
              )
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </motion.div>
  );

  // -------------------------------------------------------
  // Render: Shared With Me Tab
  // -------------------------------------------------------
  const renderSharedWithMe = () => (
    <motion.div variants={containerVariants} initial="hidden" animate="visible" className="space-y-6">
      {/* Header */}
      <motion.div variants={itemVariants}>
        <h2 className="text-2xl font-bold text-foreground">{t('files.sharedWithMe')}</h2>
        <p className="text-muted-foreground mt-1">{t('files.sharedWithMeDesc')}</p>
      </motion.div>

      {/* Shared files list */}
      {loadingShared ? (
        <div className="flex items-center justify-center py-16">
          <MascotLoader kind="book" size={96} />
        </div>
      ) : sharedWithMe.length === 0 ? (
        <motion.div
          variants={itemVariants}
          className="flex flex-col items-center justify-center rounded-xl border border-dashed border-sky-300 dark:border-border bg-sky-50/30 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm py-16"
        >
          <div className="flex h-16 w-16 items-center justify-center rounded-full bg-sky-100 dark:bg-white/15 mb-4">
            <Share2 className="h-8 w-8 text-sky-700 dark:text-white" />
          </div>
          <p className="text-lg font-semibold text-foreground mb-1">{t('files.noSharedFiles')}</p>
          <p className="text-sm text-muted-foreground">{t('files.sharedFilesWillAppear')}</p>
        </motion.div>
      ) : (
        <motion.div
          variants={containerVariants}
          className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4"
        >
          {sharedWithMe.map((file) => (
            <motion.div key={`${file.id}-shared`} variants={itemVariants}>
              <div className="group relative rounded-xl border bg-card p-5 shadow-sm hover:shadow-md transition-all">
                {/* Shared by info */}
                <div className="flex items-center gap-2 mb-3 pb-3 border-b">
                  <UserAvatar name={file.shared_by_user?.name || t('common.user')} avatarUrl={file.shared_by_user?.avatar_url} size="xs" />
                  <div className="min-w-0 flex-1">
                    <p className="text-xs text-muted-foreground truncate">
                      {t('files.sharedBy')}{' '}
                      <button
                        onClick={() => file.shared_by_user?.id && openProfile(file.shared_by_user.id)}
                        className="font-medium text-foreground hover:text-sky-700 dark:hover:text-foreground dark:text-foreground transition-colors cursor-pointer"
                      >
                        {formatNameWithTitle(file.shared_by_user?.name || t('common.user'), file.shared_by_user?.role, file.shared_by_user?.title_id, file.shared_by_user?.gender, t)}
                      </button>
                      {t('files.sharedBy')}
                    </p>
                  </div>
                  {file.permission && (
                    <span className="inline-flex items-center gap-1 rounded-md bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                      {getPermissionIcon(file.permission)}
                      {getPermissionLabel(file.permission)}
                    </span>
                  )}
                </div>

                {/* File icon & info */}
                <div className="flex items-center gap-3 mb-3">
                  <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-muted/50">
                    {getFileIcon(file.file_type)}
                  </div>
                  <div className="min-w-0 flex-1">
                    <h3 className="text-sm font-semibold text-foreground truncate" title={file.file_name}>
                      {getFileNameWithoutExt(file.file_name)}
                    </h3>
                    <div className="flex items-center gap-2 mt-1 text-xs text-muted-foreground">
                      <span>{formatFileSize(file.file_size)}</span>
                      <span>•</span>
                      <span>{formatDate(file.created_at, locale)}</span>
                    </div>
                  </div>
                </div>

                {/* Other recipients preview */}
                {file.other_recipients && file.other_recipients.length > 0 && (
                  <div className="mb-3">
                    <button
                      onClick={() => setShowRecipientsFile(file)}
                      className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-sky-700 dark:hover:text-foreground dark:text-foreground transition-colors w-full"
                    >
                      <Users className="h-3.5 w-3.5" />
                      <span>{t('files.sharedWithCount', { count: file.total_recipients_count || (file.other_recipients.length + 1) })}</span>
                      <span className="flex -space-x-1.5 space-x-reverse ms-1">
                        {file.other_recipients.slice(0, 3).map((r) => (
                          <span key={r.id} className="inline-block h-5 w-5 rounded-full bg-muted border-2 border-background overflow-hidden">
                            {r.avatar_url ? (
                              <img loading="lazy" decoding="async" src={fileServeUrl(r.avatar_url)} alt={r.name} className="h-full w-full object-cover" />
                            ) : (
                              <span className="flex h-full w-full items-center justify-center text-[8px] font-bold text-muted-foreground">
                                {r.name?.charAt(0) || '?'}
                              </span>
                            )}
                          </span>
                        ))}
                        {file.other_recipients.length > 3 && (
                          <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-muted border-2 border-background text-[8px] font-bold text-muted-foreground">
                            +{file.other_recipients.length - 3}
                          </span>
                        )}
                      </span>
                    </button>
                  </div>
                )}

                {/* Action buttons */}
                <div className="flex items-center gap-2">
                  {/* Preview button */}
                  <button
                    onClick={() => handlePreview(file)}
                    className="flex-1 flex items-center justify-center gap-2 rounded-lg bg-sky-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-sky-800 dark:text-foreground px-3 py-2 text-xs font-medium hover:bg-sky-100 dark:hover:bg-sky-900/50 transition-colors"
                  >
                    <Maximize2 className="h-3.5 w-3.5" />
                    {t('files.preview')}
                  </button>
                  {/* Download button */}
                  <button
                    onClick={() => handleDownload(file)}
                    className="flex-1 flex items-center justify-center gap-2 rounded-lg bg-muted text-muted-foreground px-3 py-2 text-xs font-medium hover:bg-muted/80 transition-colors"
                  >
                    <Download className="h-3.5 w-3.5" />
                    {t('files.download')}
                  </button>
                </div>
              </div>
            </motion.div>
          ))}
        </motion.div>
      )}
    </motion.div>
  );

  // -------------------------------------------------------
  // Render: Upload Modal
  // -------------------------------------------------------
  const renderUploadModal = () => (
    <AnimatePresence>
      {uploadModalOpen && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, pointerEvents: 'none' as const }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4"
          onClick={() => {
            setUploadModalOpen(false);
            setPendingUploads([]);
          }}
        >
          <motion.div
            initial={{ scale: 0.95, opacity: 0, y: 10 }}
            animate={{ scale: 1, opacity: 1, y: 0 }}
            exit={{ scale: 0.95, opacity: 0, y: 10, pointerEvents: 'none' as const }}
            transition={{ type: 'spring', stiffness: 400, damping: 30 }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg rounded-2xl border bg-background shadow-xl max-h-[85vh] flex flex-col"
            dir={direction}
          >
            {/* Modal header */}
            <div className="flex items-center justify-between border-b p-5 shrink-0 sticky top-0 z-10 bg-background">
              <h3 className="text-lg font-bold text-foreground flex items-center gap-2">
                <Upload className="h-5 w-5 text-sky-700 dark:text-foreground" />
                {t('files.uploadFiles')}
              </h3>
              <button
                onClick={() => {
                  setUploadModalOpen(false);
                  setPendingUploads([]);
                }}
                className="touch-target flex items-center justify-center rounded-md text-muted-foreground hover:bg-muted transition-colors"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Modal body */}
            <div className="p-5 space-y-4 overflow-y-auto min-h-0 custom-scrollbar">
              {/* Course assignment (optional) - only for teachers/admins */}
              {(profile.role === 'teacher' || profile.role === 'admin' || profile.role === 'superadmin') && (
              <div>
                <label className="text-sm font-medium text-foreground mb-1.5 block">
                  {t('files.assignToCoursesOptional')}
                </label>
                {loadingSubjects ? (
                  <div className="flex items-center gap-2 text-sm text-muted-foreground">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    {t('common.loading')}
                  </div>
                ) : subjects.length === 0 ? (
                  <p className="text-xs text-muted-foreground">{t('files.noCoursesAvailable')}</p>
                ) : (
                  <div className="space-y-2 max-h-40 overflow-y-auto custom-scrollbar rounded-lg border p-2">
                    {subjects.map((s) => (
                      <label key={s.id} className="flex items-center gap-2 px-2 py-1.5 rounded-md hover:bg-muted cursor-pointer">
                        <input
                          type="checkbox"
                          checked={selectedSubjectForUploadIds.has(s.id)}
                          onChange={(e) => {
                            setSelectedSubjectForUploadIds(prev => {
                              const next = new Set(prev);
                              if (e.target.checked) next.add(s.id); else next.delete(s.id);
                              return next;
                            });
                          }}
                          className="rounded border-gray-300 dark:border-border text-sky-700 dark:text-foreground focus:ring-sky-600 dark:focus:ring-sky-500"
                        />
                        <span className="text-sm text-foreground">{s.name}</span>
                      </label>
                    ))}
                  </div>
                )}
              </div>
              )}

              {/* File picker */}
              <div>
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  accept=".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.jpg,.jpeg,.png,.gif,.webp,.svg,.mp4,.webm,.mov,.mp3,.wav,.ogg,.txt,.csv,.zip,.rar"
                  onChange={(e) => handleFileSelect(e.target.files)}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="flex w-full flex-col items-center gap-2 rounded-lg border-2 border-dashed border-sky-300 dark:border-border bg-sky-50/30 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm p-6 transition-colors hover:border-sky-400 dark:hover:border-sky-600 hover:bg-sky-50/50 dark:hover:bg-sky-900/20 active:bg-sky-50/70 dark:active:bg-sky-900/20 touch-manipulation"
                >
                  <Upload className="h-8 w-8 text-sky-400" />
                  <span className="text-sm font-medium text-muted-foreground">{t('files.clickToSelectFiles')}</span>
                  <span className="text-xs text-muted-foreground">{t('files.canSelectMultiple')}</span>
                  <span className="text-[10px] text-muted-foreground/70">{t('files.maxFileSize', { size: '50 MB' })}</span>
                </button>
              </div>

              {/* Pending uploads list */}
              {pendingUploads.length > 0 && (
                <div className="space-y-3 max-h-64 overflow-y-auto custom-scrollbar">
                  {pendingUploads.map((item) => (
                    <div
                      key={item.id}
                      className={`rounded-xl border p-3 space-y-2 ${
                        item.progress === -1 ? 'border-rose-200 dark:border-rose-500/30 bg-rose-50/30 dark:bg-rose-500/15' :
                        item.done ? 'border-sky-200 dark:border-border bg-sky-50/30 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm' :
                        'bg-card'
                      }`}
                    >
                      <div className="flex items-center gap-2">
                        {/* File icon */}
                        <div className="shrink-0">
                          {getFileIcon(item.fileType || 'other')}
                        </div>
                        {/* Rename input */}
                        <div className="flex-1 flex items-center gap-1 min-w-0">
                          <input
                            type="text"
                            value={item.customName}
                            onChange={(e) => updatePendingName(item.id, e.target.value)}
                            disabled={item.uploading || item.done}
                            className="flex-1 rounded-md border border-border bg-background px-2 py-1 text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-sky-600 disabled:opacity-60 min-w-0"
                            placeholder={t('files.fileNamePlaceholder')}
                            dir={direction}
                          />
                          {item.extension && (
                            <span className="text-xs shrink-0 text-muted-foreground">.{item.extension}</span>
                          )}
                        </div>
                        {/* Remove button */}
                        {!item.uploading && !item.done && (
                          <button
                            onClick={() => removePendingUpload(item.id)}
                            className="touch-target shrink-0 flex items-center justify-center rounded text-muted-foreground hover:bg-rose-50 dark:hover:bg-rose-900/20 hover:text-rose-500 dark:hover:text-rose-400 dark:text-rose-300"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        )}
                        {/* Status icon */}
                        {item.done && (
                          <CheckCircle2 className="h-4 w-4 text-sky-600 dark:text-foreground shrink-0" />
                        )}
                        {item.progress === -1 && (
                          <X className="h-4 w-4 text-rose-500 dark:text-rose-300 shrink-0" />
                        )}
                        {item.uploading && (
                          <Loader2 className="h-4 w-4 animate-spin text-sky-700 dark:text-foreground shrink-0" />
                        )}
                      </div>
                      {/* Progress bar */}
                      {(item.uploading || item.done || item.progress === -1) && (
                        <div className="space-y-1">
                          <div className="flex items-center justify-between">
                            <span className="text-[10px] text-muted-foreground">
                              {formatFileSize(item.fileSize)}
                            </span>
                            <span className={`text-[10px] font-medium ${
                              item.progress === -1 ? 'text-rose-500' : 'text-sky-700 dark:text-foreground'
                            }`}>
                              {item.progress === -1 ? t('files.failed') : `${Math.round(item.progress)}%`}
                            </span>
                          </div>
                          <Progress
                            value={item.progress === -1 ? 0 : item.progress}
                            className={`h-1.5 ${
                              item.progress === -1
                                ? '[&>[data-slot=progress-indicator]]:bg-rose-500'
                                : item.done
                                  ? '[&>[data-slot=progress-indicator]]:bg-sky-600'
                                  : ''
                            }`}
                          />
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Modal footer */}
            {pendingUploads.length > 0 && (
              <div className="border-t p-4 flex items-center justify-between shrink-0 sticky bottom-0 z-10 bg-background">
                <span className="text-sm text-muted-foreground">
                  {t('files.completed', { done: pendingUploads.filter((p) => p.done).length, total: pendingUploads.length })}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => {
                      setUploadModalOpen(false);
                      setPendingUploads([]);
                    }}
                    className="rounded-lg border px-4 py-2 text-sm font-medium text-muted-foreground hover:bg-muted transition-colors"
                  >
                    {t('files.close')}
                  </button>
                  {pendingUploads.some((p) => !p.done && !p.uploading && p.progress !== -1) && (
                    <button
                      type="button"
                      onClick={handleUploadAll}
                      className="flex items-center gap-2 rounded-lg bg-sky-700 px-4 py-2.5 text-sm font-medium text-white shadow-sm hover:bg-sky-800 active:bg-sky-900 transition-colors touch-manipulation min-h-[44px] dark:bg-sky-700 dark:text-white"
                    >
                      <Upload className="h-4 w-4" />
                      {pendingUploads.some((p) => p.progress === -1) ? t('files.retryAll') : t('files.uploadAll')}
                    </button>
                  )}
                </div>
              </div>
            )}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );

  // -------------------------------------------------------
  // Render: Details Modal
  // -------------------------------------------------------
  const renderDetailsModal = () => (
    <AnimatePresence>
      {detailsFile && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, pointerEvents: 'none' as const }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4"
          onClick={() => setDetailsFile(null)}
        >
          <motion.div
            initial={{ scale: 0.95, opacity: 0, y: 10 }}
            animate={{ scale: 1, opacity: 1, y: 0 }}
            exit={{ scale: 0.95, opacity: 0, y: 10, pointerEvents: 'none' as const }}
            transition={{ type: 'spring', stiffness: 400, damping: 30 }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl border bg-background shadow-xl max-h-[85vh] flex flex-col"
            dir={direction}
          >
            <div className="flex items-center justify-between border-b p-5 shrink-0 sticky top-0 z-10 bg-background">
              <h3 className="text-lg font-bold text-foreground flex items-center gap-2">
                <Info className="h-5 w-5 text-sky-700 dark:text-foreground" />
                {t('files.fileDetails')}
              </h3>
              <button
                onClick={() => setDetailsFile(null)}
                className="touch-target flex items-center justify-center rounded-md text-muted-foreground hover:bg-muted transition-colors"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-5 space-y-4 overflow-y-auto flex-1 min-h-0">
              {/* File icon and name */}
              <div className="flex items-center gap-3">
                <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-muted/50">
                  {getFileIcon(detailsFile.file_type)}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold text-foreground truncate">{getFileNameWithoutExt(detailsFile.file_name)}</p>
                  <p className="text-xs text-muted-foreground mt-0.5">{detailsFile.file_type}</p>
                </div>
              </div>
              {/* Details grid */}
              <div className="grid grid-cols-2 gap-3">
                <div className="rounded-lg bg-muted/30 p-3">
                  <div className="flex items-center gap-1.5 text-xs text-muted-foreground mb-1">
                    <HardDrive className="h-3.5 w-3.5" />
                    {t('files.size')}
                  </div>
                  <p className="text-sm font-medium text-foreground">{formatFileSize(detailsFile.file_size)}</p>
                </div>
                <div className="rounded-lg bg-muted/30 p-3">
                  <div className="flex items-center gap-1.5 text-xs text-muted-foreground mb-1">
                    <Calendar className="h-3.5 w-3.5" />
                    {t('files.uploadDate')}
                  </div>
                  <p className="text-sm font-medium text-foreground">{formatDate(detailsFile.created_at, locale)}</p>
                </div>
                <div className="rounded-lg bg-muted/30 p-3">
                  <div className="flex items-center gap-1.5 text-xs text-muted-foreground mb-1">
                    <File className="h-3.5 w-3.5" />
                    {t('files.type')}
                  </div>
                  <p className="text-sm font-medium text-foreground">{getFileCategory(detailsFile.file_type)}</p>
                </div>
                <div className="rounded-lg bg-muted/30 p-3">
                  <div className="flex items-center gap-1.5 text-xs text-muted-foreground mb-1">
                    {detailsFile.visibility === 'public' ? <Globe className="h-3.5 w-3.5" /> : <Lock className="h-3.5 w-3.5" />}
                    {t('files.privacy')}
                  </div>
                  <p className="text-sm font-medium text-foreground">
                    {detailsFile.visibility === 'public' ? t('files.public') : t('files.private')}
                  </p>
                </div>
              </div>
              {/* Assigned courses */}
              {detailsFileCourses.length > 0 && (
                <div>
                  <div className="flex items-center gap-1.5 text-xs text-muted-foreground mb-2">
                    <FolderPlus className="h-3.5 w-3.5" />
                    {t('files.assignedCourses')}
                  </div>
                  <div className="space-y-2">
                    {detailsFileCourses.map((course, idx) => (
                      <div key={idx} className="flex items-center justify-between rounded-lg bg-muted/30 p-2.5">
                        <span className="text-sm font-medium text-foreground">{course.name}</span>
                        <div className="flex items-center gap-2">
                          <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium ${
                            course.visibility === 'public'
                              ? 'bg-sky-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-sky-800 dark:text-foreground'
                              : 'bg-amber-50 dark:bg-white/10 text-amber-700 dark:text-foreground'
                          }`}>
                            {course.visibility === 'public' ? <Globe className="h-3 w-3" /> : <Lock className="h-3 w-3" />}
                            {course.visibility === 'public' ? t('files.public') : t('files.private')}
                          </span>
                          <span className="text-[10px] text-muted-foreground">{formatDate(course.assignedAt, locale)}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
              {/* Shared with users */}
              <div>
                <div className="flex items-center gap-1.5 text-xs text-muted-foreground mb-2">
                  <Users className="h-3.5 w-3.5" />
                  {t('files.sharedWithUsers')}
                </div>
                {detailsFileShares.length > 0 ? (
                  <div className="space-y-2">
                    {detailsFileShares.map((share) => (
                      <div key={share.id} className="flex items-center justify-between rounded-lg bg-muted/30 p-2.5">
                        <div className="flex items-center gap-2 min-w-0">
                          <UserAvatar name={share.shared_with_user?.name || t('common.user')} avatarUrl={share.shared_with_user?.avatar_url} size="xs" />
                          <span className="text-sm font-medium text-foreground truncate">{formatNameWithTitle(share.shared_with_user?.name || t('common.user'), share.shared_with_user?.role, share.shared_with_user?.title_id, share.shared_with_user?.gender, t)}</span>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <span className="inline-flex items-center rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                            {getPermissionLabel(share.permission)}
                          </span>
                          <span className="text-[10px] text-muted-foreground">{formatDate(share.created_at, locale)}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground/60">{t('files.noSharedUsers')}</p>
                )}
              </div>

              {/* Download button */}
              <button
                onClick={() => handleDownload(detailsFile)}
                className="flex items-center justify-center gap-2 w-full rounded-lg bg-sky-700 text-white px-4 py-2.5 text-sm font-medium hover:bg-sky-800 transition-colors dark:bg-sky-700 dark:text-white"
              >
                <Download className="h-4 w-4" />
                {t('files.downloadFile')}
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );

  // -------------------------------------------------------
  // Render: Share Modal
  // -------------------------------------------------------
  const renderShareModal = () => (
    <AnimatePresence>
      {shareModalOpen && sharingFileId && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, pointerEvents: 'none' as const }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4"
          onClick={closeShareModal}
        >
          <motion.div
            initial={{ scale: 0.95, opacity: 0, y: 10 }}
            animate={{ scale: 1, opacity: 1, y: 0 }}
            exit={{ scale: 0.95, opacity: 0, y: 10, pointerEvents: 'none' as const }}
            transition={{ type: 'spring', stiffness: 400, damping: 30 }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl border bg-background shadow-xl max-h-[85vh] flex flex-col"
            dir={direction}
          >
            {/* Modal header */}
            <div className="flex items-center justify-between border-b p-5 shrink-0 sticky top-0 z-10 bg-background">
              <h3 className="text-lg font-bold text-foreground flex items-center gap-2">
                <Share2 className="h-5 w-5 text-sky-700 dark:text-foreground" />
                {t('files.shareFile')}
              </h3>
              <button
                onClick={closeShareModal}
                className="touch-target flex items-center justify-center rounded-md text-muted-foreground hover:bg-muted transition-colors"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Modal body */}
            <div className="p-5 space-y-4 overflow-y-auto custom-scrollbar min-h-0">
              {/* File info */}
              {(() => {
                const file = files.find((f) => f.id === sharingFileId);
                if (!file) return null;
                return (
                  <div className="flex items-center gap-3 rounded-lg border bg-muted/30 p-3">
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-muted">
                      {getFileIcon(file.file_type)}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium text-foreground truncate">{getFileNameWithoutExt(file.file_name)}</p>
                      <p className="text-xs text-muted-foreground">{formatFileSize(file.file_size)}</p>
                    </div>
                  </div>
                );
              })()}

              {/* Permission selection */}
              <div>
                <label className="text-sm font-medium text-foreground mb-2 block">{t('files.sharePermission')}</label>
                <div className="flex items-center gap-2">
                  {(['view', 'edit', 'download'] as const).map((perm) => (
                    <button
                      key={perm}
                      onClick={() => setSelectedPermission(perm)}
                      className={`flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium transition-all ${
                        selectedPermission === perm
                          ? 'border-sky-600 bg-sky-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-sky-800 dark:text-foreground'
                          : 'border-border bg-background text-muted-foreground hover:bg-muted'
                      }`}
                    >
                      {getPermissionIcon(perm)}
                      {getPermissionLabel(perm)}
                    </button>
                  ))}
                </div>
              </div>

              {/* Search users */}
              <div>
                <label className="text-sm font-medium text-foreground mb-1.5 block">{t('files.searchUser')}</label>
                <div className="relative">
                  <Search className="absolute end-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                  <input
                    type="text"
                    value={shareSearchQuery}
                    onChange={(e) => handleSearchUsers(e.target.value)}
                    placeholder={t('files.searchUserPlaceholder')}
                    className="w-full rounded-lg border bg-background pe-10 ps-3 py-2.5 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-sky-600/30 focus:border-sky-600 transition-colors"
                    dir={direction}
                    disabled={searchingUsers}
                  />
                  {searchingUsers && (
                    <Loader2 className="absolute start-3 top-1/2 -translate-y-1/2 h-4 w-4 animate-spin text-sky-700 dark:text-foreground" />
                  )}
                </div>

                {/* Search results dropdown */}
                {shareSearchResults.length > 0 && (
                  <div className="mt-2 rounded-lg border bg-background shadow-lg max-h-40 overflow-y-auto custom-scrollbar">
                    {shareSearchResults.map((user) => (
                      <button
                        key={user.id}
                        onClick={() => addShareUser(user)}
                        className="flex items-center gap-2 w-full px-3 py-2 text-sm hover:bg-muted transition-colors text-end"
                      >
                        <UserAvatar name={user.name || t('common.user')} avatarUrl={user.avatar_url} size="xs" />
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-medium text-foreground truncate">{formatNameWithTitle(user.name, user.role, user.title_id, user.gender, t)}</p>
                          <p className="text-[10px] text-muted-foreground truncate">{user.email}</p>
                        </div>
                        <Badge variant="outline" className="text-[10px] shrink-0">
                          {user.role === 'superadmin' ? t('roles.superadmin') : user.role === 'teacher' ? t('roles.teacher') : user.role === 'student' ? t('roles.student') : user.role === 'admin' ? t('roles.admin') : user.role}
                        </Badge>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Divider */}
              <div className="relative">
                <div className="absolute inset-0 flex items-center">
                  <span className="w-full border-t" />
                </div>
                <div className="relative flex justify-center text-xs uppercase">
                  <span className="bg-background px-2 text-muted-foreground">{t('files.orShareByEmail')}</span>
                </div>
              </div>

              {/* Share by email */}
              <div className="space-y-3">
                <div>
                  <label className="text-sm font-medium text-foreground mb-1.5 block">{t('files.email')}</label>
                  <div className="relative">
                    <Mail className="absolute end-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                    <input
                      type="email"
                      value={shareByEmail}
                      onChange={(e) => setShareByEmail(e.target.value)}
                      placeholder={t('files.enterEmailPlaceholder')}
                      className="w-full rounded-lg border bg-background pe-10 ps-3 py-2.5 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-sky-600/30 focus:border-sky-600 transition-colors"
                      dir="ltr"
                      disabled={shareByEmailLoading}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && shareByEmail.trim()) {
                          handleShareByEmail();
                        }
                      }}
                    />
                  </div>
                </div>
                <div>
                  <label className="text-sm font-medium text-foreground mb-1.5 block">{t('files.emailSharePermission')}</label>
                  <div className="flex items-center gap-2">
                    {(['view', 'edit', 'download'] as const).map((perm) => (
                      <button
                        key={perm}
                        onClick={() => setShareByEmailPermission(perm)}
                        className={`flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium transition-all ${
                          shareByEmailPermission === perm
                            ? 'border-sky-600 bg-sky-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-sky-800 dark:text-foreground'
                            : 'border-border bg-background text-muted-foreground hover:bg-muted'
                        }`}
                      >
                        {getPermissionIcon(perm)}
                        {getPermissionLabel(perm)}
                      </button>
                    ))}
                  </div>
                </div>
                <button
                  onClick={handleShareByEmail}
                  disabled={shareByEmailLoading || !shareByEmail.trim()}
                  className="flex items-center justify-center gap-2 w-full rounded-lg bg-sky-700 text-white px-4 py-2.5 text-sm font-medium hover:bg-sky-800 transition-colors disabled:opacity-60 dark:bg-sky-700 dark:text-white"
                >
                  {shareByEmailLoading ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Mail className="h-4 w-4" />
                  )}
                  {t('files.shareByEmail')}
                </button>
              </div>

              {/* Selected users badges */}
              {selectedShareUsers.length > 0 && (
                <div>
                  <label className="text-sm font-medium text-foreground mb-1.5 block">{t('files.selectedUsers')}</label>
                  <div className="flex flex-wrap gap-2">
                    {selectedShareUsers.map((user) => (
                      <Badge
                        key={user.id}
                        variant="secondary"
                        className="flex items-center gap-1.5 py-1 px-2.5"
                      >
                        <span className="text-xs font-medium">{formatNameWithTitle(user.name, user.role, user.title_id, user.gender, t)}</span>
                        <button
                          onClick={() => removeShareUser(user.id)}
                          className="flex h-4 w-4 items-center justify-center rounded-full hover:bg-muted"
                        >
                          <X className="h-2.5 w-2.5" />
                        </button>
                      </Badge>
                    ))}
                  </div>
                  <button
                    onClick={handleShareWithSelected}
                    disabled={sharingUsers}
                    className="mt-3 flex items-center justify-center gap-2 w-full rounded-lg bg-sky-700 text-white px-4 py-2.5 text-sm font-medium hover:bg-sky-800 transition-colors disabled:opacity-60 dark:bg-sky-700 dark:text-white"
                  >
                    {sharingUsers ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Share2 className="h-4 w-4" />
                    )}
                    {t('files.shareWithCountUsers', { count: selectedShareUsers.length })}
                  </button>
                </div>
              )}

              {/* Already shared with list */}
              {loadingShares ? (
                <div className="flex items-center justify-center py-4">
                  <Loader2 className="h-5 w-5 animate-spin text-sky-700 dark:text-white" />
                </div>
              ) : fileShares.length > 0 ? (
                <div>
                  <label className="text-sm font-medium text-foreground mb-2 block">{t('files.sharedWith')}</label>
                  <div className="space-y-2 max-h-40 overflow-y-auto custom-scrollbar">
                    {fileShares.map((share) => (
                      <div
                        key={share.id}
                        className="flex items-center gap-2 rounded-lg border bg-muted/30 p-2.5"
                      >
                        <UserAvatar name={share.shared_with_user?.name || t('common.user')} avatarUrl={share.shared_with_user?.avatar_url} size="xs" />
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-medium text-foreground truncate">
                            {formatNameWithTitle(share.shared_with_user?.name || t('common.user'), share.shared_with_user?.role, share.shared_with_user?.title_id, share.shared_with_user?.gender, t)}
                          </p>
                          <p className="text-[10px] text-muted-foreground">
                            {getPermissionLabel(share.permission)}
                          </p>
                        </div>
                        <button
                          onClick={() => handleRemoveShare(share.id)}
                          disabled={removingShareId === share.id}
                          className="touch-target shrink-0 flex items-center justify-center rounded text-muted-foreground hover:bg-rose-50 dark:hover:bg-rose-900/20 hover:text-rose-500 dark:hover:text-rose-400 disabled:opacity-60"
                          title={t('files.removeShare')}
                        >
                          {removingShareId === share.id ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <UserMinus className="h-3.5 w-3.5" />
                          )}
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );

  // -------------------------------------------------------
  // Render: Assign to Course Modal
  // -------------------------------------------------------
  const renderAssignModal = () => (
    <AnimatePresence>
      {assignModalOpen && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, pointerEvents: 'none' as const }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4"
          onClick={() => { if (!assigning) setAssignModalOpen(false); }}
        >
          <motion.div
            initial={{ scale: 0.95, opacity: 0, y: 10 }}
            animate={{ scale: 1, opacity: 1, y: 0 }}
            exit={{ scale: 0.95, opacity: 0, y: 10, pointerEvents: 'none' as const }}
            transition={{ type: 'spring', stiffness: 400, damping: 30 }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-2xl border bg-background shadow-xl max-h-[85vh] flex flex-col overflow-hidden"
            dir={direction}
          >
            <div className="flex items-center justify-between border-b p-5 shrink-0 sticky top-0 z-10 bg-background">
              <h3 className="text-lg font-bold text-foreground flex items-center gap-2">
                <FolderPlus className="h-5 w-5 text-sky-700 dark:text-white" />
                {t('files.assignToCourse')}
              </h3>
              <button
                onClick={() => { if (!assigning) setAssignModalOpen(false); }}
                className="touch-target flex items-center justify-center rounded-md text-muted-foreground hover:bg-muted transition-colors"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-5 space-y-4 flex-1 overflow-y-auto min-h-0">
              {/* File info */}
              {bulkAssignMode ? (
                <div className="flex items-center gap-3 rounded-lg border bg-muted/30 p-3">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-sky-100 dark:bg-white/15">
                    <FolderPlus className="h-4 w-4 text-sky-700 dark:text-white" />
                  </div>
                  <p className="text-sm font-medium text-foreground">
                    {t('files.selectedFilesCount', { count: selectedFileIds.size })}
                  </p>
                </div>
              ) : (() => {
                const file = files.find((f) => f.id === assigningFileId);
                if (file) {
                  return (
                    <div className="flex items-center gap-3 rounded-lg border bg-muted/30 p-3">
                      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-muted">
                        {getFileIcon(file.file_type)}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-medium text-foreground truncate">{getFileNameWithoutExt(file.file_name)}</p>
                        <p className="text-xs text-muted-foreground">{formatFileSize(file.file_size)}</p>
                      </div>
                    </div>
                  );
                }
                return null;
              })()}

              {/* Course checkboxes */}
              <div>
                <label className="text-sm font-medium text-foreground mb-1.5 block">{t('files.selectCourses')}</label>
                {assignSubjects.length === 0 ? (
                  <p className="text-xs text-muted-foreground">{t('files.noCoursesAvailable')}</p>
                ) : (
                  <div className="space-y-2 max-h-40 overflow-y-auto custom-scrollbar rounded-lg border p-2">
                    {assignSubjects.map((s) => (
                      <label key={s.id} className="flex items-center gap-2 px-2 py-1.5 rounded-md hover:bg-muted cursor-pointer">
                        <input
                          type="checkbox"
                          checked={assignSubjectIds.has(s.id)}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            setAssignSubjectIds(prev => {
                              const next = new Set(prev);
                              if (checked) next.add(s.id); else next.delete(s.id);
                              return next;
                            });
                            if (checked) {
                              if (assignIsVideo) void loadAssignLessons(s.id);
                            } else {
                              setAssignLessons(prev => {
                                const next = { ...prev };
                                delete next[s.id];
                                return next;
                              });
                            }
                          }}
                          className="rounded border-gray-300 dark:border-border text-sky-700 dark:text-white focus:ring-sky-600 dark:focus:ring-sky-500"
                        />
                        <span className="text-sm text-foreground">{s.name}</span>
                      </label>
                    ))}
                  </div>
                )}
              </div>

              {/* A video needs a lesson per course: without it the videos tab cannot show it. */}
              {assignIsVideo && assignSubjectIds.size > 0 && (
                <div>
                  <label className="text-sm font-medium text-foreground mb-1.5 block">{t('files.selectLesson')}</label>
                  <div className="space-y-2">
                    {Array.from(assignSubjectIds).map((sid) => {
                      const course = assignSubjects.find((s) => s.id === sid);
                      const options = assignLessonOptions[sid] ?? [];
                      return (
                        <div key={sid} className="rounded-lg border p-2">
                          <p className="mb-1 text-xs text-muted-foreground">{course?.name}</p>
                          <select
                            value={assignLessons[sid] ?? ''}
                            onChange={(e) => setAssignLessons((prev) => ({ ...prev, [sid]: e.target.value }))}
                            className="w-full rounded-lg border bg-background px-3 py-2 text-sm"
                          >
                            <option value="">{t('files.selectLessonPlaceholder')}</option>
                            {options.map((lesson) => (
                              <option key={lesson.id} value={lesson.id}>{lesson.title}</option>
                            ))}
                          </select>
                          {options.length === 0 ? (
                            <p className="mt-1 text-[11px] text-amber-600 dark:text-amber-300">{t('files.noLessonsInCourse')}</p>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {role === 'student' && (
                <p className="text-xs text-amber-600 dark:text-white bg-amber-50 dark:bg-sky-700 rounded-lg p-2">
                  {t('files.fileWillBePublic')}
                </p>
              )}

              <button
                onClick={handleAssignToCourse}
                disabled={assigning || assignSubjectIds.size === 0 || !assignLessonsReady}
                className="flex items-center justify-center gap-2 w-full rounded-lg bg-sky-700 text-white px-4 py-2.5 text-sm font-medium hover:bg-sky-800 transition-colors disabled:opacity-60 dark:bg-sky-700 dark:text-white"
              >
                {assigning ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <FolderPlus className="h-4 w-4" />
                )}
                {t('files.assign')}
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );

  // -------------------------------------------------------
  // Render: Preview Modal
  // -------------------------------------------------------
  const renderPreviewModal = () => (
    <AnimatePresence>
      {previewFile && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, pointerEvents: 'none' as const }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4"
          onClick={() => setPreviewFile(null)}
        >
          <motion.div
            initial={{ scale: 0.95, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            exit={{ scale: 0.95, opacity: 0, pointerEvents: 'none' as const }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-4xl max-h-[90vh] rounded-2xl border bg-background shadow-xl overflow-hidden flex flex-col"
            dir={direction}
          >
            {/* Header */}
            <div className="flex items-center justify-between border-b p-4 shrink-0 sticky top-0 z-10 bg-background">
              <div className="min-w-0 flex-1">
                <h3 className="text-sm font-bold text-foreground truncate">{getFileNameWithoutExt(previewFile.file_name)}</h3>
                <div className="flex items-center gap-2 mt-1 text-xs text-muted-foreground">
                  <span>{formatFileSize(previewFile.file_size)}</span>
                  <span>•</span>
                  <span>{formatDate(previewFile.created_at, locale)}</span>
                </div>
                {/* Show shared by info for shared files */}
                {previewFile.shared_by_user && (
                  <div className="flex items-center gap-1.5 mt-1.5">
                    <UserAvatar name={previewFile.shared_by_user.name || t('common.user')} avatarUrl={previewFile.shared_by_user.avatar_url} size="xs" />
                    <span className="text-xs text-muted-foreground">
                      {t('files.sharedBy')} {formatNameWithTitle(previewFile.shared_by_user.name || t('common.user'), previewFile.shared_by_user.role, previewFile.shared_by_user.title_id, previewFile.shared_by_user.gender, t)}
                    </span>
                  </div>
                )}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  onClick={() => handleDownload(previewFile)}
                  className="touch-target flex items-center justify-center rounded-md text-muted-foreground hover:bg-muted transition-colors"
                  title={t('common.download')}
                >
                  <Download className="h-4 w-4" />
                </button>
                <button
                  onClick={() => setPreviewFile(null)}
                  className="touch-target flex items-center justify-center rounded-md text-muted-foreground hover:bg-muted transition-colors"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            {/* Preview content */}
            <div className="flex-1 overflow-auto min-h-0 bg-muted/20">
              {previewFile.file_type.toLowerCase().includes('image') ? (
                <div className="flex items-center justify-center p-4 min-h-[300px]">
                  <img loading="lazy" decoding="async"
                    src={fileServeUrl(previewFile.file_url)}
                    alt={previewFile.file_name}
                    className="max-w-full max-h-[70vh] object-contain rounded-lg"
                  />
                </div>
              ) : previewFile.file_type.toLowerCase().includes('pdf') ? (
                <iframe
                  src={fileServeUrl(previewFile.file_url)}
                  className="w-full h-[70vh] border-0"
                  title={previewFile.file_name}
                />
              ) : previewFile.file_type.toLowerCase().includes('video') ? (
                <div className="flex items-center justify-center p-4 min-h-[300px] bg-black/5">
                  <video
                    src={fileServeUrl(previewFile.file_url)}
                    controls
                    className="max-w-full max-h-[70vh] rounded-lg"
                  >
                    {t('files.videoNotSupported')}
                  </video>
                </div>
              ) : previewFile.file_type.toLowerCase().includes('audio') ? (
                <div className="flex items-center justify-center p-8 min-h-[200px]">
                  <div className="w-full max-w-md text-center space-y-4">
                    <FileAudio className="h-16 w-16 mx-auto text-sky-600 dark:text-white dark:text-white" />
                    <p className="text-sm font-medium text-foreground truncate">{getFileNameWithoutExt(previewFile.file_name)}</p>
                    <audio
                      src={fileServeUrl(previewFile.file_url)}
                      controls
                      className="w-full"
                    >
                      {t('files.audioNotSupported')}
                    </audio>
                  </div>
                </div>
              ) : (
                <div className="flex flex-col items-center justify-center p-8 min-h-[300px] space-y-3">
                  <File className="h-16 w-16 text-muted-foreground" />
                  <p className="text-sm text-muted-foreground">{t('files.toastCannotPreview')}</p>
                  <button
                    onClick={() => handleDownload(previewFile)}
                    className="flex items-center gap-2 rounded-lg bg-sky-700 px-4 py-2 text-sm font-medium text-white hover:bg-sky-800 transition-colors dark:bg-sky-700 dark:text-white"
                  >
                    <Download className="h-4 w-4" />
                    {t('files.downloadFile')}
                  </button>
                </div>
              )}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );

  // -------------------------------------------------------
  // Render: Bulk Share Modal
  // -------------------------------------------------------
  const renderBulkShareModal = () => (
    <AnimatePresence>
      {bulkShareModalOpen && selectedFileIds.size > 0 && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, pointerEvents: 'none' as const }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4"
          onClick={() => { if (!bulkShareLoading) setBulkShareModalOpen(false); }}
        >
          <motion.div
            initial={{ scale: 0.95, opacity: 0, y: 10 }}
            animate={{ scale: 1, opacity: 1, y: 0 }}
            exit={{ scale: 0.95, opacity: 0, y: 10, pointerEvents: 'none' as const }}
            transition={{ type: 'spring', stiffness: 400, damping: 30 }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl border bg-background shadow-xl max-h-[85vh] flex flex-col"
            dir={direction}
          >
            {/* Header */}
            <div className="flex items-center justify-between border-b p-5 shrink-0 sticky top-0 z-10 bg-background">
              <h3 className="text-lg font-bold text-foreground flex items-center gap-2">
                <Share2 className="h-5 w-5 text-sky-700 dark:text-white" />
                {t('files.bulkShare')}
              </h3>
              <button
                onClick={() => { if (!bulkShareLoading) setBulkShareModalOpen(false); }}
                className="touch-target flex items-center justify-center rounded-md text-muted-foreground hover:bg-muted transition-colors"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Body */}
            <div className="p-5 space-y-4 overflow-y-auto custom-scrollbar min-h-0">
              {/* Selected files info */}
              <div className="flex items-center gap-3 rounded-lg border bg-muted/30 p-3">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-sky-100 dark:bg-white/15">
                  <Users className="h-4 w-4 text-sky-700 dark:text-white" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-foreground">
                    {t('files.selectedFilesCount', { count: selectedFileIds.size })}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {t('files.shareableFilesCount', { count: selectedFileIds.size })}
                  </p>
                </div>
              </div>

              {/* Permission selection */}
              <div>
                <label className="text-sm font-medium text-foreground mb-2 block">{t('files.sharePermission')}</label>
                <div className="flex items-center gap-2">
                  {(['view', 'edit', 'download'] as const).map((perm) => (
                    <button
                      key={perm}
                      onClick={() => setBulkSharePermission(perm)}
                      className={`flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium transition-all ${
                        bulkSharePermission === perm
                          ? 'border-sky-600 bg-sky-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-sky-800 dark:text-foreground'
                          : 'border-border bg-background text-muted-foreground hover:bg-muted'
                      }`}
                    >
                      {getPermissionIcon(perm)}
                      {getPermissionLabel(perm)}
                    </button>
                  ))}
                </div>
              </div>

              {/* Search users */}
              <div>
                <label className="text-sm font-medium text-foreground mb-1.5 block">{t('files.searchUsers')}</label>
                <div className="relative">
                  <Search className="absolute end-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                  <input
                    type="text"
                    value={bulkShareSearchQuery}
                    onChange={(e) => handleBulkShareSearch(e.target.value)}
                    placeholder={t('files.searchUserPlaceholder')}
                    className="w-full rounded-lg border bg-background pe-10 ps-3 py-2.5 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-sky-600/30 focus:border-sky-600 transition-colors"
                    dir={direction}
                    disabled={bulkShareSearching}
                  />
                  {bulkShareSearching && (
                    <Loader2 className="absolute start-3 top-1/2 -translate-y-1/2 h-4 w-4 animate-spin text-sky-700 dark:text-foreground" />
                  )}
                </div>
                {/* Search results */}
                {bulkShareSearchResults.length > 0 && (
                  <div className="mt-2 rounded-lg border bg-background shadow-lg max-h-40 overflow-y-auto custom-scrollbar">
                    {bulkShareSearchResults.map((user) => (
                      <button
                        key={user.id}
                        onClick={() => addBulkShareUser(user)}
                        className="flex items-center gap-2 w-full px-3 py-2 text-sm hover:bg-muted transition-colors text-end"
                      >
                        <UserAvatar name={user.name || t('common.user')} avatarUrl={user.avatar_url} size="xs" />
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-medium text-foreground truncate">{formatNameWithTitle(user.name, user.role, user.title_id, user.gender, t)}</p>
                          <p className="text-[10px] text-muted-foreground truncate">{user.email}</p>
                        </div>
                        <Badge variant="outline" className="text-[10px] shrink-0">
                          {user.role === 'superadmin' ? t('roles.superadmin') : user.role === 'teacher' ? t('roles.teacher') : user.role === 'student' ? t('roles.student') : user.role === 'admin' ? t('roles.admin') : user.role}
                        </Badge>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Selected users badges */}
              {bulkShareSelectedUsers.length > 0 && (
                <div>
                  <label className="text-sm font-medium text-foreground mb-1.5 block">{t('files.selectedUsers')}</label>
                  <div className="flex flex-wrap gap-2">
                    {bulkShareSelectedUsers.map((user) => (
                      <Badge
                        key={user.id}
                        variant="secondary"
                        className="flex items-center gap-1.5 py-1 px-2.5"
                      >
                        <span className="text-xs font-medium">{formatNameWithTitle(user.name, user.role, user.title_id, user.gender, t)}</span>
                        <button
                          onClick={() => removeBulkShareUser(user.id)}
                          className="flex h-4 w-4 items-center justify-center rounded-full hover:bg-muted"
                        >
                          <X className="h-2.5 w-2.5" />
                        </button>
                      </Badge>
                    ))}
                  </div>
                </div>
              )}

              {/* Submit button for search-based sharing */}
              <button
                onClick={handleBulkShare}
                disabled={bulkShareLoading || bulkShareSelectedUsers.length === 0}
                className="flex items-center justify-center gap-2 w-full rounded-lg bg-sky-700 text-white px-4 py-2.5 text-sm font-medium hover:bg-sky-800 transition-colors disabled:opacity-60 dark:bg-sky-700 dark:text-white"
              >
                {bulkShareLoading ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Share2 className="h-4 w-4" />
                )}
                {t('files.bulkShareFilesWithUsers', { fileCount: selectedFileIds.size, userCount: bulkShareSelectedUsers.length })}
              </button>

              {/* Divider */}
              <div className="relative">
                <div className="absolute inset-0 flex items-center">
                  <span className="w-full border-t" />
                </div>
                <div className="relative flex justify-center text-xs uppercase">
                  <span className="bg-background px-2 text-muted-foreground">{t('files.orShareByEmail')}</span>
                </div>
              </div>

              {/* Bulk share by email */}
              <div className="space-y-3">
                <div>
                  <label className="text-sm font-medium text-foreground mb-1.5 block">{t('files.email')}</label>
                  <div className="relative">
                    <Mail className="absolute end-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                    <input
                      type="email"
                      value={bulkShareByEmail}
                      onChange={(e) => setBulkShareByEmail(e.target.value)}
                      placeholder={t('files.enterEmailPlaceholder')}
                      className="w-full rounded-lg border bg-background pe-10 ps-3 py-2.5 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-sky-600/30 focus:border-sky-600 transition-colors"
                      dir="ltr"
                      disabled={bulkShareByEmailLoading}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && bulkShareByEmail.trim()) {
                          handleBulkShareByEmail();
                        }
                      }}
                    />
                  </div>
                </div>
                <div>
                  <label className="text-sm font-medium text-foreground mb-1.5 block">{t('files.emailSharePermission')}</label>
                  <div className="flex items-center gap-2">
                    {(['view', 'edit', 'download'] as const).map((perm) => (
                      <button
                        key={perm}
                        onClick={() => setBulkShareByEmailPermission(perm)}
                        className={`flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium transition-all ${
                          bulkShareByEmailPermission === perm
                            ? 'border-sky-600 bg-sky-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-sky-800 dark:text-foreground'
                            : 'border-border bg-background text-muted-foreground hover:bg-muted'
                        }`}
                      >
                        {getPermissionIcon(perm)}
                        {getPermissionLabel(perm)}
                      </button>
                    ))}
                  </div>
                </div>
                <button
                  onClick={handleBulkShareByEmail}
                  disabled={bulkShareByEmailLoading || !bulkShareByEmail.trim()}
                  className="flex items-center justify-center gap-2 w-full rounded-lg bg-sky-700 text-white px-4 py-2.5 text-sm font-medium hover:bg-sky-800 transition-colors disabled:opacity-60 dark:bg-sky-700 dark:text-white"
                >
                  {bulkShareByEmailLoading ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Mail className="h-4 w-4" />
                  )}
                  {t('files.bulkShareByEmailAction', { count: selectedFileIds.size })}
                </button>
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );

  // -------------------------------------------------------
  // Render: Shared Recipients Modal (who else is this file shared with)
  // -------------------------------------------------------
  const renderRecipientsModal = () => (
    <AnimatePresence>
      {showRecipientsFile && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, pointerEvents: 'none' as const }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4"
          onClick={() => setShowRecipientsFile(null)}
        >
          <motion.div
            initial={{ scale: 0.95, opacity: 0, y: 10 }}
            animate={{ scale: 1, opacity: 1, y: 0 }}
            exit={{ scale: 0.95, opacity: 0, y: 10, pointerEvents: 'none' as const }}
            transition={{ type: 'spring', stiffness: 400, damping: 30 }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl border bg-background shadow-xl max-h-[85vh] flex flex-col"
            dir={direction}
          >
            {/* Header */}
            <div className="flex items-center justify-between border-b p-5 shrink-0 sticky top-0 z-10 bg-background">
              <h3 className="text-lg font-bold text-foreground flex items-center gap-2">
                <Users className="h-5 w-5 text-sky-700 dark:text-foreground" />
                {t('files.recipients')}
              </h3>
              <button
                onClick={() => setShowRecipientsFile(null)}
                className="touch-target flex items-center justify-center rounded-md text-muted-foreground hover:bg-muted transition-colors"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Body */}
            <div className="p-5 space-y-4 overflow-y-auto custom-scrollbar min-h-0">
              {/* File info */}
              <div className="flex items-center gap-3 rounded-lg border bg-muted/30 p-3">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-muted">
                  {getFileIcon(showRecipientsFile.file_type)}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-foreground truncate">{getFileNameWithoutExt(showRecipientsFile.file_name)}</p>
                  <p className="text-xs text-muted-foreground">{formatFileSize(showRecipientsFile.file_size)}</p>
                </div>
              </div>

              {/* Owner info */}
              {showRecipientsFile.shared_by_user && (
                <div>
                  <div className="flex items-center gap-1.5 text-xs text-muted-foreground mb-2">
                    <Share2 className="h-3.5 w-3.5" />
                    {t('files.fileOwner')}
                  </div>
                  <div className="flex items-center gap-2 rounded-lg border bg-muted/30 p-2.5">
                    <UserAvatar name={showRecipientsFile.shared_by_user.name || t('common.user')} avatarUrl={showRecipientsFile.shared_by_user.avatar_url} size="xs" />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium text-foreground truncate">
                        {formatNameWithTitle(showRecipientsFile.shared_by_user.name || t('common.user'), showRecipientsFile.shared_by_user.role, showRecipientsFile.shared_by_user.title_id, showRecipientsFile.shared_by_user.gender, t)}
                      </p>
                      <p className="text-[10px] text-muted-foreground">{t('files.owner')}</p>
                    </div>
                  </div>
                </div>
              )}

              {/* Other recipients */}
              <div>
                <div className="flex items-center gap-1.5 text-xs text-muted-foreground mb-2">
                  <Users className="h-3.5 w-3.5" />
                  {t('files.sharedWithPeople', { count: showRecipientsFile.total_recipients_count || (showRecipientsFile.other_recipients?.length || 0) + 1 })}
                </div>
                {showRecipientsFile.other_recipients && showRecipientsFile.other_recipients.length > 0 ? (
                  <div className="space-y-2 max-h-60 overflow-y-auto custom-scrollbar">
                    {showRecipientsFile.other_recipients.map((recipient) => (
                      <div key={recipient.id} className="flex items-center gap-2 rounded-lg border bg-muted/30 p-2.5">
                        <UserAvatar name={recipient.name || t('common.user')} avatarUrl={recipient.avatar_url} size="xs" />
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-medium text-foreground truncate">
                            {formatNameWithTitle(recipient.name || t('common.user'), recipient.role, recipient.title_id, recipient.gender, t)}
                          </p>
                          <p className="text-[10px] text-muted-foreground">
                            {getPermissionLabel(recipient.permission as 'view' | 'edit' | 'download')}
                          </p>
                        </div>
                        <span className="inline-flex items-center rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                          {getPermissionIcon(recipient.permission as 'view' | 'edit' | 'download')}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground/60">{t('files.soleRecipient')}</p>
                )}
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );



  // -------------------------------------------------------
  // Main Render
  // -------------------------------------------------------
  return (
    <div className="space-y-6" dir={direction}>
      {/* Tabs: My Files / Shared with me */}
      <div className="flex items-center gap-2">
        <button
          onClick={() => setActiveTab('my-files')}
          className={`rounded-full px-4 py-2 text-sm font-medium transition-all ${
            activeTab === 'my-files'
              ? 'bg-sky-700 text-white shadow-sm dark:bg-sky-700 dark:text-white'
              : 'bg-muted text-muted-foreground hover:bg-muted/80'
          }`}
        >
          {t('files.myFiles')}
        </button>
        <button
          onClick={() => setActiveTab('shared')}
          className={`rounded-full px-4 py-2 text-sm font-medium transition-all flex items-center gap-1.5 ${
            activeTab === 'shared'
              ? 'bg-sky-700 text-white shadow-sm dark:bg-sky-700 dark:text-white'
              : 'bg-muted text-muted-foreground hover:bg-muted/80'
          }`}
        >
          {t('files.sharedWithMe')}
          {sharedWithMe.length > 0 && (
            <span className={`inline-flex items-center justify-center rounded-full text-[10px] font-bold min-w-[18px] h-[18px] px-1 ${
              activeTab === 'shared'
                ? 'bg-white/20 dark:bg-muted/20 text-white'
                : 'bg-sky-100 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-sky-800 dark:text-foreground'
            }`}>
              {sharedWithMe.length}
            </span>
          )}
        </button>
      </div>

      {/* Tab content */}
      <AnimatePresence mode="wait">
        <motion.div
          key={activeTab}
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -8 }}
          transition={{ duration: 0.2 }}
        >
          {activeTab === 'my-files' ? renderMyFiles() : renderSharedWithMe()}
        </motion.div>
      </AnimatePresence>

      {/* Modals */}
      {renderUploadModal()}
      {renderDetailsModal()}
      {renderShareModal()}
      {renderAssignModal()}
      {renderPreviewModal()}
      {renderBulkShareModal()}
      {renderRecipientsModal()}

      {/* Create Folder Dialog */}
      <AlertDialog open={createFolderDialogOpen} onOpenChange={(open) => { if (!open) { setCreateFolderDialogOpen(false); setNewFolderName(''); } }}>
        <AlertDialogContent dir={direction}>
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2">
              <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-amber-100 dark:bg-white/15 dark:border dark:border-border">
                <FolderPlus className="h-5 w-5 text-amber-600 dark:text-foreground" />
              </div>
              {t('files.createFolder')}
            </AlertDialogTitle>
          </AlertDialogHeader>
          <div className="relative">
            <FolderIcon className="absolute start-3.5 top-1/2 -translate-y-1/2 h-5 w-5 text-amber-500 dark:text-foreground" />
            <Input
              type="text"
              value={newFolderName}
              onChange={(e) => setNewFolderName(e.target.value)}
              className="ps-10 h-12 text-base rounded-lg border-amber-200 dark:border-border focus-visible:ring-amber-400"
              placeholder={t('files.folderNamePlaceholder')}
              autoFocus
              onKeyDown={(e) => {
                if (e.key === 'Enter' && newFolderName.trim()) handleCreateFolder();
              }}
            />
          </div>
          <AlertDialogFooter className="flex-row gap-2 justify-end">
            <AlertDialogCancel onClick={() => { setNewFolderName(''); setCreateFolderDialogOpen(false); }}>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                handleCreateFolder();
              }}
              disabled={creatingFolder || !newFolderName.trim()}
              className="bg-amber-600 hover:bg-amber-700 text-white dark:bg-white/10 dark:border dark:border-border dark:text-foreground"
            >
              {creatingFolder ? <Loader2 className="h-4 w-4 animate-spin" /> : t('files.createFolder')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Rename Folder Dialog */}
      <AlertDialog open={!!renamingFolderId} onOpenChange={(open) => { if (!open) setRenamingFolderId(null); }}>
        <AlertDialogContent dir={direction}>
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2">
              <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-amber-100 dark:bg-white/15 dark:border dark:border-border">
                <Pencil className="h-5 w-5 text-amber-600 dark:text-foreground" />
              </div>
              {t('files.renameFolder')}
            </AlertDialogTitle>
          </AlertDialogHeader>
          <div className="relative">
            <FolderIcon className="absolute start-3.5 top-1/2 -translate-y-1/2 h-5 w-5 text-amber-500 dark:text-foreground" />
            <Input
              type="text"
              value={renameFolderValue}
              onChange={(e) => setRenameFolderValue(e.target.value)}
              className="ps-10 h-12 text-base rounded-lg border-amber-200 dark:border-border focus-visible:ring-amber-400"
              placeholder={t('files.folderNamePlaceholder')}
              autoFocus
              onKeyDown={(e) => {
                if (e.key === 'Enter' && renameFolderValue.trim() && renamingFolderId) handleRenameFolder(renamingFolderId);
              }}
            />
          </div>
          <AlertDialogFooter className="flex-row gap-2 justify-end">
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                if (renamingFolderId) handleRenameFolder(renamingFolderId);
              }}
              disabled={renamingFolder || !renameFolderValue.trim()}
            >
              {renamingFolder ? <Loader2 className="h-4 w-4 animate-spin" /> : t('common.save')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Delete Folder Confirmation Dialog */}
      <AlertDialog open={!!confirmDeleteFolderId} onOpenChange={(open) => { if (!open) setConfirmDeleteFolderId(null); }}>
        <AlertDialogContent dir={direction}>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('files.deleteFolder')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('files.deleteFolderConfirm')}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="flex-row gap-2 justify-end">
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                if (confirmDeleteFolderId) handleDeleteFolder(confirmDeleteFolderId);
              }}
              disabled={!!deletingFolderId}
              className="bg-rose-600 hover:bg-rose-700 text-white dark:bg-rose-500/20 dark:backdrop-blur-md dark:border dark:border-rose-500/30 dark:text-rose-300"
            >
              {deletingFolderId ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
              {t('common.delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Folder Picker Modal (for Move/Copy) */}
      <Dialog open={folderPickerOpen} onOpenChange={(open) => { if (!open && folderPickerProgress === null) { setFolderPickerOpen(false); setFolderPickerCurrentParentId(null); setFolderPickerFileIds([]); } }}>
        <DialogContent showCloseButton={false} dir={direction} className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <div className={`flex h-7 w-7 items-center justify-center rounded-lg ${folderPickerMode === 'move' ? 'bg-sky-100 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm' : 'bg-emerald-100 dark:bg-white/10'}`}>
                {folderPickerMode === 'move' ? <FolderIcon className="h-3.5 w-3.5 text-sky-600 dark:text-foreground" /> : <Copy className="h-3.5 w-3.5 text-emerald-600 dark:text-foreground" />}
              </div>
              {folderPickerMode === 'move'
                ? (folderPickerFileIds.length > 1 ? t('files.bulkMoveToFolder', { count: folderPickerFileIds.length }) : t('files.moveToFolder'))
                : (folderPickerFileIds.length > 1 ? t('files.bulkCopyToFolder', { count: folderPickerFileIds.length }) : t('files.copyToFolder'))
              }
            </DialogTitle>
          </DialogHeader>

          {/* Progress bar for move/copy operation */}
          {folderPickerProgress !== null && (
            <div className="space-y-1.5">
              <Progress value={folderPickerProgress} className={`h-2 ${folderPickerMode === 'move' ? '[&>div]:bg-sky-500' : '[&>div]:bg-emerald-500'}`} />
              <p className="text-xs text-muted-foreground text-center">
                {folderPickerProgress < 100
                  ? (folderPickerMode === 'move'
                      ? (folderPickerFileIds.length > 1 ? t('files.movingFiles', { count: folderPickerFileIds.length }) : t('files.movingFile'))
                      : (folderPickerFileIds.length > 1 ? t('files.copyingFiles', { count: folderPickerFileIds.length }) : t('files.copyingFile')))
                  : t('files.operationComplete')}
              </p>
            </div>
          )}

          {/* Breadcrumb inside modal */}
          <div className="flex items-center gap-1 text-xs px-1">
            <button
              onClick={() => setFolderPickerCurrentParentId(null)}
              className={`flex items-center gap-1 rounded px-1.5 py-0.5 transition-colors ${folderPickerCurrentParentId === null ? 'text-foreground font-medium bg-muted' : 'text-muted-foreground hover:text-foreground hover:bg-muted'}`}
            >
              <Home className="h-3 w-3" />
              {t('files.rootFolder')}
            </button>
            {(() => {
              // Build path from root to current parent
              const path: UserFolder[] = [];
              let current = folderPickerCurrentParentId;
              const visited = new Set<string>();
              while (current) {
                if (visited.has(current)) break;
                visited.add(current);
                const folder = folders.find(f => f.id === current);
                if (!folder) break;
                path.unshift(folder);
                current = folder.parent_folder_id;
              }
              return path.map((f) => (
                <span key={f.id} className="flex items-center gap-1">
                  <ChevronRight className={`h-3 w-3 text-muted-foreground/50 ${direction === 'rtl' ? 'rotate-180' : ''}`} />
                  <button
                    onClick={() => setFolderPickerCurrentParentId(f.id)}
                    className={`rounded px-1.5 py-0.5 transition-colors ${f.id === folderPickerCurrentParentId ? 'text-foreground font-medium bg-muted' : 'text-muted-foreground hover:text-foreground hover:bg-muted'}`}
                  >
                    {f.name}
                  </button>
                </span>
              ));
            })()}
          </div>

          <DialogScrollArea className="min-h-[200px] max-h-[400px]">
            {/* Root option — move/copy to root (no folder) */}
            {folderPickerCurrentParentId === null && folderPickerMode === 'move' && (() => {
              // Show root option if any of the selected files are currently in a folder
              return folderPickerFileIds.some(fid => files.find(f => f.id === fid)?.folder_id);
            })() && (
              <button
                onClick={() => {
                  if (folderPickerFileIds.length === 1) {
                    handleMoveFileToFolder(folderPickerFileIds[0], null);
                  } else {
                    handleBulkMoveToFolder(folderPickerFileIds, null);
                  }
                }}
                disabled={folderPickerProgress !== null}
                className="w-full flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm text-muted-foreground hover:bg-muted transition-colors disabled:opacity-50"
              >
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-muted">
                  <Home className="h-4 w-4" />
                </div>
                {t('files.moveToRoot')}
              </button>
            )}

            {/* Current folder option — select this folder as target */}
            {folderPickerCurrentParentId && (
              <button
                onClick={() => {
                  if (folderPickerFileIds.length === 1) {
                    if (folderPickerMode === 'move') {
                      handleMoveFileToFolder(folderPickerFileIds[0], folderPickerCurrentParentId);
                    } else {
                      handleCopyFileToFolder(folderPickerFileIds[0], folderPickerCurrentParentId);
                    }
                  } else {
                    if (folderPickerMode === 'move') {
                      handleBulkMoveToFolder(folderPickerFileIds, folderPickerCurrentParentId);
                    } else {
                      handleBulkCopyToFolder(folderPickerFileIds, folderPickerCurrentParentId);
                    }
                  }
                }}
                disabled={folderPickerProgress !== null}
                className="w-full flex items-center gap-3 rounded-lg border border-dashed border-amber-300 dark:border-border bg-amber-50/50 dark:bg-white/10 px-3 py-2.5 text-sm font-medium text-amber-700 dark:text-foreground hover:bg-amber-100 dark:hover:bg-amber-900/20 transition-colors mb-2 disabled:opacity-50"
              >
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-amber-100 dark:bg-white/15 dark:border dark:border-border">
                  <FolderIcon className="h-4 w-4 text-amber-600 dark:text-foreground" />
                </div>
                {folderPickerMode === 'move' ? t('files.moveHere') : t('files.copyHere')}
              </button>
            )}

            {/* Folder list at current level */}
            {getSubFolders(folderPickerCurrentParentId).length === 0 && files.filter(f => (f.folder_id ?? null) === folderPickerCurrentParentId).length === 0 ? (
              <div className="flex flex-col items-center justify-center py-8 text-muted-foreground">
                <FolderIcon className="h-8 w-8 mb-2 opacity-40" />
                <p className="text-xs">{t('files.noSubFolders')}</p>
              </div>
            ) : (
              <>
                {/* Sub-folders */}
                {getSubFolders(folderPickerCurrentParentId).map((folder) => {
                  const subFileCount = files.filter(f => f.folder_id === folder.id).length;
                  return (
                    <button
                      key={folder.id}
                      onClick={() => setFolderPickerCurrentParentId(folder.id)}
                      className="w-full flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm transition-colors hover:bg-muted cursor-pointer"
                    >
                      <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-amber-100 dark:bg-white/15 dark:border dark:border-border shrink-0">
                        <FolderIcon className="h-4 w-4 text-amber-600 dark:text-foreground" />
                      </div>
                      <span className="truncate flex-1 text-start">{folder.name}</span>
                      {subFileCount > 0 && (
                        <span className="text-[10px] text-muted-foreground shrink-0">{t('files.folderFileCount', { count: subFileCount })}</span>
                      )}
                      <ChevronRight className={`h-4 w-4 text-muted-foreground shrink-0 ${direction === 'rtl' ? 'rotate-180' : ''}`} />
                    </button>
                  );
                })}
                {/* Files inside current folder */}
                {(() => {
                  const folderFiles = files.filter(f => (f.folder_id ?? null) === folderPickerCurrentParentId && !folderPickerFileIds.includes(f.id));
                  if (folderFiles.length === 0) return null;
                  return (
                    <>
                      <div className="flex items-center gap-2 px-1 pt-2 pb-1">
                        <div className="h-px flex-1 bg-border" />
                        <span className="text-[10px] text-muted-foreground font-medium uppercase tracking-wider">{t('files.existingFiles')}</span>
                        <div className="h-px flex-1 bg-border" />
                      </div>
                      {folderFiles.map((file) => (
                        <div
                          key={file.id}
                          className="flex items-center gap-3 rounded-lg px-3 py-2 text-sm"
                        >
                          <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-muted shrink-0">
                            {getFileIcon(file.file_type)}
                          </div>
                          <span className="truncate flex-1 text-start text-muted-foreground">{file.file_name}</span>
                          <span className="text-[10px] text-muted-foreground shrink-0">{formatFileSize(file.file_size)}</span>
                        </div>
                      ))}
                    </>
                  );
                })()}
              </>
            )}
          </DialogScrollArea>

          {/* Quick create folder */}
          <div className="flex items-center gap-2 border-t pt-3">
            <div className="relative flex-1">
              <FolderIcon className="absolute start-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
              <Input
                type="text"
                value={newFolderName}
                onChange={(e) => setNewFolderName(e.target.value)}
                className="ps-8 h-8 text-xs"
                placeholder={t('files.folderNamePlaceholder')}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && newFolderName.trim()) {
                    handleCreateFolder(folderPickerCurrentParentId);
                  }
                }}
              />
            </div>
            <button
              onClick={() => { if (newFolderName.trim()) handleCreateFolder(folderPickerCurrentParentId); }}
              disabled={creatingFolder || !newFolderName.trim()}
              className="flex items-center gap-1 rounded-md bg-amber-600 hover:bg-amber-700 text-white px-3 h-8 text-xs font-medium disabled:opacity-50 transition-colors shrink-0 dark:bg-white/10 dark:border dark:border-border dark:text-foreground"
            >
              {creatingFolder ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FolderPlus className="h-3.5 w-3.5" />}
              {t('files.createFolder')}
            </button>
          </div>

          <DialogFooter>
            <button
              onClick={() => { setFolderPickerOpen(false); setFolderPickerCurrentParentId(null); setNewFolderName(''); setFolderPickerFileIds([]); }}
              className="rounded-md px-3 py-1.5 text-sm text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
            >
              {t('common.cancel')}
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* File upload progress is now shown globally via FileUploadIndicator in layout.tsx */}
    </div>
  );
}

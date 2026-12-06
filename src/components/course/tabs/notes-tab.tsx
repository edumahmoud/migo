'use client';

import { useState, useEffect, useCallback, useMemo } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  StickyNote,
  Plus,
  X,
  Loader2,
  Trash2,
  Edit3,
  Globe,
  Lock,
  Eye,
  BookOpen,
  Send,
  Megaphone,
  Clock,
  User,
  Pin,
} from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { formatNameWithTitle } from '@/components/shared/user-avatar';
import type { UserProfile, Subject, Lecture, LectureNote, LectureNoteWithAuthor } from '@/lib/types';
import { useTranslations } from '@/i18n/use-translations';
import DraggableStickyNote from './draggable-sticky-note';
import MascotLoader from '@/components/shared/mascot-loader';

// -------------------------------------------------------
// Props
// -------------------------------------------------------
interface NotesTabProps {
  profile: UserProfile;
  role: 'teacher' | 'student';
  subjectId: string;
  subject: Subject;
  teacherName: string;
}

// -------------------------------------------------------
// Animation variants
// -------------------------------------------------------
const containerVariants = {
  hidden: { opacity: 0 },
  visible: {
    opacity: 1,
    transition: { staggerChildren: 0.08 },
  },
};

const itemVariants = {
  hidden: { opacity: 0, y: 16 },
  visible: { opacity: 1, y: 0, transition: { duration: 0.35, ease: 'easeOut' as const } },
};

// -------------------------------------------------------
// Special lecture ID prefix for general (non-lecture) notes
// -------------------------------------------------------
const GENERAL_NOTES_LECTURE_PREFIX = '__general__';

// -------------------------------------------------------
// Main Component
// -------------------------------------------------------
export default function NotesTab({ profile, role, subjectId, teacherName }: NotesTabProps) {
  const { t, direction } = useTranslations('course');
  const { t: tc } = useTranslations('common');
  // ─── Data state ───
  const [lectures, setLectures] = useState<Lecture[]>([]);
  const [allNotes, setAllNotes] = useState<LectureNoteWithAuthor[]>([]);
  const [loading, setLoading] = useState(true);

  // ─── Note creation ───
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [noteContent, setNoteContent] = useState('');
  const [noteVisibility, setNoteVisibility] = useState<'public' | 'private' | 'sticky'>('public');
  const [noteLectureId, setNoteLectureId] = useState<string>('');
  const [savingNote, setSavingNote] = useState(false);
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [deletingNoteId, setDeletingNoteId] = useState<string | null>(null);

  // ─── Note viewers state ───
  const [noteViewers, setNoteViewers] = useState<{ user_name: string; viewed_at: string }[]>([]);
  const [viewersModalOpen, setViewersModalOpen] = useState(false);

  // ─── Recorded view notes ───
  const [recordedViewNotes, setRecordedViewNotes] = useState<Set<string>>(new Set());

  // ─── General notes lecture ID ───
  const [generalLectureId, setGeneralLectureId] = useState<string | null>(null);

  // ─── Sticky notes state ───
  const [hiddenStickyIds, setHiddenStickyIds] = useState<Set<string>>(new Set());

  // -------------------------------------------------------
  // Helper: format relative date
  // -------------------------------------------------------
  const formatDateRelative = useCallback((dateStr: string): string => {
    try {
      const date = new Date(dateStr);
      const now = new Date();
      const diffMs = now.getTime() - date.getTime();
      const diffMins = Math.floor(diffMs / 60000);
      const diffHours = Math.floor(diffMs / 3600000);
      const diffDays = Math.floor(diffMs / 86400000);

      if (diffMins < 1) return tc('justNow');
      if (diffMins < 60) return tc('minutesAgo', { count: diffMins });
      if (diffHours < 24) return tc('hoursAgo', { count: diffHours });
      if (diffDays < 7) return tc('daysAgo', { count: diffDays });

      return date.toLocaleDateString(direction === 'rtl' ? 'ar-SA' : 'en-US', {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
      });
    } catch {
      return dateStr;
    }
  }, [tc, direction]);

  const formatFullDate = useCallback((dateStr: string): string => {
    try {
      return new Date(dateStr).toLocaleDateString(direction === 'rtl' ? 'ar-SA' : 'en-US', {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
    } catch {
      return dateStr;
    }
  }, [direction]);

  // -------------------------------------------------------
  // Lecture map for display
  // -------------------------------------------------------
  const lectureMap = useMemo(() => {
    const map = new Map<string, string>();
    lectures.forEach((l) => map.set(l.id, l.title));
    return map;
  }, [lectures]);

  // -------------------------------------------------------
  // Filter notes: only show non-file notes
  // -------------------------------------------------------
  const visibleNotes = useMemo(() => {
    return allNotes.filter((n) => !n.content.startsWith('[FILE'));
  }, [allNotes]);

  // Separate general notes (no lecture or general lecture) from lecture-specific notes
  const generalNotes = useMemo(() => {
    return visibleNotes.filter((n) => !n.lecture_id || n.lecture_id === generalLectureId);
  }, [visibleNotes, generalLectureId]);

  const lectureNotes = useMemo(() => {
    return visibleNotes.filter((n) => n.lecture_id && n.lecture_id !== generalLectureId);
  }, [visibleNotes, generalLectureId]);

  // Sticky notes: notes with visibility='sticky' OR from sticky_notes table
  const stickyNotes = useMemo(() => {
    return visibleNotes.filter((n) => n.visibility === 'sticky' && !hiddenStickyIds.has(n.id));
  }, [visibleNotes, hiddenStickyIds]);

  // Expose sticky notes for course-page.tsx to render across tabs
  // (also return hiddenStickyIds management for course-level rendering)

  // -------------------------------------------------------
  // Fetch lectures
  // -------------------------------------------------------
  const fetchLectures = useCallback(async () => {
    try {
      const { data, error } = await supabase
        .from('lectures')
        .select('*')
        .eq('subject_id', subjectId)
        .order('lecture_date', { ascending: false, nullsFirst: false });
      if (error) console.error('Error fetching lectures:', error);
      else {
        const lecturesList = (data as Lecture[]) || [];
        setLectures(lecturesList);

        // Check if general notes lecture exists
        const general = lecturesList.find((l) => l.title === GENERAL_NOTES_LECTURE_PREFIX);
        if (general) {
          setGeneralLectureId(general.id);
        }
      }
    } catch (err) {
      console.error('Fetch lectures error:', err);
    }
  }, [subjectId]);

  // -------------------------------------------------------
  // Fetch ALL notes for the subject
  // -------------------------------------------------------
  const fetchAllNotes = useCallback(async () => {
    setLoading(true);
    try {
      // Get all lecture IDs for this subject
      const { data: lecturesData, error: lecturesError } = await supabase
        .from('lectures')
        .select('id')
        .eq('subject_id', subjectId);

      if (lecturesError || !lecturesData || lecturesData.length === 0) {
        setAllNotes([]);
        return;
      }

      const lectureIds = lecturesData.map((l: { id: string }) => l.id);

      let notesQuery = supabase
        .from('lecture_notes')
        .select('*')
        .in('lecture_id', lectureIds)
        .order('created_at', { ascending: false });

      if (role === 'student') {
        notesQuery = notesQuery.or(`user_id.eq.${profile.id},visibility.eq.public,visibility.eq.sticky`);
      }

      const { data, error } = await notesQuery;
      if (error) {
        console.error('Error fetching notes:', error);
        setAllNotes([]);
        return;
      }

      const notesList = (data as LectureNote[]) || [];

      // Fetch author names
      if (notesList.length > 0) {
        const authorIds = [...new Set(notesList.map((n) => n.user_id))];
        const { data: authors } = await supabase
          .from('users_public')
          .select('id, name, title_id, gender, role')
          .in('id', authorIds);
        const authorMap = new Map((authors || []).map((a: { id: string; name: string; title_id?: string | null; gender?: string | null; role?: string | null }) => [a.id, a]));

        setAllNotes(notesList.map((n) => {
          const author = authorMap.get(n.user_id);
          return {
            ...n,
            author_name: author ? formatNameWithTitle(author.name, author.role, author.title_id, author.gender, t) : tc('defaultUser'),
          };
        }));
      } else {
        setAllNotes([]);
      }
    } catch (err) {
      console.error('Fetch notes error:', err);
      setAllNotes([]);
    } finally {
      setLoading(false);
    }
  }, [subjectId, role, profile.id, t, tc]);

  useEffect(() => {
    fetchLectures();
    fetchAllNotes();
  }, [fetchLectures, fetchAllNotes]);

  // -------------------------------------------------------
  // Real-time for notes
  // -------------------------------------------------------
  useEffect(() => {
    const channel = supabase
      .channel(`subject-notes-${subjectId}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'lecture_notes' },
        () => { fetchAllNotes(); }
      )
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [subjectId, fetchAllNotes]);

  // -------------------------------------------------------
  // Ensure general notes lecture exists
  // -------------------------------------------------------
  const ensureGeneralLecture = async (): Promise<string | null> => {
    if (generalLectureId) return generalLectureId;

    try {
      const { data, error } = await supabase
        .from('lectures')
        .insert({
          subject_id: subjectId,
          title: GENERAL_NOTES_LECTURE_PREFIX,
          description: '',
        })
        .select('id')
        .single();

      if (error) {
        // Maybe it was created by another process, try to fetch it
        const { data: existing } = await supabase
          .from('lectures')
          .select('id')
          .eq('subject_id', subjectId)
          .eq('title', GENERAL_NOTES_LECTURE_PREFIX)
          .single();
        if (existing) {
          const id = (existing as { id: string }).id;
          setGeneralLectureId(id);
          return id;
        }
        console.error('Error creating general lecture:', error);
        return null;
      }

      const id = (data as { id: string }).id;
      setGeneralLectureId(id);
      fetchLectures();
      return id;
    } catch (err) {
      console.error('Ensure general lecture error:', err);
      return null;
    }
  };

  // -------------------------------------------------------
  // Save note
  // -------------------------------------------------------
  const handleSaveNote = async () => {
    const content = noteContent.trim();
    if (!content) { toast.error(t('noteContentRequired')); return; }

    setSavingNote(true);
    try {
      if (editingNoteId) {
        const { error } = await supabase
          .from('lecture_notes')
          .update({ content, visibility: noteVisibility, updated_at: new Date().toISOString() })
          .eq('id', editingNoteId);
        if (error) toast.error(t('noteUpdateFailed'));
        else {
          toast.success(t('noteUpdated'));
          setEditingNoteId(null);
          // Un-hide sticky if re-editing
          if (noteVisibility === 'sticky') {
            setHiddenStickyIds((prev) => { const next = new Set(prev); next.delete(editingNoteId); return next; });
          }
        }
      } else {
        // If visibility is 'sticky', create via API (uses service role key, bypasses RLS)
        if (noteVisibility === 'sticky') {
          try {
            const { getCachedAuthHeaders } = await import('@/lib/client-auth');
            const authHeaders = await getCachedAuthHeaders();
            const res = await fetch('/api/sticky-notes', {
              method: 'POST',
              headers: authHeaders,
              body: JSON.stringify({
                content,
                color: 'amber',
                subject_id: subjectId,
              }),
            });
            const data = await res.json();
            if (!res.ok || data.error) {
              console.error('Error creating sticky note:', data.error);
              toast.error(t('noteCreateFailed'));
            } else {
              toast.success(t('stickyNote'));
              // Send notification
              try {
                const preview = content.length > 50 ? content.substring(0, 50) + '...' : content;
                await fetch('/api/notify', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json', ...authHeaders },
                  body: JSON.stringify({
                    action: 'public_note_created',
                    subjectId,
                    notePreview: preview,
                    teacherName: profile.name,
                  }),
                });
              } catch { /* notification failure is non-critical */ }
            }
          } catch (err) {
            console.error('Create sticky note error:', err);
            toast.error(t('noteCreateFailed'));
          }
        } else {
          // Regular note: create in lecture_notes table
          // Determine lecture_id
          let lectureId = noteLectureId;

          // If no lecture selected, use general notes lecture
          if (!lectureId) {
            const genId = await ensureGeneralLecture();
            if (!genId) {
              toast.error(t('noteCreateFailed'));
              setSavingNote(false);
              return;
            }
            lectureId = genId;
          }

          const { error } = await supabase.from('lecture_notes').insert({
            lecture_id: lectureId,
            user_id: profile.id,
            content,
            visibility: noteVisibility,
          });
          if (error) toast.error(t('noteCreateFailed'));
          else {
            const visLabel = noteVisibility === 'public' ? t('publicNotePublished') : t('privateNoteSaved');
            toast.success(visLabel);
            // Send notification to all students for public notes
            if (noteVisibility === 'public' && !editingNoteId) {
              try {
                const preview = content.length > 50 ? content.substring(0, 50) + '...' : content;
                const { getCachedAuthHeaders } = await import('@/lib/client-auth');
                const authHeaders = await getCachedAuthHeaders();
                await fetch('/api/notify', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json', ...authHeaders },
                  body: JSON.stringify({
                    action: 'public_note_created',
                    subjectId,
                    notePreview: preview,
                    teacherName: profile.name,
                  }),
                });
              } catch { /* notification failure is non-critical */ }
            }
          }
        }
      }
      setNoteContent('');
      setNoteVisibility('public');
      setNoteLectureId('');
      setShowCreateForm(false);
      fetchAllNotes();
      // Make new sticky note visible (un-hide if was hidden)
      if (noteVisibility === 'sticky') {
        // The new note will be fetched and shown automatically
      }
    } catch {
      toast.error(tc('unexpectedError'));
    } finally {
      setSavingNote(false);
    }
  };

  // -------------------------------------------------------
  // Delete note
  // -------------------------------------------------------
  const handleDeleteNote = async (noteId: string) => {
    // Optimistic: remove from local state immediately
    const previousNotes = allNotes;
    setAllNotes(prev => prev.filter(n => n.id !== noteId));
    setDeletingNoteId(noteId);
    try {
      const { error } = await supabase.from('lecture_notes').delete().eq('id', noteId);
      if (error) {
        toast.error(t('noteDeleteFailed'));
        setAllNotes(previousNotes); // Revert on failure
      } else {
        toast.success(t('noteDeleted'));
      }
    } catch {
      toast.error(tc('unexpectedError'));
      setAllNotes(previousNotes); // Revert on failure
    } finally {
      setDeletingNoteId(null);
    }
  };

  // -------------------------------------------------------
  // Edit note
  // -------------------------------------------------------
  const handleEditNote = (note: LectureNoteWithAuthor) => {
    setEditingNoteId(note.id);
    setNoteContent(note.content);
    setNoteVisibility(note.visibility);
    setNoteLectureId(note.lecture_id !== generalLectureId ? note.lecture_id : '');
    setShowCreateForm(true);
  };

  // -------------------------------------------------------
  // Cancel edit/create
  // -------------------------------------------------------
  const handleCancelForm = () => {
    setEditingNoteId(null);
    setNoteContent('');
    setNoteVisibility('public');
    setNoteLectureId('');
    setShowCreateForm(false);
  };

  // -------------------------------------------------------
  // Handle sticky note close (hide)
  // -------------------------------------------------------
  const handleStickyClose = (noteId: string) => {
    setHiddenStickyIds((prev) => new Set(prev).add(noteId));
  };

  // -------------------------------------------------------
  // Record note view
  // -------------------------------------------------------
  const handleRecordNoteView = async (noteId: string) => {
    if (recordedViewNotes.has(noteId)) return;
    try {
      await supabase.from('note_views').insert({ note_id: noteId, user_id: profile.id });
      setRecordedViewNotes((prev) => new Set(prev).add(noteId));
    } catch { /* silently fail */ }
  };

  // -------------------------------------------------------
  // Fetch note viewers (teacher)
  // -------------------------------------------------------
  const handleFetchViewers = async (noteId: string) => {
    try {
      const { data, error } = await supabase
        .from('note_views')
        .select('user_id, viewed_at')
        .eq('note_id', noteId)
        .order('viewed_at', { ascending: false });

      if (error || !data || data.length === 0) {
        setNoteViewers([]);
      } else {
        const userIds = data.map((v) => v.user_id);
        const { data: users } = await supabase
          .from('users_public')
          .select('id, name')
          .in('id', userIds);
        const userMap = new Map((users || []).map((u: { id: string; name: string }) => [u.id, u.name]));
        const viewers = data.map((v) => ({
          user_name: userMap.get(v.user_id) || tc('defaultUser'),
          viewed_at: v.viewed_at,
        }));
        setNoteViewers(viewers);
      }
      setViewersModalOpen(true);
    } catch {
      setNoteViewers([]);
      setViewersModalOpen(true);
    }
  };

  // -------------------------------------------------------
  // Render a note card
  // -------------------------------------------------------
  const renderNoteCard = (note: LectureNoteWithAuthor, isGeneral: boolean) => {
    const lectureTitle = lectureMap.get(note.lecture_id);
    const isOwn = note.user_id === profile.id;
    const canEdit = isOwn || role === 'teacher';

    return (
      <motion.div
        key={note.id}
        variants={itemVariants}
        exit={{ opacity: 0, scale: 0.95, y: 10 }}
        layout
        className={`rounded-xl border bg-card shadow-sm hover:shadow-md transition-all overflow-hidden ${
          note.visibility === 'sticky'
            ? 'border-amber-300/80 dark:border-amber-500/30'
            : note.visibility === 'public' && isGeneral
              ? 'border-sky-200/60'
              : note.visibility === 'public'
                ? 'border-amber-200/60'
                : 'border-muted'
        }`}
        onClick={() => {
          if (role === 'student' && (note.visibility === 'public' || note.visibility === 'sticky')) {
            handleRecordNoteView(note.id);
          }
        }}
      >
        {/* Top bar for public general notes */}
        {note.visibility === 'public' && isGeneral && (
          <div className="h-1 bg-sky-600 dark:bg-white/10 dark:border dark:border-border" />
        )}
        {/* Top bar for sticky notes */}
        {note.visibility === 'sticky' && (
          <div className="h-1 bg-amber-400 dark:bg-amber-500/15 dark:bg-white/10 dark:border dark:border-border" />
        )}

        <div className="p-4">
          {/* Header row */}
          <div className="flex items-start justify-between gap-2 mb-2">
            <div className="flex items-center gap-2 flex-wrap">
              {/* Visibility badge */}
              {note.visibility === 'sticky' ? (
                <Badge
                  variant="outline"
                  className="text-[10px] border-amber-300 dark:border-amber-500/30 bg-amber-50 dark:bg-amber-500/15 text-amber-700 dark:text-foreground"
                >
                  <Pin className="h-2.5 w-2.5 me-1" />
                  {t('stickyNote')}
                </Badge>
              ) : note.visibility === 'public' ? (
                <Badge
                  variant="outline"
                  className="text-[10px] border-sky-300 dark:border-border bg-sky-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-sky-800 dark:text-foreground"
                >
                  <Globe className="h-2.5 w-2.5 me-1" />
                  {isGeneral ? t('announcement') : t('publicNote')}
                </Badge>
              ) : (
                <Badge
                  variant="outline"
                  className="text-[10px] border-amber-300 dark:border-amber-500/30 bg-amber-50 dark:bg-amber-500/15 text-amber-700 dark:text-foreground"
                >
                  <Lock className="h-2.5 w-2.5 me-1" />
                  {t('draft')}
                </Badge>
              )}
              {/* Lecture badge for lecture-specific notes */}
              {!isGeneral && lectureTitle && (
                <Badge
                  variant="outline"
                  className="text-[10px] border-muted bg-muted/50 text-muted-foreground"
                >
                  <BookOpen className="h-2.5 w-2.5 me-1" />
                  {lectureTitle}
                </Badge>
              )}
            </div>
            {/* Actions */}
            <div className="flex items-center gap-0.5 shrink-0">
              {role === 'teacher' && (note.visibility === 'public' || note.visibility === 'sticky') && (
                <button
                  onClick={(e) => { e.stopPropagation(); handleFetchViewers(note.id); }}
                  className="touch-target flex items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
                  title={t('viewViewsTooltip')}
                >
                  <Eye className="h-3.5 w-3.5" />
                </button>
              )}
              {canEdit && (
                <>
                  <button
                    onClick={(e) => { e.stopPropagation(); handleEditNote(note); }}
                    className="touch-target flex items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
                    title={t('editNoteTooltip')}
                  >
                    <Edit3 className="h-3.5 w-3.5" />
                  </button>
                  <button
                    onClick={(e) => { e.stopPropagation(); handleDeleteNote(note.id); }}
                    disabled={deletingNoteId === note.id}
                    className="touch-target flex items-center justify-center rounded-md text-muted-foreground hover:bg-rose-50 hover:text-rose-600 transition-colors dark:hover:bg-rose-500/15 dark:hover:text-rose-300"
                    title={t('deleteNoteTooltip')}
                  >
                    {deletingNoteId === note.id ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Trash2 className="h-3.5 w-3.5" />
                    )}
                  </button>
                </>
              )}
            </div>
          </div>

          {/* Note content */}
          <p className="text-sm text-foreground whitespace-pre-wrap leading-relaxed">{note.content}</p>

          {/* Footer */}
          <div className="flex items-center justify-between mt-3 pt-2 border-t border-muted/50">
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <User className="h-3 w-3" />
              <span>{note.author_name || (role === 'teacher' ? tc('defaultUser') : teacherName)}</span>
            </div>
            <div className="flex items-center gap-1 text-xs text-muted-foreground" title={formatFullDate(note.created_at)}>
              <Clock className="h-3 w-3" />
              <span>{formatDateRelative(note.created_at)}</span>
            </div>
          </div>
        </div>
      </motion.div>
    );
  };

  // -------------------------------------------------------
  // Render
  // -------------------------------------------------------
  return (
    <motion.div variants={containerVariants} initial="hidden" animate="visible" className="space-y-5">
      {/* Header */}
      <motion.div variants={itemVariants} className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h3 className="text-xl font-bold text-foreground">{t('tabNotes')}</h3>
          <p className="text-muted-foreground text-sm mt-1">{t('noteCount', { count: visibleNotes.length })}</p>
        </div>
        {role === 'teacher' && (
          <button
            onClick={() => { setShowCreateForm(true); setEditingNoteId(null); setNoteContent(''); setNoteVisibility('public'); setNoteLectureId(''); }}
            className="flex items-center gap-2 rounded-xl bg-sky-700 px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition-all hover:bg-sky-800 active:scale-[0.97] dark:bg-white/10 dark:border dark:border-border dark:text-foreground"
          >
            <Plus className="h-4 w-4" />
            {t('newNote')}
          </button>
        )}
      </motion.div>

      {/* Create/Edit Note Form */}
      <AnimatePresence>
        {showCreateForm && role === 'teacher' && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.25 }}
            className="overflow-hidden"
          >
            <div className="rounded-xl border-2 border-sky-200 dark:border-border bg-sky-50/30 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h4 className="text-sm font-bold text-foreground flex items-center gap-2">
                  <StickyNote className="h-4 w-4 text-sky-700 dark:text-foreground" />
                  {editingNoteId ? t('editNoteTitle') : t('writeNewNote')}
                </h4>
                <button
                  onClick={handleCancelForm}
                  className="touch-target flex items-center justify-center rounded-md text-muted-foreground hover:bg-muted transition-colors"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {/* Visibility toggle */}
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-xs text-muted-foreground me-1">{t('visibility')}:</span>
                <button
                  onClick={() => setNoteVisibility('public')}
                  className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-all ${
                    noteVisibility === 'public'
                      ? 'bg-sky-100 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-sky-800 dark:text-foreground border border-sky-200 dark:border-border'
                      : 'text-muted-foreground hover:bg-muted border border-transparent'
                  }`}
                >
                  <Megaphone className="h-3.5 w-3.5" />
                  {t('publicToAllStudents')}
                </button>
                <button
                  onClick={() => setNoteVisibility('sticky')}
                  className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-all ${
                    noteVisibility === 'sticky'
                      ? 'bg-amber-100 dark:bg-amber-500/15 text-amber-800 dark:text-foreground border border-amber-300 dark:border-amber-500/30'
                      : 'text-muted-foreground hover:bg-muted border border-transparent'
                  }`}
                >
                  <Pin className="h-3.5 w-3.5" />
                  {t('showAsSticky')}
                </button>
                <button
                  onClick={() => setNoteVisibility('private')}
                  className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-all ${
                    noteVisibility === 'private'
                      ? 'bg-amber-100 dark:bg-amber-500/15 text-amber-700 dark:text-foreground border border-amber-200 dark:border-amber-500/30'
                      : 'text-muted-foreground hover:bg-muted border border-transparent'
                  }`}
                >
                  <Lock className="h-3.5 w-3.5" />
                  {t('privateDraft')}
                </button>
              </div>
              {/* Sticky note description */}
              {noteVisibility === 'sticky' && (
                <p className="text-[11px] text-amber-600 dark:text-foreground bg-amber-50 dark:bg-amber-500/15 rounded-lg px-3 py-1.5 border border-amber-200/50 dark:border-amber-500/30">
                  {t('stickyNoteDesc')}
                </p>
              )}

              {/* Optional lecture selector */}
              {!editingNoteId && (
                <div className="flex items-center gap-2">
                  <span className="text-xs text-muted-foreground shrink-0">{t('linkToLecture')}:</span>
                  <select
                    value={noteLectureId}
                    onChange={(e) => setNoteLectureId(e.target.value)}
                    className="flex-1 rounded-lg border bg-background px-3 py-1.5 text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-sky-600/30 focus:border-sky-600 transition-colors"
                    dir={direction}
                  >
                    <option value="">{t('noLectureGeneral')}</option>
                    {lectures
                      .filter((l) => l.title !== GENERAL_NOTES_LECTURE_PREFIX)
                      .map((lecture) => (
                        <option key={lecture.id} value={lecture.id}>{lecture.title}</option>
                      ))}
                  </select>
                </div>
              )}

              {/* Content textarea */}
              <textarea
                value={noteContent}
                onChange={(e) => setNoteContent(e.target.value)}
                placeholder={noteVisibility === 'sticky' ? t('stickyNote') : noteVisibility === 'public' ? t('publicPlaceholder') : t('privatePlaceholder')}
                rows={4}
                className="w-full rounded-lg border bg-background px-3 py-2.5 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-sky-600/30 focus:border-sky-600 transition-colors resize-none"
                dir={direction}
                disabled={savingNote}
                autoFocus
              />

              {/* Action buttons */}
              <div className="flex items-center gap-2">
                <button
                  onClick={handleSaveNote}
                  disabled={savingNote || !noteContent.trim()}
                  className="flex items-center gap-1.5 rounded-lg bg-sky-700 px-4 py-2 text-xs font-semibold text-white shadow-sm transition-colors hover:bg-sky-800 disabled:opacity-60 dark:bg-white/10 dark:border dark:border-border dark:text-foreground"
                >
                  {savingNote ? <Loader2 className="h-3 w-3 animate-spin" /> : noteVisibility === 'sticky' ? <Pin className="h-3 w-3" /> : noteVisibility === 'public' ? <Send className="h-3 w-3" /> : <StickyNote className="h-3 w-3" />}
                  {editingNoteId ? t('updateBtn') : noteVisibility === 'sticky' ? t('showAsSticky') : noteVisibility === 'public' ? t('publishToStudents') : t('saveAsDraft')}
                </button>
                <button
                  onClick={handleCancelForm}
                  className="rounded-lg border px-3 py-2 text-xs font-medium text-muted-foreground hover:bg-muted transition-colors"
                >
                  {tc('cancel')}
                </button>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Notes content */}
      {loading ? (
        <div className="flex items-center justify-center py-16">
          <MascotLoader kind="book" size={96} />
        </div>
      ) : visibleNotes.length === 0 ? (
        <motion.div variants={itemVariants} className="flex flex-col items-center justify-center rounded-2xl border-2 border-dashed border-sky-200 dark:border-border bg-sky-50/30 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm py-20">
          <div className="flex h-20 w-20 items-center justify-center rounded-2xl bg-sky-100 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm mb-5">
            <StickyNote className="h-10 w-10 text-sky-700 dark:text-foreground" />
          </div>
          <p className="text-lg font-bold text-foreground mb-1">{t('noNotesYetFull')}</p>
          <p className="text-sm text-muted-foreground">
            {role === 'teacher' ? t('startWritingNote') : t('noNotesPublished')}
          </p>
        </motion.div>
      ) : (
        <div className="space-y-6">
          {/* General / Announcements Section */}
          {generalNotes.length > 0 && (
            <div>
              <div className="flex items-center gap-2 mb-3">
                <Megaphone className="h-4 w-4 text-sky-700 dark:text-foreground" />
                <h4 className="text-sm font-bold text-foreground">{t('announcementsAndNotes')}</h4>
                <Badge variant="outline" className="text-[10px] border-sky-200 dark:border-border bg-sky-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-sky-800 dark:text-foreground">
                  {generalNotes.length}
                </Badge>
              </div>
              <AnimatePresence>
                <motion.div variants={containerVariants} initial="hidden" animate="visible" className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
                  {generalNotes.map((note) => renderNoteCard(note, true))}
                </motion.div>
              </AnimatePresence>
            </div>
          )}

          {/* Lecture-specific Notes Section */}
          {lectureNotes.length > 0 && (
            <div>
              <div className="flex items-center gap-2 mb-3">
                <BookOpen className="h-4 w-4 text-amber-600 dark:text-foreground" />
                <h4 className="text-sm font-bold text-foreground">{t('lectureNotesTitle')}</h4>
                <Badge variant="outline" className="text-[10px] border-amber-200 dark:border-amber-500/30 bg-amber-50 dark:bg-amber-500/15 text-amber-700 dark:text-foreground">
                  {lectureNotes.length}
                </Badge>
              </div>
              <AnimatePresence>
                <motion.div variants={containerVariants} initial="hidden" animate="visible" className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
                  {lectureNotes.map((note) => renderNoteCard(note, false))}
                </motion.div>
              </AnimatePresence>
            </div>
          )}
        </div>
      )}

      {/* Viewers Modal */}
      <AnimatePresence>
        {viewersModalOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, pointerEvents: 'none' as const }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4"
            onClick={() => setViewersModalOpen(false)}
          >
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0, pointerEvents: 'none' as const }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-md max-h-[85vh] rounded-2xl border bg-background shadow-xl flex flex-col overflow-hidden"
              dir={direction}
            >
              <div className="flex items-center justify-between border-b p-5 shrink-0 sticky top-0 z-10 bg-background">
                <h4 className="text-sm font-bold text-foreground flex items-center gap-2">
                  <Eye className="h-4 w-4 text-sky-700 dark:text-foreground" />
                  {t('noteViewers')}
                </h4>
                <button
                  onClick={() => setViewersModalOpen(false)}
                  className="touch-target flex items-center justify-center rounded-md text-muted-foreground hover:bg-muted"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
              <div className="p-5 overflow-y-auto min-h-0 flex-1">
              {noteViewers.length === 0 ? (
                <p className="text-sm text-muted-foreground text-center py-6">{t('noViewsYet')}</p>
              ) : (
                <div className="space-y-2">
                  {noteViewers.map((viewer, idx) => (
                    <div key={idx} className="flex items-center justify-between rounded-lg border p-2.5">
                      <span className="text-sm font-medium text-foreground">{viewer.user_name}</span>
                      <span className="text-xs text-muted-foreground">{formatDateRelative(viewer.viewed_at)}</span>
                    </div>
                  ))}
                </div>
              )}
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Sticky Note Floating Cards */}
      {stickyNotes.map((note) => (
        <DraggableStickyNote
          key={note.id}
          id={note.id}
          content={note.content}
          authorName={note.author_name || ''}
          onClose={handleStickyClose}
          direction={direction}
          labelSticky={t('stickyNote')}
        />
      ))}
    </motion.div>
  );
}

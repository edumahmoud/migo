'use client';

import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  CheckCircle2,
  Circle,
  Trash2,
  Plus,
  Calendar,
  Flag,
  Filter,
  ListTodo,
  Clock,
  AlertCircle,
  X,
  Loader2,
  MoreVertical,
  Pencil,
} from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { supabase } from '@/lib/supabase';
import { toast } from 'sonner';
import { useTranslations } from '@/i18n/use-translations';
import type {
  UserProfile,
  UserTodo,
  TodoPriority,
  TodoCategory,
  TodoSource,
  Subject,
} from '@/lib/types';
import MascotLoader from '@/components/shared/mascot-loader';

// -------------------------------------------------------
// Auto-generated item from quizzes/assignments
// -------------------------------------------------------
interface AutoTodoItem {
  id: string;
  title: string;
  description: string | null;
  category: TodoCategory;
  due_date: string | null;
  subject_id: string | null;
  subject_name: string | null;
  source: 'auto';
  completed: boolean;
  autoType: 'quiz' | 'assignment';
  /** For quizzes: scheduled_time (HH:mm) */
  scheduled_time?: string | null;
  /** For quizzes: duration in minutes */
  duration?: number | null;
  /** Teacher name who created the quiz/assignment */
  teacher_name?: string | null;
  /** Submission status for assignments: 'submitted' | 'not_submitted' | null (not an assignment) */
  submissionStatus?: 'submitted' | 'not_submitted' | null;
}

// -------------------------------------------------------
// Animation variants (matching existing codebase)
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
// Priority badge color map
// -------------------------------------------------------
const priorityBadgeClasses: Record<TodoPriority, string> = {
  task: 'bg-rose-100 dark:bg-rose-500/15 text-rose-700 dark:text-rose-300',
  medium: 'bg-amber-100 dark:bg-white/10 text-amber-700 dark:text-foreground',
  low: 'bg-emerald-100 dark:bg-white/10 text-emerald-700 dark:text-foreground',
};

// -------------------------------------------------------
// Category badge color map
// -------------------------------------------------------
const categoryBadgeClasses: Record<TodoCategory, string> = {
  study: 'bg-sky-100 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-sky-700 dark:text-foreground',
  assignment: 'bg-violet-100 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-violet-700 dark:text-foreground',
  task: 'bg-amber-100 dark:bg-white/10 text-amber-700 dark:text-foreground',
  personal: 'bg-gray-100 dark:bg-gray-800 text-gray-700 dark:text-gray-500',
};

// -------------------------------------------------------
// Priority sort weight (higher = more urgent)
// -------------------------------------------------------
const priorityWeight: Record<TodoPriority, number> = {
  task: 3,
  medium: 2,
  low: 1,
};

// -------------------------------------------------------
// Filter & sort types
// -------------------------------------------------------
type StatusFilter = 'all' | 'active' | 'completed';
type SortOption = 'dueDate' | 'priority' | 'createdDate';

// -------------------------------------------------------
// Helper: check if a date string is date-only (no time component)
// This prevents showing misleading "3:00 AM" for dates stored
// as UTC midnight when the user is in UTC+3
// -------------------------------------------------------
function isDateOnly(dateStr: string): boolean {
  // Date-only strings from a DATE column: "2025-03-05"
  if (/^\d{4}-\d{2}-\d{2}$/.test(dateStr.trim())) return true;
  // Timestamp at exactly midnight UTC (e.g., "2025-03-05T00:00:00Z" or "2025-03-05T00:00:00+00:00")
  // — likely a date-only value stored as timestamp
  try {
    const d = new Date(dateStr);
    return d.getUTCHours() === 0 && d.getUTCMinutes() === 0 && d.getUTCSeconds() === 0;
  } catch {
    return false;
  }
}

function formatDueDate(dateStr: string, locale: string): string {
  try {
    const date = new Date(dateStr);
    const now = new Date();
    const diffMs = date.getTime() - now.getTime();
    const isPast = diffMs < 0;
    const localeStr = locale === 'en' ? 'en-US' : 'ar-SA';

    // If the date is date-only (no meaningful time), show date without misleading time
    if (isDateOnly(dateStr)) {
      return date.toLocaleDateString(localeStr, {
        month: 'short',
        day: 'numeric',
      });
    }

    const formatted = date.toLocaleDateString(localeStr, {
      month: 'short',
      day: 'numeric',
    }) + ' ' + date.toLocaleTimeString(localeStr, {
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    });

    return isPast ? formatted : formatted;
  } catch {
    return dateStr;
  }
}

function isDueSoon(dateStr: string): boolean {
  const now = new Date();
  const due = new Date(dateStr);
  const diffMs = due.getTime() - now.getTime();
  const oneDayMs = 24 * 60 * 60 * 1000;
  return diffMs > 0 && diffMs < oneDayMs;
}

function isOverdue(dateStr: string): boolean {
  return new Date(dateStr) < new Date();
}

// -------------------------------------------------------
// Helper: check if a quiz is completed based on time
// A quiz is considered completed if:
// current time > scheduled_date + scheduled_time + duration + 1 second
// -------------------------------------------------------
function isQuizTimeCompleted(
  scheduledDate: string | null,
  scheduledTime: string | null,
  duration: number | null | undefined
): boolean {
  if (!scheduledDate) return false;
  const now = new Date();
  // Build the end datetime: scheduled_date + scheduled_time + duration + 1s
  let endMs: number;
  if (scheduledTime && duration) {
    // Parse scheduled_date (YYYY-MM-DD) + scheduled_time (HH:mm)
    const [hours, minutes] = scheduledTime.split(':').map(Number);
    const endDate = new Date(scheduledDate);
    endDate.setHours(hours, minutes, 0, 0);
    // Add duration in minutes + 1 second
    endMs = endDate.getTime() + duration * 60 * 1000 + 1000;
  } else if (scheduledTime) {
    // No duration, just check if start time has passed
    const [hours, minutes] = scheduledTime.split(':').map(Number);
    const endDate = new Date(scheduledDate);
    endDate.setHours(hours, minutes, 0, 0);
    endMs = endDate.getTime() + 1000; // just start time + 1s
  } else if (duration) {
    // No scheduled time, use end of day of scheduled_date + duration
    const endDate = new Date(scheduledDate);
    endDate.setHours(23, 59, 0, 0);
    endMs = endDate.getTime() + duration * 60 * 1000 + 1000;
  } else {
    // No time or duration, check if the date has passed
    const endDate = new Date(scheduledDate);
    endDate.setHours(23, 59, 59, 0);
    endMs = endDate.getTime();
  }
  return now.getTime() > endMs;
}

// -------------------------------------------------------
// Helper: check if a quiz is currently running
// A quiz is running if:
// scheduled_date + scheduled_time <= now (has started)
// AND scheduled_date + scheduled_time + duration > now (not yet ended)
// AND not completed
// -------------------------------------------------------
function isQuizRunning(
  scheduledDate: string | null,
  scheduledTime: string | null,
  duration: number | null | undefined
): boolean {
  if (!scheduledDate || !scheduledTime) return false;
  const now = new Date();
  // Parse start time
  const [hours, minutes] = scheduledTime.split(':').map(Number);
  const startDate = new Date(scheduledDate);
  startDate.setHours(hours, minutes, 0, 0);
  const startMs = startDate.getTime();

  // Parse end time: start + duration (or start + 1s if no duration)
  let endMs: number;
  if (duration && duration > 0) {
    endMs = startMs + duration * 60 * 1000;
  } else {
    endMs = startMs + 1000; // no duration = ends instantly
  }

  const nowMs = now.getTime();
  return nowMs >= startMs && nowMs < endMs;
}

// -------------------------------------------------------
// Helper: localStorage for hidden auto-todo IDs
// Persists across page refreshes so dismissed auto-tasks
// don't reappear.
// -------------------------------------------------------
const HIDDEN_AUTOS_STORAGE_KEY = (userId: string) => `hidden-auto-todos-${userId}`;

function getHiddenAutoTodoIds(userId: string): Set<string> {
  try {
    const stored = localStorage.getItem(HIDDEN_AUTOS_STORAGE_KEY(userId));
    return stored ? new Set(JSON.parse(stored) as string[]) : new Set();
  } catch {
    return new Set();
  }
}

function persistHiddenAutoTodo(userId: string, autoTodoId: string) {
  const hidden = getHiddenAutoTodoIds(userId);
  hidden.add(autoTodoId);
  localStorage.setItem(HIDDEN_AUTOS_STORAGE_KEY(userId), JSON.stringify([...hidden]));
}

// -------------------------------------------------------
// Helper: convert ISO date to datetime-local value
// -------------------------------------------------------
function toDatetimeLocalValue(isoStr: string | null): string {
  if (!isoStr) return '';
  try {
    const d = new Date(isoStr);
    // Format: YYYY-MM-DDTHH:MM
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    const hours = String(d.getHours()).padStart(2, '0');
    const minutes = String(d.getMinutes()).padStart(2, '0');
    return `${year}-${month}-${day}T${hours}:${minutes}`;
  } catch {
    return '';
  }
}

// -------------------------------------------------------
// Main Component
// -------------------------------------------------------
export default function TodoSection({ profile }: { profile: UserProfile }) {
  const { t, direction, locale } = useTranslations();

  // ─── Data state ───
  const [todos, setTodos] = useState<UserTodo[]>([]);
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [loading, setLoading] = useState(true);

  // ─── Filter & sort state ───
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [priorityFilter, setPriorityFilter] = useState<TodoPriority | 'all'>('all');
  const [categoryFilter, setCategoryFilter] = useState<TodoCategory | 'all'>('all');
  const [sortOption, setSortOption] = useState<SortOption>('createdDate');

  // ─── Add modal state ───
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newDescription, setNewDescription] = useState('');
  const [newPriority, setNewPriority] = useState<TodoPriority>('medium');
  const [newCategory, setNewCategory] = useState<TodoCategory>('personal');
  const [newDueDate, setNewDueDate] = useState('');
  const [newSubjectId, setNewSubjectId] = useState('');
  const [adding, setAdding] = useState(false);

  // ─── Edit modal state ───
  const [editModalOpen, setEditModalOpen] = useState(false);
  const [editTodoId, setEditTodoId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editPriority, setEditPriority] = useState<TodoPriority>('medium');
  const [editCategory, setEditCategory] = useState<TodoCategory>('personal');
  const [editDueDate, setEditDueDate] = useState('');
  const [editSubjectId, setEditSubjectId] = useState('');
  const [saving, setSaving] = useState(false);

  // ─── Delete state ───
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);

  // ─── Auto todos (quizzes/assignments) ───
  const [autoTodos, setAutoTodos] = useState<AutoTodoItem[]>([]);
  const [fetchingAuto, setFetchingAuto] = useState(false);

  // ─── Toggling state ───
  const [togglingId, setTogglingId] = useState<string | null>(null);

  // ─── Clock tick for running-state re-evaluation ───
  const [tick, setTick] = useState(Date.now());

  // ─── Ref for subjects (used in realtime handler without stale closure) ───
  const subjectsRef = useRef<Subject[]>(subjects);
  subjectsRef.current = subjects;

  // -------------------------------------------------------
  // Fetch todos
  // -------------------------------------------------------
  const fetchTodos = useCallback(async () => {
    setLoading(true);
    try {
      // Two separate queries to avoid PostgREST JOIN (PGRST200)
      const { data, error } = await supabase
        .from('user_todos')
        .select('*')
        .eq('user_id', profile.id)
        .order('created_at', { ascending: false });

      if (error) {
        console.error('Error fetching todos:', error);
      } else {
        // Build subject name lookup from separate query
        const subjectNameLookup: Record<string, string> = {};
        const uniqueSubjectIds = [...new Set(
          (data || [])
            .map((row: Record<string, unknown>) => row.subject_id as string | null)
            .filter((id): id is string => !!id)
        )];
        if (uniqueSubjectIds.length > 0) {
          const { data: subjectData } = await supabase
            .from('subjects')
            .select('id, name')
            .in('id', uniqueSubjectIds);
          if (subjectData) {
            for (const s of subjectData as { id: string; name: string }[]) {
              subjectNameLookup[s.id] = s.name;
            }
          }
        }

        const mapped: UserTodo[] = (data || []).map((row: Record<string, unknown>) => ({
          id: row.id as string,
          user_id: row.user_id as string,
          title: row.title as string,
          description: (row.description as string) || null,
          priority: row.priority as TodoPriority,
          category: row.category as TodoCategory,
          due_date: (row.due_date as string) || null,
          subject_id: (row.subject_id as string) || null,
          subject_name: (row.subject_id as string) ? (subjectNameLookup[row.subject_id as string] || null) : null,
          source: (row.source as TodoSource) || 'manual',
          completed: row.completed as boolean,
          completed_at: (row.completed_at as string) || null,
          created_at: row.created_at as string,
          updated_at: row.updated_at as string,
        }));
        setTodos(mapped);
      }
    } catch (err) {
      console.error('Fetch todos error:', err);
    } finally {
      setLoading(false);
    }
  }, [profile.id]);

  // -------------------------------------------------------
  // Fetch subjects for the optional subject selector
  // -------------------------------------------------------
  const fetchSubjects = useCallback(async () => {
    try {
      // Get enrolled or owned subjects
      const { data: enrollments } = await supabase
        .from('subject_students')
        .select('subject_id')
        .eq('student_id', profile.id);

      const enrolledIds = (enrollments || []).map((e: { subject_id: string }) => e.subject_id);

      // Also get teacher-owned subjects
      const { data: owned } = await supabase
        .from('subjects')
        .select('id')
        .eq('teacher_id', profile.id);

      const ownedIds = (owned || []).map((s: { id: string }) => s.id);

      const allIds = [...new Set([...enrolledIds, ...ownedIds])];

      if (allIds.length === 0) {
        setSubjects([]);
        return;
      }

      const { data, error } = await supabase
        .from('subjects')
        .select('*')
        .in('id', allIds)
        .order('name', { ascending: true });

      if (error) console.error('Error fetching subjects:', error);
      else setSubjects((data as Subject[]) || []);
    } catch (err) {
      console.error('Fetch subjects error:', err);
    }
  }, [profile.id]);

  // -------------------------------------------------------
  // Fetch auto todos from quizzes and assignments
  // -------------------------------------------------------
  const fetchAutoTodos = useCallback(async () => {
    setFetchingAuto(true);
    try {
      // Get enrolled subject IDs
      const { data: enrollments } = await supabase
        .from('subject_students')
        .select('subject_id')
        .eq('student_id', profile.id);

      const enrolledIds = (enrollments || []).map((e: { subject_id: string }) => e.subject_id);

      // Also teacher-owned subjects
      const { data: owned } = await supabase
        .from('subjects')
        .select('id')
        .eq('teacher_id', profile.id);

      const ownedIds = (owned || []).map((s: { id: string }) => s.id);

      const allSubjectIds = [...new Set([...enrolledIds, ...ownedIds])];

      if (allSubjectIds.length === 0) {
        setAutoTodos([]);
        return;
      }

      // Build subject name map + teacher name map
      const subjectNameMap: Record<string, string> = {};
      const subjectTeacherMap: Record<string, string> = {}; // subject_id -> teacher_name
      const { data: subjectsData } = await supabase.from('subjects').select('id, name, teacher_id').in('id', allSubjectIds);
      if (subjectsData) {
        for (const s of subjectsData) {
          subjectNameMap[s.id] = s.name;
          subjectTeacherMap[s.id] = s.teacher_id;
        }
      }

      // Fetch teacher names for all teacher_ids
      const teacherIds = [...new Set(Object.values(subjectTeacherMap))];
      const teacherNameMap: Record<string, string> = {};
      if (teacherIds.length > 0) {
        const { data: teachersData } = await supabase.from('users_public').select('id, name').in('id', teacherIds);
        if (teachersData) {
          for (const t of teachersData) {
            teacherNameMap[t.id] = t.name;
          }
        }
      }

      const items: AutoTodoItem[] = [];
      const now = new Date();

      // Fetch upcoming quizzes
      const { data: quizzes } = await supabase
        .from(profile.role === 'student' ? 'quizzes_safe' : 'quizzes')
        .select('*')
        .in('subject_id', allSubjectIds);

      // Fetch scores for the current student to check which quizzes they've already taken
      const studentCompletedQuizIds = new Set<string>();
      if (quizzes && quizzes.length > 0 && profile.role === 'student') {
        const quizIds = quizzes.map(q => q.id);
        const { data: myScores } = await supabase.from('scores').select('quiz_id').eq('student_id', profile.id).in('quiz_id', quizIds);
        if (myScores) for (const s of myScores) studentCompletedQuizIds.add(s.quiz_id);
      }

      if (quizzes) {
        for (const q of quizzes) {
          if (q.scheduled_date) {
            const scheduledDate = new Date(q.scheduled_date);
            // Only include future or recent quizzes
            const diffDays = (scheduledDate.getTime() - now.getTime()) / (1000 * 60 * 60 * 24);
            if (diffDays > -7) { // Include quizzes up to 7 days old
              // Mark completed if: is_finished in DB OR time has passed OR student has already taken the quiz
              const timeCompleted = isQuizTimeCompleted(q.scheduled_date, q.scheduled_time, q.duration);
              items.push({
                id: `auto-quiz-${q.id}`,
                title: q.title || '',
                description: null,
                category: 'assignment' as TodoCategory,
                due_date: q.scheduled_date,
                subject_id: q.subject_id,
                subject_name: q.subject_id ? subjectNameMap[q.subject_id] || null : null,
                source: 'auto',
                completed: q.is_finished || timeCompleted || studentCompletedQuizIds.has(q.id),
                autoType: 'quiz',
                scheduled_time: q.scheduled_time || null,
                duration: q.duration || null,
                teacher_name: q.subject_id ? teacherNameMap[subjectTeacherMap[q.subject_id]] || null : null,
              });
            }
          }
        }
      }

      // Fetch upcoming assignments
      const { data: assignments } = await supabase
        .from('assignments')
        .select('*')
        .in('subject_id', allSubjectIds);

      // Fetch the student's submissions to check which assignments are already submitted
      const submittedAssignmentIds = new Set<string>();
      if (assignments && assignments.length > 0 && profile.role === 'student') {
        const assignmentIds = assignments.map(a => a.id);
        const { data: mySubmissions } = await supabase.from('submissions').select('assignment_id').eq('student_id', profile.id).in('assignment_id', assignmentIds);
        if (mySubmissions) for (const s of mySubmissions) submittedAssignmentIds.add(s.assignment_id);
      }

      if (assignments) {
        for (const a of assignments) {
          if (a.due_date) {
            const dueDate = new Date(a.due_date);
            const diffDays = (dueDate.getTime() - now.getTime()) / (1000 * 60 * 60 * 24);
            if (diffDays > -7) {
              const isSubmitted = submittedAssignmentIds.has(a.id);
              items.push({
                id: `auto-assignment-${a.id}`,
                title: a.title || '',
                description: a.description || null,
                category: 'assignment' as TodoCategory,
                due_date: a.due_date,
                subject_id: a.subject_id,
                subject_name: a.subject_id ? subjectNameMap[a.subject_id] || null : null,
                source: 'auto',
                completed: isSubmitted,
                autoType: 'assignment',
                teacher_name: a.subject_id ? teacherNameMap[subjectTeacherMap[a.subject_id]] || null : null,
                submissionStatus: isSubmitted ? 'submitted' : 'not_submitted',
              });
            }
          }
        }
      }

      // Filter out auto-todos that the user has previously hidden
      const hiddenIds = getHiddenAutoTodoIds(profile.id);
      const visibleItems = items.filter(item => !hiddenIds.has(item.id));

      setAutoTodos(visibleItems);
    } catch (err) {
      console.error('Fetch auto todos error:', err);
    } finally {
      setFetchingAuto(false);
    }
  }, [profile.id]);

  // -------------------------------------------------------
  // Initial load
  // -------------------------------------------------------
  useEffect(() => {
    fetchTodos();
    fetchSubjects();
    fetchAutoTodos();
  }, [fetchTodos, fetchSubjects, fetchAutoTodos]);

  // -------------------------------------------------------
  // Periodic re-check: update auto todo completion based on time
  // Re-evaluates every 30 seconds to catch time-based completions
  // -------------------------------------------------------
  useEffect(() => {
    const interval = setInterval(() => {
      setAutoTodos((prev) =>
        prev.map((item) => {
          if (item.autoType === 'quiz' && !item.completed) {
            const timeCompleted = isQuizTimeCompleted(
              item.due_date,
              item.scheduled_time ?? null,
              item.duration ?? null
            );
            if (timeCompleted) {
              return { ...item, completed: true };
            }
          }
          return item;
        })
      );
      // Tick the clock to re-evaluate running status badges
      setTick(Date.now());
    }, 30_000); // every 30 seconds

    return () => clearInterval(interval);
  }, []);

  // -------------------------------------------------------
  // Real-time subscription — FUNDAMENTAL FIX
  // Instead of calling fetchTodos() on every event (which causes
  // race conditions where stale DB data overwrites optimistic
  // state), we use the event payload to directly mutate state.
  // This eliminates the flickering bug where deleted tasks
  // reappear and created tasks disappear.
  // -------------------------------------------------------
  useEffect(() => {
    const channel = supabase
      .channel('user-todos-realtime')
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'user_todos',
          filter: `user_id=eq.${profile.id}`,
        },
        (payload) => {
          if (payload.eventType === 'INSERT') {
            const row = payload.new as Record<string, unknown>;
            // Resolve subject_name from local subjects cache
            const subjectName = row.subject_id
              ? subjectsRef.current.find(s => s.id === row.subject_id)?.name || null
              : null;
            const newTodo: UserTodo = {
              id: row.id as string,
              user_id: row.user_id as string,
              title: row.title as string,
              description: (row.description as string) || null,
              priority: row.priority as TodoPriority,
              category: row.category as TodoCategory,
              due_date: (row.due_date as string) || null,
              subject_id: (row.subject_id as string) || null,
              subject_name: subjectName,
              source: (row.source as TodoSource) || 'manual',
              completed: row.completed as boolean,
              completed_at: (row.completed_at as string) || null,
              created_at: row.created_at as string,
              updated_at: row.updated_at as string,
            };
            setTodos((prev) => {
              // Already exists with real ID (insert response arrived first)
              if (prev.some(t => t.id === newTodo.id)) return prev;
              // Check if there's an optimistic temp entry for this same insert
              const tempIndex = prev.findIndex(t =>
                t.id.startsWith('temp-') &&
                t.title === newTodo.title &&
                t.user_id === newTodo.user_id &&
                Math.abs(new Date(t.created_at).getTime() - new Date(newTodo.created_at).getTime()) < 10000
              );
              if (tempIndex >= 0) {
                // Replace optimistic temp entry with real data
                return prev.map((t, i) => i === tempIndex ? newTodo : t);
              }
              // New item from another source (e.g., another tab) — add it
              return [newTodo, ...prev];
            });
          } else if (payload.eventType === 'UPDATE') {
            const row = payload.new as Record<string, unknown>;
            const subjectName = row.subject_id
              ? subjectsRef.current.find(s => s.id === row.subject_id)?.name || null
              : null;
            setTodos((prev) => prev.map(item => {
              if (item.id === row.id) {
                return {
                  ...item,
                  title: row.title as string,
                  description: (row.description as string) || null,
                  priority: row.priority as TodoPriority,
                  category: row.category as TodoCategory,
                  due_date: (row.due_date as string) || null,
                  subject_id: (row.subject_id as string) || null,
                  subject_name: subjectName ?? item.subject_name,
                  completed: row.completed as boolean,
                  completed_at: (row.completed_at as string) || null,
                  updated_at: row.updated_at as string,
                };
              }
              return item;
            }));
          } else if (payload.eventType === 'DELETE') {
            const { id } = payload.old as { id: string };
            setTodos((prev) => prev.filter(item => item.id !== id));
          }
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [profile.id]);

  // -------------------------------------------------------
  // Computed: combined todos (manual + auto) for display
  // -------------------------------------------------------
  const allDisplayTodos = useMemo(() => {
    // Convert auto todos to UserTodo-like format for display
    const autoAsUserTodos: UserTodo[] = autoTodos.map((at) => ({
      id: at.id,
      user_id: profile.id,
      title: at.title,
      description: at.description,
      priority: 'task' as TodoPriority,
      category: at.category,
      due_date: at.due_date,
      subject_id: at.subject_id,
      subject_name: at.subject_name,
      source: 'auto' as TodoSource,
      completed: at.completed,
      completed_at: null,
      created_at: at.due_date || new Date().toISOString(),
      updated_at: at.due_date || new Date().toISOString(),
      teacher_name: at.teacher_name,
      scheduled_time: at.scheduled_time ?? null,
      duration: at.duration ?? null,
      autoType: at.autoType,
      submissionStatus: at.submissionStatus ?? null,
    }));
    return [...todos, ...autoAsUserTodos];
  }, [todos, autoTodos, profile.id]);

  // -------------------------------------------------------
  // Computed: counts
  // -------------------------------------------------------
  const pendingCount = allDisplayTodos.filter((todo) => !todo.completed).length;
  const completedCount = allDisplayTodos.filter((todo) => todo.completed).length;

  // -------------------------------------------------------
  // Computed: filtered & sorted todos
  // -------------------------------------------------------
  const filteredTodos = allDisplayTodos
    .filter((todo) => {
      // Status filter
      if (statusFilter === 'active' && todo.completed) return false;
      if (statusFilter === 'completed' && !todo.completed) return false;
      // Priority filter
      if (priorityFilter !== 'all' && todo.priority !== priorityFilter) return false;
      // Category filter
      if (categoryFilter !== 'all' && todo.category !== categoryFilter) return false;
      return true;
    })
    .sort((a, b) => {
      // Always put completed items at the bottom
      if (a.completed !== b.completed) return a.completed ? 1 : -1;

      switch (sortOption) {
        case 'dueDate': {
          // No due date goes to bottom
          if (!a.due_date && !b.due_date) return 0;
          if (!a.due_date) return 1;
          if (!b.due_date) return -1;
          return new Date(a.due_date).getTime() - new Date(b.due_date).getTime();
        }
        case 'priority': {
          return priorityWeight[b.priority] - priorityWeight[a.priority];
        }
        case 'createdDate':
        default: {
          return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
        }
      }
    });

  // -------------------------------------------------------
  // Add todo
  // -------------------------------------------------------
  const handleAdd = async () => {
    const title = newTitle.trim();
    if (!title) {
      toast.error(t('todos.titlePlaceholder'));
      return;
    }

    setAdding(true);

    // Optimistic: build the new todo locally for instant appearance
    const tempId = `temp-${Date.now()}`;
    const dueDate = newDueDate ? new Date(newDueDate).toISOString() : null;
    const subjectName = newSubjectId
      ? subjects.find((s) => s.id === newSubjectId)?.name || null
      : null;

    const optimisticTodo: UserTodo = {
      id: tempId,
      user_id: profile.id,
      title,
      description: newDescription.trim() || null,
      priority: newPriority,
      category: newCategory,
      due_date: dueDate,
      subject_id: newSubjectId || null,
      subject_name: subjectName,
      source: 'manual',
      completed: false,
      completed_at: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    // Add to local state immediately (realtime handler will replace tempId with real ID)
    setTodos((prev) => [optimisticTodo, ...prev]);
    toast.success(t('todos.addedSuccess'));
    setAddModalOpen(false);
    resetAddForm();

    try {
      const insertData: Record<string, unknown> = {
        user_id: profile.id,
        title,
        description: newDescription.trim() || null,
        priority: newPriority,
        category: newCategory,
        due_date: dueDate,
        subject_id: newSubjectId || null,
        source: 'manual',
        completed: false,
      };

      const { data, error } = await supabase.from('user_todos').insert(insertData).select();

      if (error) {
        console.error('Error adding todo:', error);
        // Revert optimistic insert on error
        setTodos((prev) => prev.filter((t) => t.id !== tempId));
        toast.error(t('common.error'));
      } else if (data && data.length > 0) {
        // Replace optimistic entry with real data from server
        const row = data[0] as Record<string, unknown>;
        const realTodo: UserTodo = {
          id: row.id as string,
          user_id: row.user_id as string,
          title: row.title as string,
          description: (row.description as string) || null,
          priority: row.priority as TodoPriority,
          category: row.category as TodoCategory,
          due_date: (row.due_date as string) || null,
          subject_id: (row.subject_id as string) || null,
          subject_name: subjectName,
          source: (row.source as TodoSource) || 'manual',
          completed: row.completed as boolean,
          completed_at: (row.completed_at as string) || null,
          created_at: row.created_at as string,
          updated_at: row.updated_at as string,
        };
        setTodos((prev) => prev.map((t) => (t.id === tempId ? realTodo : t)));
      }
    } catch {
      // Revert optimistic insert on unexpected error
      setTodos((prev) => prev.filter((t) => t.id !== tempId));
      toast.error(t('common.error'));
    } finally {
      setAdding(false);
    }
  };

  const resetAddForm = () => {
    setNewTitle('');
    setNewDescription('');
    setNewPriority('medium');
    setNewCategory('personal');
    setNewDueDate('');
    setNewSubjectId('');
  };

  // -------------------------------------------------------
  // Open edit modal with pre-filled data
  // -------------------------------------------------------
  const openEditModal = (todo: UserTodo) => {
    setEditTodoId(todo.id);
    setEditTitle(todo.title);
    setEditDescription(todo.description || '');
    setEditPriority(todo.priority);
    setEditCategory(todo.category);
    setEditDueDate(toDatetimeLocalValue(todo.due_date ?? null));
    setEditSubjectId(todo.subject_id || '');
    setEditModalOpen(true);
  };

  // -------------------------------------------------------
  // Save edited todo
  // -------------------------------------------------------
  const handleEdit = async () => {
    if (!editTodoId) return;
    const title = editTitle.trim();
    if (!title) {
      toast.error(t('todos.titlePlaceholder'));
      return;
    }

    setSaving(true);
    try {
      const updateData: Record<string, unknown> = {
        title,
        description: editDescription.trim() || null,
        priority: editPriority,
        category: editCategory,
        due_date: editDueDate ? new Date(editDueDate).toISOString() : null,
        subject_id: editSubjectId || null,
        updated_at: new Date().toISOString(),
      };

      const { error } = await supabase
        .from('user_todos')
        .update(updateData)
        .eq('id', editTodoId);

      if (error) {
        console.error('Error editing todo:', error);
        toast.error(t('common.error'));
      } else {
        toast.success(t('todos.updatedSuccess'));
        setEditModalOpen(false);
        setEditTodoId(null);
        // Optimistic update
        setTodos((prev) =>
          prev.map((item) =>
            item.id === editTodoId
              ? {
                  ...item,
                  title,
                  description: editDescription.trim() || null,
                  priority: editPriority,
                  category: editCategory,
                  due_date: editDueDate ? new Date(editDueDate).toISOString() : null,
                  subject_id: editSubjectId || null,
                }
              : item
          )
        );
      }
    } catch {
      toast.error(t('common.error'));
    } finally {
      setSaving(false);
    }
  };

  // -------------------------------------------------------
  // Toggle complete/incomplete
  // No flag needed — realtime handler uses direct state mutation
  // so it won't overwrite our optimistic update.
  // -------------------------------------------------------
  const handleToggle = async (todo: UserTodo) => {
    const newCompleted = !todo.completed;
    const isAuto = todo.source === 'auto' && todo.id.startsWith('auto-');

    // Optimistic update BEFORE API call
    if (isAuto) {
      // Auto todos are not in the DB, just toggle local state
      setAutoTodos((prev) =>
        prev.map((item) =>
          item.id === todo.id
            ? { ...item, completed: newCompleted }
            : item
        )
      );
      return;
    }

    setTogglingId(todo.id);

    // Optimistic update for DB todos
    setTodos((prev) =>
      prev.map((item) =>
        item.id === todo.id
          ? { ...item, completed: newCompleted, completed_at: newCompleted ? new Date().toISOString() : null }
          : item
      )
    );

    try {
      const updateData: Record<string, unknown> = {
        completed: newCompleted,
        completed_at: newCompleted ? new Date().toISOString() : null,
        updated_at: new Date().toISOString(),
      };

      const { error } = await supabase
        .from('user_todos')
        .update(updateData)
        .eq('id', todo.id);

      if (error) {
        console.error('Error toggling todo:', error);
        // Revert optimistic update on error
        setTodos((prev) =>
          prev.map((item) =>
            item.id === todo.id
              ? { ...item, completed: !newCompleted, completed_at: !newCompleted ? new Date().toISOString() : null }
              : item
          )
        );
      } else {
        toast.success(t('todos.updatedSuccess'));
      }
    } catch {
      console.error('Toggle todo error');
      // Revert
      setTodos((prev) =>
        prev.map((item) =>
          item.id === todo.id
            ? { ...item, completed: !newCompleted, completed_at: !newCompleted ? new Date().toISOString() : null }
            : item
        )
      );
    } finally {
      setTogglingId(null);
    }
  };

  // -------------------------------------------------------
  // Delete todo
  // Auto-todos: persist the dismissal to localStorage so they
  // don't reappear on refresh. Manual todos: optimistic delete
  // + API call. Realtime handler will confirm the delete.
  // -------------------------------------------------------
  const handleDelete = async (todoId: string) => {
    // Check if this is an auto-generated todo
    const isAuto = todoId.startsWith('auto-quiz-') || todoId.startsWith('auto-assignment-');

    if (isAuto) {
      // Find the auto todo to check its completion status
      const autoTodo = autoTodos.find(at => at.id === todoId);
      if (autoTodo && !autoTodo.completed) {
        toast.error(t('todos.cannotDeleteActiveAuto'));
        setDeleteConfirmId(null);
        return;
      }
      // For completed auto-todos: persist dismissal to localStorage + remove from local state
      persistHiddenAutoTodo(profile.id, todoId);
      setAutoTodos((prev) => prev.filter((item) => item.id !== todoId));
      setDeleteConfirmId(null);
      toast.success(t('todos.autoDeletedSuccess'));
      return;
    }

    // Manual todo: optimistic delete + API call
    setTodos((prev) => prev.filter((item) => item.id !== todoId));
    setDeleteConfirmId(null);
    setDeletingId(todoId);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const token = session?.access_token || '';
      const res = await fetch('/api/todos', {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ id: todoId }),
      });
      const data = await res.json();

      if (!res.ok || data.error) {
        console.error('Error deleting todo:', data.error);
        // Re-fetch to restore the deleted item (since we optimistically removed it)
        fetchTodos();
        toast.error(t('common.unexpectedError'));
      } else {
        toast.success(t('todos.deletedSuccess'));
      }
    } catch {
      // Re-fetch to restore on error
      fetchTodos();
      toast.error(t('common.unexpectedError'));
    } finally {
      setDeletingId(null);
    }
  };

  // -------------------------------------------------------
  // Priority badge renderer
  // -------------------------------------------------------
  const renderPriorityBadge = (priority: TodoPriority) => (
    <span
      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${priorityBadgeClasses[priority]}`}
    >
      <Flag className="h-2.5 w-2.5" />
      {t(`todos.${priority}`)}
    </span>
  );

  // -------------------------------------------------------
  // Category badge renderer (with running status for quizzes)
  // -------------------------------------------------------
  const renderCategoryBadge = (todo: UserTodo) => {
    const isAutoQuiz = todo.source === 'auto' && todo.autoType === 'quiz';
    const running = isAutoQuiz && !todo.completed && isQuizRunning(todo.due_date ?? null, todo.scheduled_time ?? null, todo.duration ?? null);

    if (running) {
      return (
        <span className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold bg-emerald-100 dark:bg-white/10 text-emerald-700 dark:text-foreground animate-pulse">
          <span className="relative flex h-2 w-2">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75 dark:bg-white/10 dark:border dark:border-border" />
            <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500 dark:bg-white/10 dark:border dark:border-border" />
          </span>
          {t('todos.running')}
        </span>
      );
    }

    const category = todo.category;
    return (
      <span
        className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold ${categoryBadgeClasses[category]}`}
      >
        {isAutoQuiz ? t('todos.submission') : category === 'task' ? t('todos.taskCat') : t(`todos.${category}`)}
      </span>
    );
  };

  // -------------------------------------------------------
  // Render: Todo card
  // -------------------------------------------------------
  const renderTodoCard = (todo: UserTodo) => {
    const isDeleting = deletingId === todo.id;
    const isToggling = togglingId === todo.id;
    const showDeleteConfirm = deleteConfirmId === todo.id;
    const overdue = todo.due_date ? isOverdue(todo.due_date) && !todo.completed : false;
    const dueSoon = todo.due_date ? isDueSoon(todo.due_date) && !todo.completed : false;
    // Assignment-specific: submitted = strikethrough, unsubmitted past-due = red
    const isSubmittedAssignment = todo.submissionStatus === 'submitted';
    const isUnsubmittedPastDue = todo.submissionStatus === 'not_submitted' && overdue;

    return (
      <motion.div
        key={todo.id}
        variants={itemVariants}
        exit={{ opacity: 0, scale: 0.95, x: -20 }}
        layout
        className={`group relative rounded-xl border bg-card p-4 shadow-sm transition-all hover:shadow-md ${
          todo.completed ? 'opacity-60' : ''
        } ${isUnsubmittedPastDue ? 'border-rose-400 dark:border-rose-500/30 bg-rose-50/50 dark:bg-rose-500/15' : overdue ? 'border-rose-300 dark:border-rose-500/30' : ''}`}
      >
        <div className="flex items-start gap-3" dir={direction}>
          {/* Checkbox */}
          <button
            onClick={() => handleToggle(todo)}
            disabled={isToggling}
            className="mt-0.5 shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-600 rounded-full"
            aria-label={todo.completed ? t('todos.completed') : t('todos.active')}
          >
            {isToggling ? (
              <Loader2 className="h-5 w-5 animate-spin text-sky-600 dark:text-foreground" />
            ) : todo.completed ? (
              <CheckCircle2 className="h-5 w-5 text-sky-600 dark:text-foreground" />
            ) : (
              <Circle className="h-5 w-5 text-muted-foreground hover:text-sky-600 dark:hover:text-foreground transition-colors" />
            )}
          </button>

          {/* Content */}
          <div className="min-w-0 flex-1">
            {/* Title row */}
            <div className="flex items-start justify-between gap-2">
              <p
                className={`text-sm font-medium leading-snug ${
                  todo.completed || isSubmittedAssignment
                    ? 'line-through text-muted-foreground'
                    : isUnsubmittedPastDue
                      ? 'text-rose-600 dark:text-rose-300 font-bold'
                      : 'text-foreground'
                }`}
              >
                {todo.title}
              </p>

              {/* Actions Dropdown Menu - always visible on all screen sizes */}
              <div className="shrink-0" dir={direction}>
                {showDeleteConfirm ? (
                  <div className="flex items-center gap-1">
                    <button
                      onClick={() => handleDelete(todo.id)}
                      disabled={isDeleting}
                      className="rounded-md bg-rose-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-rose-700 transition-colors dark:bg-rose-500/20 dark:backdrop-blur-md dark:border dark:border-rose-500/30 dark:text-rose-300"
                    >
                      {isDeleting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : t('todos.deleteConfirm')}
                    </button>
                    <button
                      onClick={() => setDeleteConfirmId(null)}
                      className="rounded-md bg-muted px-2 py-1.5 text-xs font-medium text-muted-foreground hover:bg-muted/80 transition-colors"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ) : (
                  <DropdownMenu dir={direction}>
                    <DropdownMenuTrigger asChild>
                      <button
                        className="flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-600"
                        aria-label={t('todos.actions')}
                      >
                        <MoreVertical className="h-4 w-4" />
                      </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent
                      align={direction === 'rtl' ? 'start' : 'end'}
                      sideOffset={4}
                      className="w-48"
                    >
                      <DropdownMenuItem
                        onClick={() => openEditModal(todo)}
                        className="cursor-pointer gap-2"
                      >
                        <Pencil className="h-4 w-4" />
                        <span>{t('todos.editTodo')}</span>
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        variant="destructive"
                        onClick={() => setDeleteConfirmId(todo.id)}
                        className="cursor-pointer gap-2"
                      >
                        <Trash2 className="h-4 w-4" />
                        <span>{t('todos.deleteTodo')}</span>
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              </div>
            </div>

            {/* Description */}
            {todo.description && (
              <p className="mt-1 text-xs text-muted-foreground line-clamp-2">
                {todo.description}
              </p>
            )}

            {/* Badges & meta row */}
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              {renderPriorityBadge(todo.priority)}
              {renderCategoryBadge(todo)}

              {/* Due date */}
              {todo.due_date ? (
                <span
                  className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                    overdue
                      ? 'bg-rose-100 dark:bg-rose-500/15 text-rose-700 dark:text-rose-300'
                      : dueSoon
                        ? 'bg-amber-100 dark:bg-white/10 text-amber-700 dark:text-foreground'
                        : 'bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-500'
                  }`}
                >
                  <Calendar className="h-2.5 w-2.5" />
                  {overdue && <AlertCircle className="h-2.5 w-2.5" />}
                  {formatDueDate(todo.due_date, locale)}
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 rounded-full bg-gray-50 dark:bg-gray-800/40 text-gray-400 dark:text-gray-500 px-2 py-0.5 text-[10px] font-medium">
                  <Calendar className="h-2.5 w-2.5" />
                  {t('todos.noDueDate')}
                </span>
              )}

              {/* Subject name */}
              {todo.subject_name && (
                <span className="inline-flex items-center gap-1 rounded-full bg-sky-100 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-sky-700 dark:text-foreground px-2 py-0.5 text-[10px] font-semibold">
                  {todo.subject_name}
                </span>
              )}

              {/* Auto source indicator - show teacher name */}
              {todo.source === 'auto' && (
                <span className={`inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[9px] font-medium ${
                  todo.id.startsWith('auto-quiz')
                    ? 'bg-rose-100 dark:bg-rose-500/15 text-rose-600 dark:text-rose-300'
                    : todo.id.startsWith('auto-assignment')
                      ? 'bg-violet-100 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-violet-600 dark:text-foreground'
                      : 'bg-gray-100 dark:bg-gray-800 text-gray-500 dark:text-gray-500'
                }`}>
                  <Clock className="h-2 w-2" />
                  {todo.teacher_name
                    ? t('todos.byTeacher', { name: todo.teacher_name })
                    : (todo.id.startsWith('auto-quiz') ? t('todos.autoQuiz') : todo.id.startsWith('auto-assignment') ? t('todos.autoAssignment') : 'auto')
                  }
                </span>
              )}

              {/* Submission status badge for auto-assignment todos */}
              {todo.submissionStatus && (
                <span className={`inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[9px] font-bold ${
                  todo.submissionStatus === 'submitted'
                    ? 'bg-emerald-100 dark:bg-white/10 text-emerald-600 dark:text-foreground'
                    : 'bg-rose-100 dark:bg-rose-500/15 text-rose-600 dark:text-rose-300'
                }`}>
                  {todo.submissionStatus === 'submitted' ? t('todos.submitted') || 'تم التسليم' : t('todos.notSubmitted') || 'غير مسلّمة'}
                </span>
              )}
            </div>
          </div>
        </div>
      </motion.div>
    );
  };

  // -------------------------------------------------------
  // Render: Shared form fields (used by Add & Edit modals)
  // -------------------------------------------------------
  const renderFormFields = (
    title: string,
    setTitle: (v: string) => void,
    description: string,
    setDescription: (v: string) => void,
    priority: TodoPriority,
    setPriority: (v: TodoPriority) => void,
    category: TodoCategory,
    setCategory: (v: TodoCategory) => void,
    dueDate: string,
    setDueDate: (v: string) => void,
    subjectId: string,
    setSubjectId: (v: string) => void,
    isSubmitting: boolean,
  ) => (
    <div className="space-y-4">
      {/* Title */}
      <div>
        <label className="text-sm font-medium text-foreground mb-1.5 block">
          {t('todos.title')} *
        </label>
        <input
          type="text"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder={t('todos.titlePlaceholder')}
          className="w-full rounded-lg border bg-background px-3 py-2.5 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-sky-600/30 focus:border-sky-600 transition-colors"
          dir={direction}
          autoFocus
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !isSubmitting) {
              // Allow submit on Enter
            }
          }}
        />
      </div>

      {/* Description */}
      <div>
        <label className="text-sm font-medium text-foreground mb-1.5 block">
          {t('todos.descriptionPlaceholder')}
        </label>
        <textarea
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder={t('todos.descriptionPlaceholder')}
          rows={2}
          className="w-full rounded-lg border bg-background px-3 py-2.5 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-sky-600/30 focus:border-sky-600 transition-colors resize-none"
          dir={direction}
        />
      </div>

      {/* Priority & Category row */}
      <div className="grid grid-cols-2 gap-3">
        {/* Priority */}
        <div>
          <label className="text-sm font-medium text-foreground mb-1.5 block">
            {t('todos.priority')}
          </label>
          <select
            value={priority}
            onChange={(e) => setPriority(e.target.value as TodoPriority)}
            className="w-full rounded-lg border bg-background px-3 py-2.5 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-sky-600/30 focus:border-sky-600 transition-colors"
            dir={direction}
          >
            <option value="task">{t('todos.task')}</option>
            <option value="medium">{t('todos.medium')}</option>
            <option value="low">{t('todos.low')}</option>
          </select>
        </div>

        {/* Category */}
        <div>
          <label className="text-sm font-medium text-foreground mb-1.5 block">
            {t('todos.category')}
          </label>
          <select
            value={category}
            onChange={(e) => setCategory(e.target.value as TodoCategory)}
            className="w-full rounded-lg border bg-background px-3 py-2.5 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-sky-600/30 focus:border-sky-600 transition-colors"
            dir={direction}
          >
            <option value="study">{t('todos.study')}</option>
            <option value="assignment">{t('todos.assignment')}</option>
            <option value="task">{t('todos.taskCat')}</option>
            <option value="personal">{t('todos.personal')}</option>
          </select>
        </div>
      </div>

      {/* Due date */}
      <div>
        <label className="text-sm font-medium text-foreground mb-1.5 block">
          {t('todos.dueDate')}
        </label>
        <input
          type="datetime-local"
          value={dueDate}
          onChange={(e) => setDueDate(e.target.value)}
          className="w-full rounded-lg border bg-background px-3 py-2.5 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-sky-600/30 focus:border-sky-600 transition-colors"
          dir="ltr"
        />
      </div>

      {/* Subject (optional) */}
      {subjects.length > 0 && (
        <div>
          <label className="text-sm font-medium text-foreground mb-1.5 block">
            {t('todos.subject')}
          </label>
          <select
            value={subjectId}
            onChange={(e) => setSubjectId(e.target.value)}
            className="w-full rounded-lg border bg-background px-3 py-2.5 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-sky-600/30 focus:border-sky-600 transition-colors"
            dir={direction}
          >
            <option value="">{t('todos.noSubject')}</option>
            {subjects.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </div>
      )}
    </div>
  );

  // -------------------------------------------------------
  // Render: Add modal
  // -------------------------------------------------------
  const renderAddModal = () => (
    <AnimatePresence>
      {addModalOpen && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={() => setAddModalOpen(false)}
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.95, y: 20 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, y: 20 }}
            transition={{ duration: 0.2 }}
            className="w-full max-w-md rounded-xl border bg-card p-6 shadow-xl max-h-[90vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
            dir={direction}
          >
            {/* Modal header */}
            <div className="flex items-center justify-between mb-5">
              <h3 className="text-lg font-semibold text-foreground flex items-center gap-2">
                <Plus className="h-5 w-5 text-sky-700 dark:text-foreground" />
                {t('todos.addTodo')}
              </h3>
              <button
                onClick={() => setAddModalOpen(false)}
                className="flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted transition-colors"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Form */}
            {renderFormFields(
              newTitle, setNewTitle,
              newDescription, setNewDescription,
              newPriority, setNewPriority,
              newCategory, setNewCategory,
              newDueDate, setNewDueDate,
              newSubjectId, setNewSubjectId,
              adding,
            )}

            {/* Submit button */}
            <div className="mt-5">
              <button
                onClick={handleAdd}
                disabled={adding || !newTitle.trim()}
                className="flex w-full items-center justify-center gap-2 rounded-lg bg-sky-700 px-4 py-2.5 text-sm font-medium text-white shadow-sm transition-colors hover:bg-sky-800 disabled:opacity-60 disabled:cursor-not-allowed dark:bg-white/10 dark:border dark:border-border dark:text-foreground"
              >
                {adding ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    {t('todos.addTodo')}
                  </>
                ) : (
                  <>
                    <Plus className="h-4 w-4" />
                    {t('todos.addTodo')}
                  </>
                )}
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );

  // -------------------------------------------------------
  // Render: Edit modal
  // -------------------------------------------------------
  const renderEditModal = () => (
    <AnimatePresence>
      {editModalOpen && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={() => setEditModalOpen(false)}
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.95, y: 20 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, y: 20 }}
            transition={{ duration: 0.2 }}
            className="w-full max-w-md rounded-xl border bg-card p-6 shadow-xl max-h-[90vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
            dir={direction}
          >
            {/* Modal header */}
            <div className="flex items-center justify-between mb-5">
              <h3 className="text-lg font-semibold text-foreground flex items-center gap-2">
                <Pencil className="h-5 w-5 text-sky-700 dark:text-foreground" />
                {t('todos.editTodo')}
              </h3>
              <button
                onClick={() => setEditModalOpen(false)}
                className="flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted transition-colors"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Form */}
            {renderFormFields(
              editTitle, setEditTitle,
              editDescription, setEditDescription,
              editPriority, setEditPriority,
              editCategory, setEditCategory,
              editDueDate, setEditDueDate,
              editSubjectId, setEditSubjectId,
              saving,
            )}

            {/* Save button */}
            <div className="mt-5">
              <button
                onClick={handleEdit}
                disabled={saving || !editTitle.trim()}
                className="flex w-full items-center justify-center gap-2 rounded-lg bg-sky-700 px-4 py-2.5 text-sm font-medium text-white shadow-sm transition-colors hover:bg-sky-800 disabled:opacity-60 disabled:cursor-not-allowed dark:bg-white/10 dark:border dark:border-border dark:text-foreground"
              >
                {saving ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    {t('common.saving')}
                  </>
                ) : (
                  <>
                    <Pencil className="h-4 w-4" />
                    {t('todos.saveChanges')}
                  </>
                )}
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );

  // -------------------------------------------------------
  // Render: Empty state
  // -------------------------------------------------------
  const renderEmptyState = () => (
    <motion.div
      variants={itemVariants}
      className="flex flex-col items-center justify-center rounded-xl border border-dashed border-sky-300 dark:border-border bg-sky-50/30 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm py-16"
    >
      <div className="flex h-16 w-16 items-center justify-center rounded-full bg-sky-100 dark:bg-white/15 dark:border dark:border-border mb-4">
        <ListTodo className="h-8 w-8 text-sky-700 dark:text-foreground" />
      </div>
      <p className="text-lg font-semibold text-foreground mb-1">
        {t('todos.noTodos')}
      </p>
      <p className="text-sm text-muted-foreground max-w-sm text-center">
        {t('todos.noTodosDesc')}
      </p>
      <button
        onClick={() => setAddModalOpen(true)}
        className="mt-4 flex items-center gap-2 rounded-lg bg-sky-700 px-4 py-2 text-sm font-medium text-white shadow-sm transition-colors hover:bg-sky-800 dark:bg-white/10 dark:border dark:border-border dark:text-foreground"
      >
        <Plus className="h-4 w-4" />
        {t('todos.addTodo')}
      </button>
    </motion.div>
  );

  // -------------------------------------------------------
  // Main render
  // -------------------------------------------------------
  return (
    <motion.div variants={containerVariants} initial="hidden" animate="visible" className="space-y-5">
      {/* Header */}
      <motion.div variants={itemVariants} className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-sky-100 dark:bg-white/15 dark:border dark:border-border">
            <ListTodo className="h-5 w-5 text-sky-700 dark:text-foreground" />
          </div>
          <div>
            <h2 className="text-xl font-bold text-foreground flex items-center gap-2">
              {t('todos.title')}
              <span className="inline-flex items-center justify-center rounded-full bg-sky-700 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm px-2 py-0.5 text-[10px] font-bold text-white dark:bg-white/10 dark:border dark:border-border dark:text-foreground">
                {pendingCount}
              </span>
            </h2>
            <p className="text-xs text-muted-foreground mt-0.5">
              {`${t('todos.pending')}: ${pendingCount} · ${t('todos.completed')}: ${completedCount}`}
            </p>
          </div>
        </div>

        <button
          onClick={() => setAddModalOpen(true)}
          className="flex items-center gap-2 rounded-lg bg-sky-700 px-4 py-2.5 text-sm font-medium text-white shadow-sm transition-colors hover:bg-sky-800 dark:bg-white/10 dark:border dark:border-border dark:text-foreground"
        >
          <Plus className="h-4 w-4" />
          {t('todos.addTodo')}
        </button>
      </motion.div>

      {/* Filter bar */}
      <motion.div variants={itemVariants} className="space-y-3">
        {/* Status filter chips */}
        <div className="flex flex-wrap items-center gap-2">
          {/* Status tabs */}
          <div className="flex gap-1 rounded-lg bg-muted/50 p-1">
            {([
              { key: 'all' as StatusFilter, label: t('todos.all'), count: allDisplayTodos.length },
              { key: 'active' as StatusFilter, label: t('todos.active'), count: pendingCount },
              { key: 'completed' as StatusFilter, label: t('todos.completed'), count: completedCount },
            ]).map((opt) => (
              <button
                key={opt.key}
                onClick={() => setStatusFilter(opt.key)}
                className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-all ${
                  statusFilter === opt.key
                    ? 'bg-sky-700 text-white shadow-sm dark:bg-white/10 dark:border dark:border-border dark:text-foreground'
                    : 'text-muted-foreground hover:text-foreground hover:bg-muted'
                }`}
              >
                {opt.label}
                <span
                  className={`text-[10px] rounded-full px-1.5 py-0.5 ${
                    statusFilter === opt.key ? 'bg-white/20' : 'bg-muted'
                  }`}
                >
                  {opt.count}
                </span>
              </button>
            ))}
          </div>

          {/* Priority filter */}
          <div className="relative">
            <select
              value={priorityFilter}
              onChange={(e) => setPriorityFilter(e.target.value as TodoPriority | 'all')}
              className="appearance-none rounded-lg border bg-background pe-8 ps-3 py-1.5 text-xs font-medium text-foreground focus:outline-none focus:ring-2 focus:ring-sky-600/30 focus:border-sky-600 transition-colors cursor-pointer"
              dir={direction}
            >
              <option value="all">{t('todos.filter')}: {t('todos.priority')}</option>
              <option value="task">{t('todos.task')}</option>
              <option value="medium">{t('todos.medium')}</option>
              <option value="low">{t('todos.low')}</option>
            </select>
            <Filter className="pointer-events-none absolute end-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          </div>

          {/* Category filter */}
          <div className="relative">
            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value as TodoCategory | 'all')}
              className="appearance-none rounded-lg border bg-background pe-8 ps-3 py-1.5 text-xs font-medium text-foreground focus:outline-none focus:ring-2 focus:ring-sky-600/30 focus:border-sky-600 transition-colors cursor-pointer"
              dir={direction}
            >
              <option value="all">{t('todos.filter')}: {t('todos.category')}</option>
              <option value="study">{t('todos.study')}</option>
              <option value="assignment">{t('todos.assignment')}</option>
              <option value="task">{t('todos.taskCat')}</option>
              <option value="personal">{t('todos.personal')}</option>
            </select>
            <Filter className="pointer-events-none absolute end-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          </div>

          {/* Sort */}
          <div className="relative">
            <select
              value={sortOption}
              onChange={(e) => setSortOption(e.target.value as SortOption)}
              className="appearance-none rounded-lg border bg-background pe-8 ps-3 py-1.5 text-xs font-medium text-foreground focus:outline-none focus:ring-2 focus:ring-sky-600/30 focus:border-sky-600 transition-colors cursor-pointer"
              dir={direction}
            >
              <option value="createdDate">{t('todos.sort')}: {t('todos.count')}</option>
              <option value="dueDate">{t('todos.dueDate')}</option>
              <option value="priority">{t('todos.priority')}</option>
            </select>
            <Filter className="pointer-events-none absolute end-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          </div>
        </div>
      </motion.div>

      {/* Todo list */}
      {loading ? (
        <div className="flex items-center justify-center py-16">
          <MascotLoader kind="book" size={96} />
        </div>
      ) : filteredTodos.length === 0 ? (
        renderEmptyState()
      ) : (
        <AnimatePresence>
          <motion.div variants={containerVariants} initial="hidden" animate="visible" className="space-y-3 max-h-[600px] overflow-y-auto custom-scrollbar pe-1">
            {filteredTodos.map((todo) => renderTodoCard(todo))}
          </motion.div>
        </AnimatePresence>
      )}

      {/* Add modal */}
      {renderAddModal()}

      {/* Edit modal */}
      {renderEditModal()}
    </motion.div>
  );
}

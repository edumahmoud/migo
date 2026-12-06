'use client';

import { useState, useEffect, useCallback, useMemo } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Calendar as CalendarIcon,
  ChevronLeft,
  ChevronRight,
  Clock,
  BookOpen,
  FileText,
  CheckCircle2,
  Circle,
  Star,
  Vote,
  X,
  ListTodo,
  Loader2,
  RefreshCw,
  LayoutGrid,
  List,
  AlertCircle,
  MinusCircle,
  ArrowDownCircle,
  BookMarked,
  ClipboardList,
  User,
} from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { toast } from 'sonner';
import { useTranslations } from '@/i18n/use-translations';
import type {
  CalendarEvent,
  CalendarEventType,
  UserProfile,
  TodoPriority,
  TodoCategory,
} from '@/lib/types';
import MascotLoader from '@/components/shared/mascot-loader';

// -------------------------------------------------------
// Animation variants
// -------------------------------------------------------
const containerVariants = {
  hidden: { opacity: 0 },
  visible: { opacity: 1, transition: { staggerChildren: 0.03 } },
};

const itemVariants = {
  hidden: { opacity: 0, y: 8 },
  visible: { opacity: 1, y: 0, transition: { duration: 0.25, ease: 'easeOut' as const } },
};

const cellVariants = {
  hidden: { opacity: 0, scale: 0.95 },
  visible: { opacity: 1, scale: 1, transition: { duration: 0.15 } },
};

// -------------------------------------------------------
// Event type configuration
// -------------------------------------------------------
interface EventTypeConfig {
  dotClass: string;
  bgClass: string;
  textClass: string;
  borderClass: string;
  pillClass: string;
}

const eventTypeConfig: Record<CalendarEventType, EventTypeConfig> = {
  lecture: {
    dotClass: 'bg-sky-500 dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border',
    bgClass: 'bg-sky-100 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm',
    textClass: 'text-sky-700 dark:text-foreground',
    borderClass: 'border-sky-200 dark:border-border',
    pillClass: 'bg-sky-500 dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border',
  },
  quiz: {
    dotClass: 'bg-indigo-500 dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border',
    bgClass: 'bg-indigo-100 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm',
    textClass: 'text-indigo-700 dark:text-foreground',
    borderClass: 'border-indigo-200 dark:border-border',
    pillClass: 'bg-indigo-500 dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border',
  },
  assignment: {
    dotClass: 'bg-amber-500 dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border',
    bgClass: 'bg-amber-100 dark:bg-white/10',
    textClass: 'text-amber-700 dark:text-foreground',
    borderClass: 'border-amber-200 dark:border-border',
    pillClass: 'bg-amber-500 dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border',
  },
  todo: {
    dotClass: 'bg-emerald-500 dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border',
    bgClass: 'bg-emerald-100 dark:bg-white/10',
    textClass: 'text-emerald-700 dark:text-foreground',
    borderClass: 'border-emerald-200 dark:border-border',
    pillClass: 'bg-emerald-500 dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border',
  },
  poll: {
    dotClass: 'bg-violet-500 dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border',
    bgClass: 'bg-violet-100 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm',
    textClass: 'text-violet-700 dark:text-foreground',
    borderClass: 'border-violet-200 dark:border-border',
    pillClass: 'bg-violet-500 dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border',
  },
  attendance: {
    dotClass: 'bg-teal-500 dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border',
    bgClass: 'bg-teal-100 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm',
    textClass: 'text-teal-700 dark:text-foreground',
    borderClass: 'border-teal-200 dark:border-border',
    pillClass: 'bg-teal-500 dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border',
  },
};

// -------------------------------------------------------
// Todo priority badge helpers
// -------------------------------------------------------
const priorityConfig: Record<TodoPriority, { icon: typeof AlertCircle; className: string; label: string }> = {
  task: { icon: AlertCircle, className: 'text-red-600 dark:text-rose-300 bg-red-100 dark:bg-rose-500/15', label: '🔴' },
  medium: { icon: MinusCircle, className: 'text-amber-600 dark:text-foreground bg-amber-100 dark:bg-white/10', label: '🟡' },
  low: { icon: ArrowDownCircle, className: 'text-sky-600 dark:text-foreground bg-sky-100 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm', label: '🔵' },
};

const categoryConfig: Record<TodoCategory, { icon: typeof BookMarked; className: string }> = {
  study: { icon: BookMarked, className: 'text-purple-600 dark:text-foreground' },
  assignment: { icon: FileText, className: 'text-amber-600 dark:text-foreground' },
  task: { icon: ClipboardList, className: 'text-teal-600 dark:text-foreground' },
  personal: { icon: User, className: 'text-gray-600 dark:text-gray-500' },
};

// -------------------------------------------------------
// Icon renderer per event type
// -------------------------------------------------------
function EventIcon({ type, className }: { type: CalendarEventType; className?: string }) {
  const cls = className || 'h-4 w-4';
  switch (type) {
    case 'lecture': return <BookOpen className={cls} />;
    case 'quiz': return <Star className={cls} />;
    case 'assignment': return <FileText className={cls} />;
    case 'todo': return <ListTodo className={cls} />;
    case 'poll': return <Vote className={cls} />;
    case 'attendance': return <CheckCircle2 className={cls} />;
    default: return <CalendarIcon className={cls} />;
  }
}

// -------------------------------------------------------
// View mode type
// -------------------------------------------------------
type ViewMode = 'month' | 'week';

// -------------------------------------------------------
// Helpers
// -------------------------------------------------------
function toDateString(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Parse a date-only string (YYYY-MM-DD) safely as local time.
 * Avoids the UTC midnight bug where `new Date("2025-03-15")` is parsed as UTC
 * and can shift to the previous day in negative-UTC-offset timezones.
 */
function parseLocalDate(dateStr: string): Date {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(y, m - 1, d);
}

function formatEventTime(time: string | null | undefined, locale: string): string | null {
  if (!time) return null;
  try {
    if (time.includes('T') || time.includes('Z')) {
      const d = new Date(time);
      if (!isNaN(d.getTime())) {
        return d.toLocaleTimeString(locale === 'en' ? 'en-US' : 'ar-SA', { hour: '2-digit', minute: '2-digit', hour12: true });
      }
    }
    if (/^\d{2}:\d{2}/.test(time)) {
      const [h, m] = time.split(':').map(Number);
      if (h !== undefined && m !== undefined) {
        const d = new Date(); d.setHours(h, m, 0, 0);
        return d.toLocaleTimeString(locale === 'en' ? 'en-US' : 'ar-SA', { hour: '2-digit', minute: '2-digit', hour12: true });
      }
    }
    return time;
  } catch { return time; }
}

function getWeekDayNames(locale: string, weekStartsOn: number): string[] {
  const localeStr = locale === 'en' ? 'en-US' : 'ar-SA';
  const names: string[] = [];
  for (let i = 0; i < 7; i++) {
    const dayIndex = (weekStartsOn + i) % 7;
    const date = new Date(2023, 0, 1 + dayIndex);
    let name = date.toLocaleDateString(localeStr, { weekday: 'short' });
    // Strip Arabic article prefix 'ال' from day names
    if (locale !== 'en') {
      name = name.replace(/^ال/, '');
    }
    names.push(name);
  }
  return names;
}

function getDaysInMonth(year: number, month: number): number {
  return new Date(year, month + 1, 0).getDate();
}

function getFirstDayOfMonth(year: number, month: number): number {
  return new Date(year, month, 1).getDay();
}

function parseTimeToMinutes(time: string): number {
  try {
    if (/^\d{2}:\d{2}/.test(time)) {
      const [h, m] = time.split(':').map(Number);
      return (h || 0) * 60 + (m || 0);
    }
    return new Date(time).getTime();
  } catch { return 0; }
}

// -------------------------------------------------------
// Helper: check if a quiz event is currently running
// A quiz is running if:
//   scheduled_date + scheduled_time <= now (has started)
//   AND scheduled_date + scheduled_time + duration > now (not yet ended)
// -------------------------------------------------------
function isQuizEventRunning(
  scheduledDate: string | null | undefined,
  scheduledTime: string | null | undefined,
  duration: number | null | undefined
): boolean {
  if (!scheduledDate || !scheduledTime) return false;
  const now = new Date();
  const [hours, minutes] = scheduledTime.split(':').map(Number);
  const startDate = new Date(scheduledDate);
  startDate.setHours(hours, minutes, 0, 0);
  const startMs = startDate.getTime();

  let endMs: number;
  if (duration && duration > 0) {
    endMs = startMs + duration * 60 * 1000;
  } else {
    endMs = startMs + 1000;
  }

  const nowMs = now.getTime();
  return nowMs >= startMs && nowMs < endMs;
}

/**
 * v127: has the quiz's window fully passed? (date-past, or today's timed
 * window over). An ENDED quiz is not automatically a COMPLETED one — a
 * student who never took it should see it as missed (فات أوانه), not مكتملة.
 */
function isQuizEventEnded(
  scheduledDate: string | null | undefined,
  scheduledTime: string | null | undefined,
  duration: number | null | undefined
): boolean {
  if (!scheduledDate) return false;
  const todayStr = toDateString(new Date());
  if (scheduledDate < todayStr) return true; // a previous day's quiz is over
  if (scheduledDate > todayStr) return false;
  // Today: ended only when the timed window has fully passed
  if (!scheduledTime) return false; // all-day quiz: still takeable today
  const [hours, minutes] = scheduledTime.split(':').map(Number);
  const endDt = new Date(scheduledDate);
  endDt.setHours(hours, minutes, 0, 0);
  const endMs = duration && duration > 0 ? endDt.getTime() + duration * 60 * 1000 : endDt.getTime() + 1000;
  return Date.now() > endMs;
}

// -------------------------------------------------------
// Main Component
// -------------------------------------------------------
export default function CalendarSection({ profile }: { profile: UserProfile }) {
  const { t, direction, locale } = useTranslations();
  const isRTL = direction === 'rtl';

  const today = useMemo(() => new Date(), []);
  const [currentYear, setCurrentYear] = useState(today.getFullYear());
  const [currentMonth, setCurrentMonth] = useState(today.getMonth());
  const [viewMode, setViewMode] = useState<ViewMode>('month');
  const [selectedDate, setSelectedDate] = useState<string | null>(toDateString(today));
  const [activeFilters, setActiveFilters] = useState<Set<CalendarEventType>>(
    new Set(['lecture', 'quiz', 'assignment', 'todo', 'poll', 'attendance'])
  );
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [expandedBadge, setExpandedBadge] = useState<CalendarEventType | 'all'>('all');

  // Clock tick for running quiz re-evaluation
  const [tick, setTick] = useState(Date.now());

  const weekStartsOn = isRTL ? 6 : 0;
  const weekDayNames = useMemo(() => getWeekDayNames(locale, weekStartsOn), [locale, weekStartsOn]);

  // -------------------------------------------------------
  // Fetch all events
  // -------------------------------------------------------
  const fetchEvents = useCallback(async () => {
    setLoading(true);
    try {
      const allEvents: CalendarEvent[] = [];

      // 1. Todos — two separate queries to avoid PostgREST JOIN (PGRST200)
      const { data: todos, error: todosError } = await supabase.from('user_todos').select('*').eq('user_id', profile.id);
      if (todosError) console.error('Error fetching todos:', todosError);
      // Build subject name lookup for todos
      const todoSubjectIds = [...new Set(
        (todos || [])
          .map((t: Record<string, unknown>) => t.subject_id as string | null)
          .filter((id): id is string => !!id)
      )];
      const todoSubjectNameMap: Record<string, string> = {};
      if (todoSubjectIds.length > 0) {
        const { data: todoSubjects } = await supabase.from('subjects').select('id, name').in('id', todoSubjectIds);
        if (todoSubjects) for (const s of todoSubjects as { id: string; name: string }[]) todoSubjectNameMap[s.id] = s.name;
      }
      if (todos && todos.length > 0) {
        for (const todo of todos) {
          if (todo.due_date) {
            const subjectName = todo.subject_id ? (todoSubjectNameMap[todo.subject_id] || null) : null;
            allEvents.push({
              id: `todo-${todo.id}`, type: 'todo', title: todo.title || '',
              description: todo.description || null, date: toDateString(parseLocalDate(todo.due_date.split('T')[0])),
              time: todo.due_date || null, subject_id: todo.subject_id || null,
              subject_name: subjectName, color: 'emerald', icon: 'ListTodo',
              completed: todo.completed || false, meta: { priority: todo.priority, category: todo.category, todoId: todo.id },
            });
          }
        }
      }

      // 2. Subject IDs
      const subjectIdsSet = new Set<string>();
      if (profile.role === 'student') {
        const { data: enrollments } = await supabase.from('subject_students').select('subject_id').eq('student_id', profile.id);
        if (enrollments) for (const e of enrollments) subjectIdsSet.add(e.subject_id);
      }
      if (profile.role === 'teacher' || profile.role === 'admin' || profile.role === 'superadmin') {
        const { data: owned } = await supabase.from('subjects').select('id').eq('teacher_id', profile.id);
        if (owned) for (const s of owned) subjectIdsSet.add(s.id);
        const { data: coTeaching } = await supabase.from('subject_teachers').select('subject_id').eq('teacher_id', profile.id);
        if (coTeaching) for (const ct of coTeaching) subjectIdsSet.add(ct.subject_id);
      }
      if (profile.role !== 'student') {
        const { data: enrollments } = await supabase.from('subject_students').select('subject_id').eq('student_id', profile.id);
        if (enrollments) for (const e of enrollments) subjectIdsSet.add(e.subject_id);
      }
      const subjectIds = Array.from(subjectIdsSet);

      const subjectNameMap: Record<string, string> = {};
      if (subjectIds.length > 0) {
        const { data: subjects } = await supabase.from('subjects').select('id, name').in('id', subjectIds);
        if (subjects) for (const s of subjects) subjectNameMap[s.id] = s.name;
      }

      if (subjectIds.length > 0) {
        // 3. Lectures
        const { data: lectures } = await supabase.from('lectures').select('*').in('subject_id', subjectIds);
        if (lectures && lectures.length > 0) {
          for (const lec of lectures) {
            if (lec.lecture_date) {
              allEvents.push({
                id: `lecture-${lec.id}`, type: 'lecture', title: lec.title || '',
                description: lec.description || null, date: toDateString(parseLocalDate(lec.lecture_date)),
                time: null, subject_id: lec.subject_id || null,
                subject_name: lec.subject_id ? subjectNameMap[lec.subject_id] || null : null,
                color: 'sky', icon: 'BookOpen', completed: false, meta: { lecture_id: lec.id },
              });
            }
          }
        }

        // 4. Assignments
        const { data: assignments } = await supabase.from('assignments').select('*').in('subject_id', subjectIds);
        if (assignments && assignments.length > 0) {
          for (const asg of assignments) {
            if (asg.due_date) {
              allEvents.push({
                id: `assignment-${asg.id}`, type: 'assignment', title: asg.title || '',
                description: asg.description || null, date: toDateString(parseLocalDate(asg.due_date.split('T')[0])),
                time: asg.due_date || null, subject_id: asg.subject_id || null,
                subject_name: asg.subject_id ? subjectNameMap[asg.subject_id] || null : null,
                color: 'amber', icon: 'FileText', completed: false, meta: { assignment_id: asg.id },
              });
            }
          }
        }

        // 5. Quizzes
        const { data: quizzes } = await supabase.from(profile.role === 'student' ? 'quizzes_safe' : 'quizzes').select('*').in('subject_id', subjectIds);
        // Fetch scores for the current student to check which quizzes they've already taken
        const studentCompletedQuizIds = new Set<string>();
        if (quizzes && quizzes.length > 0 && profile.role === 'student') {
          const quizIds = quizzes.map(q => q.id);
          const { data: myScores } = await supabase.from('scores').select('quiz_id').eq('student_id', profile.id).in('quiz_id', quizIds);
          if (myScores) for (const s of myScores) studentCompletedQuizIds.add(s.quiz_id);
        }
        if (quizzes && quizzes.length > 0) {
          for (const q of quizzes) {
            if (q.scheduled_date) {
              // v127: "ended" (window passed / teacher finished) is NOT the
              // same as "completed" (the student actually took the quiz).
              // Students: completed = they took it — an ended quiz they never
              // took renders as MISSED (فات أوانه), not مكتملة.
              // Teachers/admins: completed = the quiz ran (ended).
              const quizEnded = !!q.is_finished || isQuizEventEnded(q.scheduled_date, q.scheduled_time, q.duration);
              const taken = studentCompletedQuizIds.has(q.id);
              allEvents.push({
                id: `quiz-${q.id}`, type: 'quiz', title: q.title || '',
                description: null, date: toDateString(parseLocalDate(q.scheduled_date)),
                time: q.scheduled_time || null, subject_id: q.subject_id || null,
                subject_name: q.subject_id ? subjectNameMap[q.subject_id] || null : null,
                color: 'indigo', icon: 'Star',
                completed: profile.role === 'student' ? taken : quizEnded,
                meta: { quiz_id: q.id, duration: q.duration, scheduled_date: q.scheduled_date, scheduled_time: q.scheduled_time, ended: quizEnded },
              });
            }
          }
        }

        // 6. Polls
        const { data: polls } = await supabase.from('polls').select('*').in('subject_id', subjectIds).eq('status', 'active');
        if (polls && polls.length > 0) {
          for (const poll of polls) {
            if (poll.closes_at) {
              allEvents.push({
                id: `poll-${poll.id}`, type: 'poll', title: poll.question || '',
                description: poll.description || null, date: toDateString(new Date(poll.closes_at)),
                time: poll.closes_at || null, subject_id: poll.subject_id || null,
                subject_name: poll.subject_id ? subjectNameMap[poll.subject_id] || null : null,
                color: 'violet', icon: 'Vote', completed: false, meta: { poll_id: poll.id },
              });
            }
          }
        }

        // 7. Attendance
        const { data: sessions } = await supabase.from('attendance_sessions').select('*').in('subject_id', subjectIds).eq('status', 'active');
        if (sessions && sessions.length > 0) {
          for (const session of sessions) {
            if (session.started_at) {
              allEvents.push({
                id: `attendance-${session.id}`, type: 'attendance',
                title: session.subject_id ? subjectNameMap[session.subject_id] || '' : '',
                description: null, date: toDateString(new Date(session.started_at)),
                time: session.started_at || null, subject_id: session.subject_id || null,
                subject_name: session.subject_id ? subjectNameMap[session.subject_id] || null : null,
                color: 'teal', icon: 'CheckCircle2', completed: session.status === 'ended',
                meta: { session_id: session.id },
              });
            }
          }
        }
      }

      setEvents(allEvents);
    } catch (err) {
      console.error('Error fetching calendar events:', err);
      toast.error(t('calendar.failedToLoad'));
    } finally {
      setLoading(false);
    }
  }, [profile.id, profile.role, t]);

  useEffect(() => { fetchEvents(); }, [fetchEvents]);

  // -------------------------------------------------------
  // Periodic re-check: update quiz completion based on time
  // Re-evaluates every 30 seconds to catch time-based completions
  // -------------------------------------------------------
  useEffect(() => {
    const interval = setInterval(() => {
      setEvents((prev) =>
        prev.map((event) => {
          if (event.type === 'quiz' && !event.completed) {
            const meta = event.meta as { duration?: number; scheduled_date?: string; scheduled_time?: string; ended?: boolean } | null;
            if (meta && !meta.ended && isQuizEventEnded(meta.scheduled_date, meta.scheduled_time, meta.duration)) {
              // v127: the window just ended. Students keep their REAL
              // completion state (taken or not — a missed quiz must not
              // flip to مكتملة); other roles mark it done (the quiz ran).
              return {
                ...event,
                completed: profile.role === 'student' ? event.completed : true,
                meta: { ...meta, ended: true },
              };
            }
          }
          return event;
        })
      );
    }, 30_000); // every 30 seconds

    return () => clearInterval(interval);
  }, [profile.role]);

  // -------------------------------------------------------
  // Tick for running quiz badge re-evaluation
  // -------------------------------------------------------
  useEffect(() => {
    const interval = setInterval(() => {
      setTick(Date.now());
    }, 30_000);
    return () => clearInterval(interval);
  }, []);

  // -------------------------------------------------------
  // Realtime: listen for todo changes and refresh calendar
  // -------------------------------------------------------
  useEffect(() => {
    const channel = supabase
      .channel('calendar-todos-realtime')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'user_todos', filter: `user_id=eq.${profile.id}` },
        () => { fetchEvents(); }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [profile.id, fetchEvents]);

  // -------------------------------------------------------
  // Toggle todo completion from calendar
  // -------------------------------------------------------
  const [togglingTodoId, setTogglingTodoId] = useState<string | null>(null);

  const handleToggleTodo = useCallback(async (todoId: string, currentCompleted: boolean) => {
    const newCompleted = !currentCompleted;

    // Optimistic update IMMEDIATELY
    setEvents((prev) =>
      prev.map((e) =>
        e.id === `todo-${todoId}`
          ? { ...e, completed: newCompleted }
          : e
      )
    );

    setTogglingTodoId(todoId);
    try {
      const { error } = await supabase
        .from('user_todos')
        .update({
          completed: newCompleted,
          completed_at: newCompleted ? new Date().toISOString() : null,
          updated_at: new Date().toISOString(),
        })
        .eq('id', todoId);

      if (error) {
        console.error('Error toggling todo from calendar:', error);
        // Revert on error
        setEvents((prev) =>
          prev.map((e) =>
            e.id === `todo-${todoId}`
              ? { ...e, completed: currentCompleted }
              : e
          )
        );
      }
    } catch {
      console.error('Toggle todo error from calendar');
      // Revert on error
      setEvents((prev) =>
        prev.map((e) =>
          e.id === `todo-${todoId}`
            ? { ...e, completed: currentCompleted }
            : e
        )
      );
    } finally {
      setTogglingTodoId(null);
    }
  }, []);

  // -------------------------------------------------------
  // Events by date
  // -------------------------------------------------------
  const eventsByDate = useMemo(() => {
    const map: Record<string, CalendarEvent[]> = {};
    for (const event of events) {
      if (!activeFilters.has(event.type)) continue;
      if (!map[event.date]) map[event.date] = [];
      map[event.date].push(event);
    }
    for (const key of Object.keys(map)) {
      map[key].sort((a, b) => {
        if (!a.time && b.time) return -1;
        if (a.time && !b.time) return 1;
        if (!a.time && !b.time) return 0;
        const aTime = a.time as string; const bTime = b.time as string;
        const timeA = aTime.includes('T') ? new Date(aTime).getTime() : parseTimeToMinutes(aTime);
        const timeB = bTime.includes('T') ? new Date(bTime).getTime() : parseTimeToMinutes(bTime);
        return timeA - timeB;
      });
    }
    return map;
  }, [events, activeFilters]);

  // -------------------------------------------------------
  // Month grid
  // -------------------------------------------------------
  const monthGrid = useMemo(() => {
    const daysInMonth = getDaysInMonth(currentYear, currentMonth);
    const firstDay = getFirstDayOfMonth(currentYear, currentMonth);
    const offset = (firstDay - weekStartsOn + 7) % 7;
    const totalCells = Math.ceil((offset + daysInMonth) / 7) * 7;
    const cells: { date: string; day: number; isCurrentMonth: boolean }[] = [];

    const prevMonth = currentMonth === 0 ? 11 : currentMonth - 1;
    const prevYear = currentMonth === 0 ? currentYear - 1 : currentYear;
    const daysInPrevMonth = getDaysInMonth(prevYear, prevMonth);
    for (let i = offset - 1; i >= 0; i--) {
      cells.push({ date: toDateString(new Date(prevYear, prevMonth, daysInPrevMonth - i)), day: daysInPrevMonth - i, isCurrentMonth: false });
    }
    for (let d = 1; d <= daysInMonth; d++) {
      cells.push({ date: toDateString(new Date(currentYear, currentMonth, d)), day: d, isCurrentMonth: true });
    }
    const remaining = totalCells - cells.length;
    const nextMonth = currentMonth === 11 ? 0 : currentMonth + 1;
    const nextYear = currentMonth === 11 ? currentYear + 1 : currentYear;
    for (let d = 1; d <= remaining; d++) {
      cells.push({ date: toDateString(new Date(nextYear, nextMonth, d)), day: d, isCurrentMonth: false });
    }
    return cells;
  }, [currentYear, currentMonth, weekStartsOn]);

  // -------------------------------------------------------
  // Week view
  // -------------------------------------------------------
  const weekDays = useMemo(() => {
    const referenceDate = selectedDate ? new Date(selectedDate + 'T00:00:00') : today;
    const dayOfWeek = referenceDate.getDay();
    const diff = (dayOfWeek - weekStartsOn + 7) % 7;
    const startOfWeek = new Date(referenceDate);
    startOfWeek.setDate(referenceDate.getDate() - diff);
    const days: { date: string; day: number; dayName: string }[] = [];
    for (let i = 0; i < 7; i++) {
      const d = new Date(startOfWeek); d.setDate(startOfWeek.getDate() + i);
      let dayName = d.toLocaleDateString(locale === 'en' ? 'en-US' : 'ar-SA', { weekday: 'short' });
      if (locale !== 'en') dayName = dayName.replace(/^ال/, '');
      days.push({ date: toDateString(d), day: d.getDate(), dayName });
    }
    return days;
  }, [selectedDate, today, weekStartsOn, locale]);

  const selectedDayEvents = useMemo(() => {
    if (!selectedDate) return [];
    return eventsByDate[selectedDate] || [];
  }, [selectedDate, eventsByDate]);

  // -------------------------------------------------------
  // Navigation
  // -------------------------------------------------------
  const goToPrevMonth = () => {
    if (currentMonth === 0) { setCurrentMonth(11); setCurrentYear((y) => y - 1); }
    else setCurrentMonth((m) => m - 1);
  };
  const goToNextMonth = () => {
    if (currentMonth === 11) { setCurrentMonth(0); setCurrentYear((y) => y + 1); }
    else setCurrentMonth((m) => m + 1);
  };
  const goToToday = () => {
    const now = new Date(); setCurrentYear(now.getFullYear()); setCurrentMonth(now.getMonth()); setSelectedDate(toDateString(now));
  };

  const isDatePast = (dateStr: string): boolean => toDateString(today) > dateStr;
  const isDateToday = (dateStr: string): boolean => dateStr === toDateString(today);

  const monthName = new Date(currentYear, currentMonth).toLocaleDateString(
    locale === 'en' ? 'en-US' : 'ar-SA', { month: 'long', year: 'numeric' }
  );

  // Total filtered events count
  const totalEvents = events.filter((e) => activeFilters.has(e.type)).length;

  // -------------------------------------------------------
  // Render: Filter chips
  // -------------------------------------------------------
  const renderFilters = () => {
    const allFilterTypes: CalendarEventType[] = ['lecture', 'quiz', 'assignment', 'todo', 'poll', 'attendance'];
    const isExpandedAll = expandedBadge === 'all';
    const totalCount = events.length;

    return (
      <div className="flex flex-nowrap sm:flex-wrap items-center gap-1.5 sm:gap-2 overflow-x-auto pb-1 scrollbar-none">
        {/* "All" badge */}
        <button
          onClick={() => setExpandedBadge('all')}
          className={`inline-flex items-center rounded-full text-xs font-medium transition-all duration-200 bg-sky-100 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-sky-700 dark:text-foreground ring-1 border-sky-200 dark:border-border ${
            isExpandedAll ? 'gap-1.5 px-2.5 py-1.5' : 'gap-1 px-1.5 py-1.5 sm:gap-1.5 sm:px-2.5'
          }`}
        >
          <span className="h-2 w-2 rounded-full shrink-0 bg-sky-500 dark:bg-white/10 dark:border dark:border-border" />
          <span className={`${isExpandedAll ? 'inline' : 'hidden sm:inline'}`}>{t('calendar.all') || 'الكل'}</span>
          {totalCount > 0 && <span className="text-[10px] rounded-full px-0.5 opacity-80">{totalCount}</span>}
        </button>

        {/* Individual filter badges - always active/lit */}
        {allFilterTypes.map((type) => {
          const config = eventTypeConfig[type];
          const count = events.filter((e) => e.type === type).length;
          const isExpanded = expandedBadge === type;
          const label = t(`calendar.${type === 'lecture' ? 'lectures' : type === 'quiz' ? 'quizzes' : type === 'assignment' ? 'assignments' : type === 'todo' ? 'todos' : type === 'poll' ? 'polls' : 'attendance'}`);
          return (
            <button
              key={type}
              onClick={() => setExpandedBadge(type)}
              className={`inline-flex items-center rounded-full text-xs font-medium transition-all duration-200 ${config.bgClass} ${config.textClass} ring-1 ${config.borderClass} ${
                isExpanded ? 'gap-1.5 px-2.5 py-1.5' : 'gap-1 px-1.5 py-1.5 sm:gap-1.5 sm:px-2.5'
              }`}
            >
              <span className={`h-2 w-2 rounded-full shrink-0 ${config.dotClass}`} />
              <span className={`${isExpanded ? 'inline' : 'hidden sm:inline'}`}>{label}</span>
              {count > 0 && <span className="text-[10px] rounded-full px-0.5 opacity-80">{count}</span>}
            </button>
          );
        })}
      </div>
    );
  };

  // -------------------------------------------------------
  // Render: Month grid (full-width, responsive)
  // -------------------------------------------------------
  const renderMonthView = () => {
    const weeks: typeof monthGrid[] = [];
    for (let i = 0; i < monthGrid.length; i += 7) weeks.push(monthGrid.slice(i, i + 7));

    return (
      <div className="select-none">
        {/* Day headers */}
        <div className="grid grid-cols-7 mb-1">
          {weekDayNames.map((name, i) => (
            <div key={i} className="py-2 text-center text-xs sm:text-sm font-semibold text-muted-foreground">
              <span>{name}</span>
            </div>
          ))}
        </div>

        {/* Day cells */}
        {weeks.map((week, wi) => (
          <div key={wi} className="grid grid-cols-7 gap-0.5 sm:gap-1">
            {week.map((cell) => {
              const dayEvents = eventsByDate[cell.date] || [];
              const isPast = isDatePast(cell.date);
              const isToday = isDateToday(cell.date);
              const isSelected = selectedDate === cell.date;
              const hasEvents = dayEvents.length > 0;
              const uniqueTypes = [...new Set(dayEvents.map((e) => e.type))].slice(0, 3);
              const allCompleted = dayEvents.length > 0 && dayEvents.every((e) => e.completed);
              const hasOverdue = dayEvents.length > 0 && isPast && !isToday && !allCompleted;
              const isFuture = !isPast && !isToday;

              return (
                <motion.button
                  key={cell.date}
                  variants={cellVariants}
                  onClick={() => setSelectedDate(cell.date)}
                  className={`relative flex flex-col items-center justify-start py-1.5 sm:py-2 px-0.5 transition-all rounded-lg sm:rounded-xl text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-600 min-h-[44px] sm:min-h-[72px] md:min-h-[90px] lg:min-h-[100px] ${
                    !cell.isCurrentMonth ? 'text-muted-foreground/30' : isPast && !isToday ? (allCompleted ? 'text-emerald-600/60 dark:text-foreground/60' : 'text-foreground') : 'text-foreground'
                  } ${isToday ? 'bg-sky-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm ring-2 ring-sky-500 dark:ring-sky-400 dark:ring-white/10' : ''} ${
                    isSelected && !isToday ? 'bg-muted/60 ring-1 ring-sky-400/50 dark:ring-white/10' : ''
                  } ${!isToday && !isSelected ? 'hover:bg-muted/30' : ''} ${
                    hasOverdue && cell.isCurrentMonth ? 'bg-rose-50/50 dark:bg-rose-500/15 ring-1 ring-rose-300/50 dark:ring-rose-800/40 dark:ring-white/10' : ''
                  } ${allCompleted && isPast && !isToday && cell.isCurrentMonth ? 'bg-emerald-50/30 dark:bg-white/10' : ''}`}
                  aria-label={`${cell.day} - ${dayEvents.length} ${t('calendar.eventCount', { count: dayEvents.length })}`}
                  aria-current={isToday ? 'date' : undefined}
                >
                  {/* Day number */}
                  <span className={`text-[11px] sm:text-sm md:text-base leading-none mb-0.5 ${isToday ? 'font-bold text-sky-700 dark:text-foreground' : ''} ${isSelected && !isToday ? 'font-semibold' : ''} ${allCompleted && isPast && !isToday ? 'text-emerald-500 dark:text-foreground' : ''}`}>
                    {cell.day}
                  </span>

                  {/* Today dot */}
                  {isToday && <span className="h-1 w-4 rounded-full bg-sky-600 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm mb-0.5 dark:bg-white/10 dark:border dark:border-border" />}

                  {/* Status indicator for past dates with events */}
                  {hasEvents && cell.isCurrentMonth && isPast && !isToday && (
                    <span className={`h-1 w-3 rounded-full mb-0.5 ${allCompleted ? 'bg-emerald-500 dark:bg-white/10 dark:border dark:border-border' : 'bg-rose-500 dark:bg-rose-500/20 dark:backdrop-blur-md dark:border dark:border-rose-500/30'}`} />
                  )}

                  {/* Event indicators - mobile: dots, desktop: mini pills */}
                  {hasEvents && cell.isCurrentMonth && (
                    <>
                      {/* Mobile: dots only */}
                      <div className="flex sm:hidden items-center gap-0.5 mt-0.5">
                        {dayEvents.slice(0, 3).map((ev) => {
                          // v127: a quiz is overdue when its window ended and it wasn't done
                          const quizMissed = ev.type === 'quiz' && !ev.completed && (ev.meta as { ended?: boolean } | null)?.ended === true;
                          const isOverdue = ev.type === 'quiz' ? quizMissed : isPast && !isToday && !ev.completed;
                          const isDone = ev.completed;
                          return (
                            <span key={ev.id} className={`h-1.5 w-1.5 rounded-full ${isOverdue ? 'bg-rose-500 dark:bg-rose-500/20 dark:backdrop-blur-md dark:border dark:border-rose-500/30' : isDone ? 'bg-emerald-500 dark:bg-white/10 dark:border dark:border-border' : eventTypeConfig[ev.type].dotClass}`} />
                          );
                        })}
                        {dayEvents.length > 3 && <span className="text-[7px] text-muted-foreground">+{dayEvents.length - 3}</span>}
                      </div>
                      {/* Desktop: mini event pills */}
                      <div className="hidden sm:flex flex-col gap-0.5 mt-0.5 w-full px-0.5 overflow-hidden">
                        {dayEvents.slice(0, 2).map((ev) => {
                          const cfg = eventTypeConfig[ev.type];
                          // v127: a quiz is overdue when its window ended and it wasn't done
                          const quizMissed = ev.type === 'quiz' && !ev.completed && (ev.meta as { ended?: boolean } | null)?.ended === true;
                          const isOverdue = ev.type === 'quiz' ? quizMissed : isPast && !isToday && !ev.completed;
                          const isDone = ev.completed;
                          return (
                            <div key={ev.id} className={`flex items-center gap-1 rounded px-1 py-px ${
                              isOverdue ? 'bg-rose-100 dark:bg-rose-500/15' : isDone ? 'bg-emerald-100 dark:bg-white/10' : cfg.bgClass
                            } ${isDone ? 'opacity-60' : ''}`}>
                              <span className={`h-1 w-1 rounded-full shrink-0 ${isOverdue ? 'bg-rose-500 dark:bg-rose-500/20 dark:backdrop-blur-md dark:border dark:border-rose-500/30' : isDone ? 'bg-emerald-500 dark:bg-white/10 dark:border dark:border-border' : cfg.dotClass}`} />
                              <span className={`text-[9px] md:text-[10px] truncate leading-tight ${
                                isOverdue ? 'text-rose-700 dark:text-rose-300' : isDone ? 'text-emerald-700 dark:text-foreground line-through' : cfg.textClass
                              }`}>
                                {ev.title}
                              </span>
                            </div>
                          );
                        })}
                        {dayEvents.length > 2 && (
                          <span className="text-[8px] md:text-[9px] text-muted-foreground text-center">+{dayEvents.length - 2}</span>
                        )}
                      </div>
                    </>
                  )}
                </motion.button>
              );
            })}
          </div>
        ))}
      </div>
    );
  };

  // -------------------------------------------------------
  // Render: Week view
  // -------------------------------------------------------
  const renderWeekView = () => (
    <div className="space-y-2">
      {void tick}{/* re-evaluate running quiz badges on tick */}
      {weekDays.map((day) => {
        const dayEvents = eventsByDate[day.date] || [];
        const isPast = isDatePast(day.date);
        const isToday = isDateToday(day.date);
        const isSelected = selectedDate === day.date;
        return (
          <motion.div
            key={day.date}
            variants={itemVariants}
            onClick={() => setSelectedDate(day.date)}
            className={`rounded-xl border p-3 sm:p-4 cursor-pointer transition-all hover:shadow-sm ${
              isToday ? 'border-sky-300 dark:border-border bg-sky-50/50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm' :
              isSelected ? 'border-sky-200 dark:border-border bg-muted/30' :
              'border-border/50 bg-card hover:border-border'
            } ${isPast ? 'opacity-70' : ''}`}
          >
            <div className="flex items-center justify-between mb-2">
              <div className="flex items-center gap-2">
                <span className={`text-sm font-semibold ${isToday ? 'text-sky-700 dark:text-foreground' : 'text-foreground'}`}>{day.dayName}</span>
                <span className={`text-xs ${isToday ? 'text-sky-600 dark:text-foreground font-medium' : 'text-muted-foreground'}`}>{day.date}</span>
                {isToday && <span className="rounded-full bg-sky-600 px-1.5 py-0.5 text-[9px] font-bold text-white dark:bg-white/10 dark:border dark:border-border dark:text-foreground">{t('calendar.today')}</span>}
              </div>
              {dayEvents.length > 0 && <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground">{dayEvents.length}</span>}
            </div>
            {dayEvents.length === 0 ? (
              <p className="text-xs text-muted-foreground/60 py-2 text-center">{t('calendar.noEvents')}</p>
            ) : (
              <div className="space-y-1.5">
                {dayEvents.slice(0, 5).map((event) => {
                  const config = eventTypeConfig[event.type];
                  const isTodo = event.type === 'todo';
                  const todoId = isTodo ? event.id.replace('todo-', '') : null;
                  const todoMeta = isTodo ? event.meta as { priority?: TodoPriority } : null;
                  const priorityLabel = todoMeta?.priority ? priorityConfig[todoMeta.priority].label : null;
                  // v127: a quiz is overdue when its window ended and it wasn't done
                  const quizMissed = event.type === 'quiz' && !event.completed && (event.meta as { ended?: boolean } | null)?.ended === true;
                  const isOverdue = event.type === 'quiz' ? quizMissed : isPast && !isToday && !event.completed;

                  return (
                    <div key={event.id} className={`flex items-center gap-2 rounded-lg px-2 py-1.5 ${
                      isOverdue ? 'bg-rose-100 dark:bg-rose-500/15' : event.completed ? 'bg-emerald-100 dark:bg-white/10' : config.bgClass
                    } ${event.completed ? 'opacity-60' : ''}`}>
                      {isTodo && todoId ? (
                        <button
                          onClick={(e) => { e.stopPropagation(); handleToggleTodo(todoId, !!event.completed); }}
                          className="shrink-0 cursor-pointer hover:opacity-70 transition-opacity"
                          aria-label={event.completed ? 'Mark incomplete' : 'Mark complete'}
                        >
                          {event.completed ? (
                            <CheckCircle2 className={`h-3.5 w-3.5 text-emerald-500`} />
                          ) : isOverdue ? (
                            <AlertCircle className={`h-3.5 w-3.5 text-rose-500`} />
                          ) : (
                            <Circle className={`h-3.5 w-3.5 ${config.textClass}`} />
                          )}
                        </button>
                      ) : (
                        event.completed ? (
                          <CheckCircle2 className={`h-3.5 w-3.5 text-emerald-500`} />
                        ) : isOverdue ? (
                          <AlertCircle className={`h-3.5 w-3.5 text-rose-500`} />
                        ) : (
                          <EventIcon type={event.type} className={`h-3.5 w-3.5 ${config.textClass}`} />
                        )
                      )}
                      <span className={`text-xs font-medium truncate flex-1 ${
                        isOverdue ? 'text-rose-700 dark:text-rose-300' : event.completed ? 'text-emerald-700 dark:text-foreground line-through' : config.textClass
                      } ${event.completed && isTodo ? 'line-through' : ''}`}>
                        {priorityLabel && <span className="me-0.5">{priorityLabel}</span>}
                        {event.title}
                      </span>
                      {event.time && <span className="text-[10px] text-muted-foreground shrink-0">{formatEventTime(event.time, locale)}</span>}
                      {/* Status badge */}
                      {isOverdue && (
                        <span className="shrink-0 text-[8px] font-bold rounded-full px-1.5 py-0.5 bg-rose-500 text-white dark:bg-rose-500/20 dark:backdrop-blur-md dark:border dark:border-rose-500/30 dark:text-rose-300">{t('calendar.missed')}</span>
                      )}
                      {!isOverdue && !event.completed && event.type === 'quiz' && (() => {
                        const quizMeta = event.meta as { duration?: number; scheduled_date?: string; scheduled_time?: string } | null;
                        const running = isQuizEventRunning(quizMeta?.scheduled_date, quizMeta?.scheduled_time, quizMeta?.duration);
                        if (running) {
                          return (
                            <span className="shrink-0 text-[8px] font-bold rounded-full px-1.5 py-0.5 bg-emerald-500 text-white animate-pulse dark:bg-white/10 dark:border dark:border-border dark:text-foreground">
                              <span className="relative inline-flex h-1.5 w-1.5 me-0.5">
                                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-white opacity-75" />
                                <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-white" />
                              </span>
                              {t('calendar.inProgress')}
                            </span>
                          );
                        }
                        return <span className="shrink-0 text-[8px] font-bold rounded-full px-1.5 py-0.5 bg-amber-500 text-white dark:bg-white/10 dark:border dark:border-border dark:text-foreground">{t('calendar.upcoming')}</span>;
                      })()}
                      {!isPast && !event.completed && event.type !== 'quiz' && (
                        <span className={`shrink-0 text-[8px] font-bold rounded-full px-1.5 py-0.5 text-white ${event.type === 'assignment' ? 'bg-amber-500 dark:bg-white/10 dark:border dark:border-border' : event.type === 'lecture' ? 'bg-sky-500 dark:bg-white/10 dark:border dark:border-border' : event.type === 'poll' ? 'bg-violet-500 dark:bg-white/10 dark:border dark:border-border' : event.type === 'attendance' ? 'bg-teal-500 dark:bg-white/10 dark:border dark:border-border' : 'bg-sky-500 dark:bg-white/10 dark:border dark:border-border'}`}>{t('calendar.upcoming')}</span>
                      )}
                      {event.completed && (
                        <span className="shrink-0 text-[8px] font-bold rounded-full px-1.5 py-0.5 bg-emerald-500 text-white dark:bg-white/10 dark:border dark:border-border dark:text-foreground">{t('calendar.completed')}</span>
                      )}
                    </div>
                  );
                })}
                {dayEvents.length > 5 && <p className="text-[10px] text-muted-foreground text-center">+{dayEvents.length - 5}</p>}
              </div>
            )}
          </motion.div>
        );
      })}
    </div>
  );

  // -------------------------------------------------------
  // Render: Day detail panel (sidebar on desktop, below on mobile)
  // -------------------------------------------------------
  const renderDayDetail = () => {
    if (!selectedDate) return null;
    void tick; // re-evaluate running quiz badges on tick
    const dateObj = new Date(selectedDate + 'T00:00:00');
    const localeStr = locale === 'en' ? 'en-US' : 'ar-SA';
    const formattedDate = dateObj.toLocaleDateString(localeStr, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
    const isToday = isDateToday(selectedDate);
    const isPast = isDatePast(selectedDate) && !isToday;

    return (
      <div className="space-y-3" dir={direction}>
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-base sm:text-lg font-bold text-foreground">{formattedDate}</h3>
            {isToday && <span className="text-xs text-sky-600 dark:text-foreground font-medium">{t('calendar.today')}</span>}
          </div>
          <button onClick={() => setSelectedDate(null)} className="lg:hidden flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted transition-colors">
            <X className="h-4 w-4" />
          </button>
        </div>

        {selectedDayEvents.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-8 sm:py-12">
            <CalendarIcon className="h-10 w-10 text-muted-foreground/20 mb-3" />
            <p className="text-sm text-muted-foreground">{t('calendar.noEventsForDay')}</p>
          </div>
        ) : (
          <motion.div variants={containerVariants} initial="hidden" animate="visible" className="space-y-2 max-h-[50vh] lg:max-h-[60vh] overflow-y-auto custom-scrollbar">
            {selectedDayEvents.map((event) => {
              const config = eventTypeConfig[event.type];
              const eventTime = formatEventTime(event.time, locale);
              const isTodo = event.type === 'todo';
              const todoMeta = isTodo ? event.meta as { priority?: TodoPriority; category?: TodoCategory; todoId?: string } : null;
              const priorityInfo = todoMeta?.priority ? priorityConfig[todoMeta.priority] : null;
              const categoryInfo = todoMeta?.category ? categoryConfig[todoMeta.category] : null;
              const todoId = todoMeta?.todoId || (isTodo ? event.id.replace('todo-', '') : null);
              const isToggling = todoId ? togglingTodoId === todoId : false;
              // v127: a quiz is overdue when its window ended and it wasn't done
              const quizMissed = event.type === 'quiz' && !event.completed && (event.meta as { ended?: boolean } | null)?.ended === true;
              const isOverdue = event.type === 'quiz' ? quizMissed : isPast && !event.completed;

              return (
                <motion.div
                  key={event.id}
                  variants={itemVariants}
                  className={`flex items-start gap-3 rounded-xl border p-3 transition-all ${
                    isOverdue ? 'border-rose-200 dark:border-rose-500/30 bg-rose-50 dark:bg-rose-500/15' : event.completed ? 'border-emerald-200 dark:border-border bg-emerald-50 dark:bg-white/10' : config.borderClass + ' ' + config.bgClass
                  } ${event.completed ? 'opacity-70' : ''}`}
                >
                  {/* Todo: interactive checkbox | Others: static icon */}
                  {isTodo && todoId ? (
                    <button
                      onClick={() => handleToggleTodo(todoId, !!event.completed)}
                      disabled={isToggling}
                      className={`shrink-0 flex h-9 w-9 items-center justify-center rounded-lg ${
                        isOverdue ? 'bg-rose-100 dark:bg-rose-500/15 text-rose-600 dark:text-rose-300' : event.completed ? 'bg-emerald-100 dark:bg-white/10 text-emerald-600 dark:text-foreground' : config.bgClass + ' ' + config.textClass
                      } hover:opacity-80 transition-opacity cursor-pointer ${isToggling ? 'animate-pulse' : ''}`}
                      aria-label={event.completed ? t('todos.markIncomplete') || 'Mark incomplete' : t('todos.markComplete') || 'Mark complete'}
                    >
                      {event.completed ? (
                        <CheckCircle2 className="h-5 w-5 text-emerald-500" />
                      ) : isOverdue ? (
                        <AlertCircle className="h-5 w-5 text-rose-500" />
                      ) : (
                        <Circle className="h-5 w-5" />
                      )}
                    </button>
                  ) : (
                    <div className={`shrink-0 flex h-9 w-9 items-center justify-center rounded-lg ${
                      isOverdue ? 'bg-rose-100 dark:bg-rose-500/15 text-rose-600 dark:text-rose-300' : event.completed ? 'bg-emerald-100 dark:bg-white/10 text-emerald-600 dark:text-foreground' : config.bgClass + ' ' + config.textClass
                    }`}>
                      {event.completed ? (
                        <CheckCircle2 className="h-4 w-4 text-emerald-500" />
                      ) : isOverdue ? (
                        <AlertCircle className="h-4 w-4 text-rose-500" />
                      ) : (
                        <EventIcon type={event.type} className="h-4 w-4" />
                      )}
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-start justify-between gap-2">
                      <p className={`text-sm font-medium ${
                        isOverdue ? 'text-rose-700 dark:text-rose-300' : event.completed ? 'text-emerald-700 dark:text-foreground line-through' : config.textClass
                      } ${event.completed ? 'line-through' : ''}`}>{event.title}</p>
                      {/* Status badge */}
                      {isOverdue && (
                        <span className="shrink-0 text-[9px] font-bold rounded-full px-1.5 py-0.5 bg-rose-500 text-white dark:bg-rose-500/20 dark:backdrop-blur-md dark:border dark:border-rose-500/30 dark:text-rose-300">{t('calendar.missed')}</span>
                      )}
                      {event.completed && (
                        <span className="shrink-0 text-[9px] font-bold rounded-full px-1.5 py-0.5 bg-emerald-500 text-white dark:bg-white/10 dark:border dark:border-border dark:text-foreground">{t('calendar.completed')}</span>
                      )}
                      {!isOverdue && !event.completed && !isPast && event.type === 'quiz' && (() => {
                        const quizMeta = event.meta as { duration?: number; scheduled_date?: string; scheduled_time?: string } | null;
                        const running = isQuizEventRunning(quizMeta?.scheduled_date, quizMeta?.scheduled_time, quizMeta?.duration);
                        if (running) {
                          return (
                            <span className="shrink-0 text-[9px] font-bold rounded-full px-1.5 py-0.5 bg-emerald-500 text-white animate-pulse dark:bg-white/10 dark:border dark:border-border dark:text-foreground">
                              <span className="relative inline-flex h-1.5 w-1.5 me-0.5">
                                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-white opacity-75" />
                                <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-white" />
                              </span>
                              {t('calendar.inProgress')}
                            </span>
                          );
                        }
                        return <span className="shrink-0 text-[9px] font-bold rounded-full px-1.5 py-0.5 bg-amber-500 text-white dark:bg-white/10 dark:border dark:border-border dark:text-foreground">{t('calendar.upcoming')}</span>;
                      })()}
                      {!isOverdue && !event.completed && !isPast && event.type !== 'quiz' && (
                        <span className="shrink-0 text-[9px] font-bold rounded-full px-1.5 py-0.5 bg-sky-500 text-white dark:bg-white/10 dark:border dark:border-border dark:text-foreground">{t('calendar.upcoming')}</span>
                      )}

                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 mt-1">
                      <span className="flex items-center gap-1 text-[10px] text-muted-foreground">
                        <Clock className="h-3 w-3" />
                        {eventTime || t('calendar.allDay')}
                      </span>
                      {event.subject_name && (
                        <span className="text-[10px] text-muted-foreground bg-muted/50 rounded-full px-2 py-0.5">{event.subject_name}</span>
                      )}
                      {/* Todo: priority badge */}
                      {isTodo && priorityInfo && (
                        <span className={`inline-flex items-center gap-0.5 text-[10px] font-medium rounded-full px-1.5 py-0.5 ${priorityInfo.className}`}>
                          {priorityInfo.label} {t(`todos.${todoMeta!.priority}`)}
                        </span>
                      )}
                      {/* Todo: category badge */}
                      {isTodo && categoryInfo && todoMeta!.category && (
                        <span className={`inline-flex items-center gap-0.5 text-[10px] font-medium ${categoryInfo.className}`}>
                          {todoMeta!.category === 'task' ? t('todos.taskCat') : t(`todos.${todoMeta!.category}`)}
                        </span>
                      )}
                    </div>
                    {event.description && (
                      <p className="text-[10px] text-muted-foreground mt-1 line-clamp-2">{event.description}</p>
                    )}
                  </div>
                </motion.div>
              );
            })}
          </motion.div>
        )}
      </div>
    );
  };

  // -------------------------------------------------------
  // Main render
  // -------------------------------------------------------
  return (
    <motion.div variants={containerVariants} initial="hidden" animate="visible" className="space-y-0 -mx-4 sm:-mx-6 px-4 sm:px-6">
      {/* ============================================ */}
      {/* GRADIENT HEADER BANNER                       */}
      {/* ============================================ */}
      <motion.div variants={itemVariants} className="relative overflow-hidden rounded-2xl mb-4 sm:mb-6" style={{ background: 'linear-gradient(135deg, #0c4a6e 0%, #0369a1 40%, #0891b2 100%)' }}>
        {/* Decorative circles */}
        <div className="absolute -top-16 -start-16 h-48 w-48 rounded-full opacity-[0.07] bg-white" />
        <div className="absolute -bottom-12 -end-12 h-36 w-36 rounded-full opacity-[0.05] bg-white" />

        <div className="relative z-10 p-3 sm:p-6">
          {/* Top row: title + refresh */}
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-3">
              <div className="flex h-8 w-8 sm:h-12 sm:w-12 items-center justify-center rounded-xl bg-white/15 backdrop-blur-sm">
                <CalendarIcon className="h-4 w-4 sm:h-6 sm:w-6 text-white" />
              </div>
              <div>
                <h2 className="text-base sm:text-xl font-bold text-white">{t('calendar.title')}</h2>
                <p className="text-xs text-sky-200">{t('calendar.eventCount', { count: totalEvents })}</p>
              </div>
            </div>
            <button
              onClick={fetchEvents}
              disabled={loading}
              className="flex h-9 w-9 items-center justify-center rounded-lg bg-white/10 hover:bg-white/20 text-white transition-colors"
              aria-label={t('calendar.refresh')}
            >
              <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>

          {/* Navigation row */}
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2 mb-3">
            {/* Row 1 on mobile: Month navigation */}
            <div className="flex items-center justify-center gap-2">
              <button onClick={goToPrevMonth} className="flex h-8 w-8 items-center justify-center rounded-lg bg-white/10 hover:bg-white/20 text-white transition-colors" aria-label={t('calendar.prevMonth')}>
                <ChevronLeft className={`h-4 w-4 ${isRTL ? 'rotate-180' : ''}`} />
              </button>
              <h3 className="text-base sm:text-lg font-bold text-white min-w-[100px] sm:min-w-[140px] text-center">{monthName}</h3>
              <button onClick={goToNextMonth} className="flex h-8 w-8 items-center justify-center rounded-lg bg-white/10 hover:bg-white/20 text-white transition-colors" aria-label={t('calendar.nextMonth')}>
                <ChevronRight className={`h-4 w-4 ${isRTL ? 'rotate-180' : ''}`} />
              </button>
            </div>
            {/* Row 2 on mobile: Today + view toggle */}
            <div className="flex items-center justify-center gap-1.5">
              <button onClick={goToToday} className="rounded-lg bg-white/15 hover:bg-white/25 px-3 py-1.5 text-xs font-medium text-white transition-colors">
                {t('calendar.today')}
              </button>
              <div className="flex rounded-lg bg-white/10 p-0.5">
                <button onClick={() => setViewMode('month')} className={`rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors ${viewMode === 'month' ? 'bg-white/20 text-white' : 'text-white/60 hover:text-white'}`}>
                  <LayoutGrid className="h-3.5 w-3.5" />
                </button>
                <button onClick={() => setViewMode('week')} className={`rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors ${viewMode === 'week' ? 'bg-white/20 text-white' : 'text-white/60 hover:text-white'}`}>
                  <List className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </div>

          {/* Filter chips */}
          {renderFilters()}

          {/* Color Legend */}
          <div className="flex flex-wrap items-center gap-2 mt-2 pt-2 border-t border-white/10">
            <span className="text-[10px] text-sky-200 font-medium">{t('calendar.legend')}:</span>
            <div className="flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-rose-500 shrink-0 dark:bg-rose-500/20 dark:backdrop-blur-md dark:border dark:border-rose-500/30" />
              <span className="text-[10px] text-sky-200/80">{t('calendar.legendMissed')}</span>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-emerald-500 shrink-0 dark:bg-white/10 dark:border dark:border-border" />
              <span className="text-[10px] text-sky-200/80">{t('calendar.legendCompleted')}</span>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-amber-500 shrink-0 dark:bg-white/10 dark:border dark:border-border" />
              <span className="text-[10px] text-sky-200/80">{t('calendar.legendUpcoming')}</span>
            </div>
          </div>
        </div>
      </motion.div>

      {/* ============================================ */}
      {/* CALENDAR BODY: grid + detail panel            */}
      {/* ============================================ */}
      {loading ? (
        <div className="flex items-center justify-center py-20">
          <MascotLoader kind="book" size={96} />
        </div>
      ) : (
        <motion.div variants={itemVariants} className="flex flex-col lg:flex-row gap-4">
          {/* Calendar grid - full width on mobile, left side on desktop */}
          <div className="flex-1 min-w-0 bg-card rounded-2xl border p-3 sm:p-4 shadow-sm">
            {viewMode === 'month' ? renderMonthView() : renderWeekView()}
          </div>

          {/* Day detail panel - below on mobile/tablet, right sidebar on desktop */}
          <div className="lg:w-[340px] xl:w-[380px] shrink-0">
            {selectedDate ? (
              <div className="bg-card rounded-2xl border p-2 sm:p-4 shadow-sm sm:sticky top-4">
                {renderDayDetail()}
              </div>
            ) : (
              <div className="bg-card rounded-2xl border p-6 shadow-sm hidden lg:flex flex-col items-center justify-center text-center min-h-[200px]">
                <CalendarIcon className="h-10 w-10 text-muted-foreground/20 mb-3" />
                <p className="text-sm text-muted-foreground">{t('calendar.noEventsForDay')}</p>
              </div>
            )}
          </div>
        </motion.div>
      )}
    </motion.div>
  );
}

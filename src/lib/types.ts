import type { AnnouncementAudience } from '@/lib/announcement-audience';

// =====================================================
// AttenDo - TypeScript Type Definitions
// =====================================================

export type UserRole = 'student' | 'teacher' | 'admin' | 'superadmin' | 'registration_agent';

export type UserStatus = 'online' | 'away' | 'busy' | 'offline' | 'invisible';

export type AccountStatus = 'pending_verification' | 'pending' | 'active' | 'suspended';

export interface UserProfile {
  id: string;
  email: string;
  name: string;
  username?: string;
  role: UserRole;
  account_status?: AccountStatus;
  phone?: string | null;          // v73: phone number for OTP verification
  phone_verified?: boolean;       // v73: whether the phone was OTP-verified
  show_email?: boolean;           // v237: owner allows others to see their email
  show_phone?: boolean;           // v237: owner allows others to see their phone
  show_stats?: boolean;           // v237: owner allows others to see their counters
  profile_visibility?: Record<string, boolean>; // v238: per-item visibility for visitors
  teacher_code?: string;
  student_code?: string | null;
  avatar_url?: string | null;
  title_id?: string | null;
  is_admin?: boolean;
  fcm_token?: string | null;
  gender?: string | null;
  locale?: string | null;
  status?: UserStatus;
  created_at: string;
  updated_at: string;
}

export interface TeacherStudentLink {
  id: string;
  teacher_id: string;
  student_id: string;
  status: 'pending' | 'approved' | 'rejected';
  created_at: string;
}

export interface Summary {
  id: string;
  user_id: string;
  title: string;
  original_content: string;
  summary_content: string;
  subject_id?: string | null; // FIX #5: Optional link to subject
  source_file_type?: 'pdf' | 'docx' | 'pptx' | 'txt' | null; // Source file type
  source_file_url?: string | null; // URL to the uploaded source file in Supabase Storage
  created_at: string;
  updated_at?: string; // Optional — used by versions history (fallback: created_at)
}

export interface QuizQuestion {
  type: 'mcq' | 'boolean' | 'completion' | 'matching';
  question: string;
  options?: string[];
  correctAnswer?: string;
  pairs?: { key: string; value: string }[];
  // v136: difficulty level the question was generated/labelled with
  difficulty?: QuestionDifficulty | null;
}

export interface Quiz {
  id: string;
  user_id: string;
  title: string;
  duration?: number;
  scheduled_date?: string;
  scheduled_time?: string;
  summary_id?: string;
  questions: QuizQuestion[];
  show_results?: boolean;
  show_review?: boolean;
  allow_retake?: boolean;
  shuffle_questions?: boolean;
  /** v145: when > 1 and the quiz has more than 5 questions, questions are shown N per page. */
  questions_per_page?: number | null;
  is_finished?: boolean;
  /** Students with a score older than this cannot retake (re-exam for those who did not take it). */
  reexam_only_new_since?: string | null;
  /** Official exam: the student confirms with the phone fingerprint at start and submit (flag only, never blocks). */
  require_bio?: boolean;
  require_face?: boolean;
  subject_id?: string;
  // v63: LMS enhancements — quiz gating
  pass_threshold?: number | null; // 0-100 percentage required to pass; null = no gate
  lesson_id?: string | null;      // Optional link to a specific lesson
  unit_id?: string | null;        // Optional link to a specific unit
  is_gate?: boolean;              // When true, this quiz gates progression
  gate_mode?: 'warn' | 'next_lesson' | 'next_unit' | null; // What a gate blocks; default warn
  hide_key_on_retake?: boolean | null;      // Do not send the answer key while a retake is open
  enforce_duration?: boolean | null;        // Refuse a submit after the duration, timed on the server
  strict_completion?: boolean | null;       // Exact-match grading for completion answers
  allow_edit_with_attempts?: boolean | null; // Allow changing questions after attempts exist
  // v136: difficulty strategy metadata (informational — question-level difficulty lives on each question)
  difficulty_mode?: QuizDifficultyMode | null; // level used for generation, or 'mixed'
  content_scope?: QuizContentScope | null;     // 'file_only' | 'beyond_file' (beyond allowed at every level, anchored to the content's topic)
  created_at: string;
}

export interface UserAnswer {
  questionIndex: number;
  type: string;
  answer: string | Record<string, string>;
  isCorrect: boolean;
}

export interface Score {
  id: string;
  student_id: string;
  teacher_id: string;
  quiz_id: string;
  quiz_title: string;
  score: number;
  total: number;
  user_answers: UserAnswer[];
  completed_at: string;
  bio_start_verified?: boolean | null;
  bio_submit_verified?: boolean | null;
  face_verified?: boolean | null;
}

// =====================================================
// Subjects & Lectures
// =====================================================

export interface Category {
  id: string;
  teacher_id: string;
  name_ar: string;
  name_en: string;
  color?: string;
  created_at: string;
}

export interface Subject {
  id: string;
  teacher_id: string;
  name: string;
  description?: string;
  color?: string;
  join_code?: string;
  level?: string;      // الفرقة / السنة الدراسية (الفرقة الأولى، الفرقة الثانية...)
  sub_level?: string;  // المستوى الدراسي (المستوى الأول، المستوى الثاني)
  category_id?: string | null;
  thumbnail_url?: string | null;
  term_label?: string | null;  // v217: teacher's own word for the course (مقرر/مادة/كورس...); null = platform default
  is_paused?: boolean;
  price?: number;       // v69: course price in EGP (server-side source of truth)
  currency?: string;    // v69: ISO 4217 currency code (default 'EGP')
  subscription_open?: boolean;  // v66: whether new subscriptions are allowed
  created_at: string;
  updated_at: string;
  // Joined data
  co_teachers?: SubjectTeacher[];
  is_co_teacher?: boolean;
  category?: Category | null;
}

export interface SubjectTeacher {
  id: string;
  subject_id: string;
  teacher_id: string;
  role: 'owner' | 'co_teacher';
  added_by: string;
  created_at: string;
  // Joined data
  teacher_name?: string;
  teacher_avatar_url?: string | null;
  teacher_title_id?: string | null;
  teacher_gender?: string | null;
}

export interface SubjectStudent {
  id: string;
  subject_id: string;
  student_id: string;
  status: 'pending' | 'approved' | 'rejected';
  created_at: string;
}

export interface Lecture {
  id: string;
  subject_id: string;
  title: string;
  description?: string;
  lecture_date?: string;
  created_at: string;
  updated_at: string;
}

export interface LectureNote {
  id: string;
  lecture_id: string;
  user_id: string;
  content: string;
  visibility: 'public' | 'private' | 'sticky';
  created_at: string;
  updated_at: string;
}

// =====================================================
// Lessons
// =====================================================

export type LessonStatus = 'draft' | 'published';

export interface Lesson {
  id: string;
  subject_id: string;
  title: string;
  content_json: Record<string, unknown> | null;
  content_html: string | null;
  status: LessonStatus;
  published_at: string | null;
  published_json: Record<string, unknown> | null;
  order_index: number;
  created_by: string;
  created_at: string;
  updated_at: string;
  // v63: LMS enhancements — units & gating
  unit_id?: string | null;          // Optional link to a LessonUnit
  order_within_unit?: number;       // Order within the unit (0 if no unit)
  pass_threshold?: number | null;   // 0-100 percentage required to "pass" this lesson; null = no gate
  // v100: estimated time
  estimated_minutes?: number | null;
  // v102: full LMS feature parity
  video_url?: string | null;            // External video URL (YouTube/Vimeo/MP4)
  video_id?: string | null;             // FK to subject_videos
  summary?: string | null;              // Short abstract
  objectives?: string[] | Record<string, unknown>[];  // Learning objectives
  due_date?: string | null;
  available_from?: string | null;
  available_until?: string | null;
  prerequisite_lesson_id?: string | null;
  duration_seconds?: number | null;
  tags?: string[];
  is_free_preview?: boolean;
  instructor_notes?: string | null;
  transcript?: string | null;
}

// =====================================================
// Lesson Units (Modules) — v63
// =====================================================

export interface LessonUnit {
  id: string;
  subject_id: string;
  title: string;
  description?: string | null;
  order_index: number;
  pass_threshold: number | null;  // 0-100; required to advance to next unit
  is_published: boolean;          // false → invisible to students (draft)
  is_enabled: boolean;            // v98: false → visible but LOCKED (students can't open)
  created_by: string;
  created_at: string;
  updated_at: string;
  // Joined data
  lesson_count?: number;
  lessons?: Lesson[];
}

// =====================================================
// Lesson Progress — v63: student tracking per lesson
// =====================================================

export type LessonProgressStatus = 'not_started' | 'in_progress' | 'completed' | 'failed' | 'locked';

export interface LessonFailurePoint {
  question_id?: string;
  attempt_at: string;
  score: number;
  message?: string;
}

export interface LessonProgress {
  id: string;
  student_id: string;
  lesson_id: string;
  subject_id: string;
  unit_id?: string | null;
  status: LessonProgressStatus;
  score?: number | null;
  max_score?: number | null;
  score_percentage?: number | null;
  attempts: number;
  failed_attempts: number;
  time_spent_sec: number;
  last_position?: Record<string, unknown> | null;
  failure_points?: LessonFailurePoint[] | null;
  started_at?: string | null;
  completed_at?: string | null;
  last_accessed_at: string;
  created_at: string;
  updated_at: string;
  // Joined data
  lesson_title?: string;
  unit_title?: string;
  student_name?: string;
  student_email?: string;
  student_avatar?: string | null;
}

// Aggregated unit progress (read-only view)
export interface UnitProgressSummary {
  student_id: string;
  unit_id: string;
  subject_id: string;
  unit_title: string;
  unit_pass_threshold: number | null;
  total_lessons_attempted: number;
  lessons_completed: number;
  lessons_failed: number;
  avg_score: number | null;
  total_failed_attempts: number;
  last_accessed: string;
}

// =====================================================
// Files & Sharing
// =====================================================

export interface UserFile {
  id: string;
  user_id: string;
  file_name: string;
  file_type: string;
  file_size: number;
  file_url: string;
  storage_path?: string; // Supabase Storage path for direct SDK access (more reliable than public URL)
  assignment_id?: string;
  visibility?: 'public' | 'private';
  folder_id?: string | null; // FK to user_folders — null means root level
  created_at: string;
  updated_at: string;
}

export interface UserFolder {
  id: string;
  user_id: string;
  name: string;
  parent_folder_id: string | null;
  visibility?: 'public' | 'private';
  created_at: string;
}

export interface FileShare {
  id: string;
  file_id: string;
  shared_by: string;
  shared_with: string;
  permission: 'view' | 'edit' | 'download';
  created_at: string;
}

export interface SubjectFile {
  id: string;
  subject_id: string;
  uploaded_by: string;
  file_name: string;
  file_type: string;
  file_size: number;
  file_url: string;
  description?: string;
  category?: string;
  visibility?: 'public' | 'private';
  user_file_id?: string | null;
  created_at: string;
}

// =====================================================
// Videos & Video Comments
// =====================================================

export interface SubjectVideo {
  id: string;
  subject_id: string;
  uploaded_by: string;
  title: string;
  description?: string;
  video_url: string;
  video_type: string;
  video_size: number;
  thumbnail_url?: string;
  duration?: number;
  view_count: number;
  comments_enabled: boolean;
  /** The lesson this video is assigned to (v103 column). NULL = library video. */
  lesson_id?: string | null;
  /** The video's place among the parts of its lesson (v283). */
  sort_order?: number;
  /** When the video was assigned to its lesson (v283). NULL = library video. */
  assigned_at?: string | null;
  /** Hidden videos stay assigned but are not shown to students (v284). */
  is_visible?: boolean;
  created_at: string;
  updated_at: string;
  uploader_name?: string;
}

export interface VideoComment {
  id: string;
  video_id: string;
  user_id: string;
  content: string;
  created_at: string;
  updated_at: string;
  is_flagged?: boolean;
  flagged_at?: string | null;
  flagged_by?: string | null;
  user_name?: string;
  user_avatar?: string;
  user_role?: string;
  user_title_id?: string | null;
  user_gender?: string | null;
}

// =====================================================
// Assignments & Submissions
// =====================================================

export interface Assignment {
  id: string;
  subject_id: string;
  teacher_id: string;
  title: string;
  description?: string;
  due_date?: string;
  max_score: number;
  allow_file_submission: boolean;
  show_grade: boolean;
  created_at: string;
  updated_at: string;
}

export interface Submission {
  id: string;
  assignment_id: string;
  student_id: string;
  content?: string;
  file_id?: string;
  score?: number;
  feedback?: string;
  status: 'submitted' | 'graded' | 'returned';
  submitted_at: string;
  graded_at?: string;
}

// =====================================================
// Attendance
// =====================================================

export interface AttendanceSession {
  id: string;
  lecture_id: string;
  teacher_id: string;
  subject_id: string;
  status: 'active' | 'ended';
  started_at: string;
  ended_at?: string | null;
  teacher_latitude?: number | null;
  teacher_longitude?: number | null;
  teacher_accuracy?: number | null;
  teacher_location_captured_at?: string | null;
  created_at: string;
  updated_at: string;
}

export type AttendanceStatus = 'present' | 'late' | 'partial' | 'absent';

export interface AttendanceRecord {
  id: string;
  session_id: string;
  student_id: string;
  attendance_status?: AttendanceStatus; // 'present' (default), 'late', 'partial', 'absent'
  checked_in_at: string;
  student_latitude?: number | null;
  student_longitude?: number | null;
  check_in_method?: 'qr' | 'gps' | 'manual' | null;
  bio_verified?: boolean | null; // true: passed fingerprint on an enrolled phone; false: checked in without it; null: n/a
  created_at: string;
}

// =====================================================
// Notifications
// =====================================================

export type NotificationType = 'assignment' | 'grade' | 'enrollment' | 'file' | 'file_request' | 'system' | 'attendance' | 'link_request' | 'lecture' | 'chat' | 'report' | 'poll' | 'team_message' | 'quiz' | 'payout';

export interface DBNotification {
  id: string;
  user_id: string;
  type: NotificationType;
  title: string;
  message: string;
  read: boolean;
  link?: string | null;
  created_at: string;
}

// =====================================================
// User Sessions (Security)
// =====================================================

export interface UserSession {
  id: string;
  user_id: string;
  device_fingerprint: string;
  ip_address?: string | null;
  location?: string | null;
  is_active: boolean;
  last_activity: string;
  created_at: string;
}

// =====================================================
// Banned Users
// =====================================================

export interface BannedUser {
  id: string;
  email: string;
  banned_at: string;
  reason?: string;
  user_id?: string | null;
  ban_until?: string | null;
  banned_by?: string | null;
  is_active?: boolean;
  // Joined data (populated in admin dashboard)
  user_name?: string;
  banned_by_name?: string;
}

// =====================================================
// File Requests
// =====================================================

export interface FileRequest {
  id: string;
  file_id: string;
  requester_id: string;
  owner_id: string;
  description?: string | null;
  status: 'pending' | 'approved' | 'rejected';
  created_at: string;
  updated_at: string;
  // Joined data
  file_name?: string;
  requester_name?: string;
  owner_name?: string;
}

// =====================================================
// Announcements
// =====================================================

export interface Announcement {
  id: string;
  title: string;
  content: string;
  is_active: boolean;
  priority: 'low' | 'normal' | 'high' | 'urgent';
  created_by?: string;
  created_at: string;
  updated_at: string;
}

// =====================================================
// Platform Announcements (Full-screen celebrations/alerts)
// =====================================================

export type PlatformAnnouncementType = 'celebration' | 'announcement' | 'alert' | 'maintenance';
export type PlatformAnnouncementLocation = 'login' | 'dashboard' | 'everywhere';
export type PlatformAnnouncementSize = 'fullscreen' | 'banner' | 'popup';

export interface PlatformAnnouncement {
  id: string;
  title: string;
  message: string;
  title_en?: string | null;
  message_en?: string | null;
  type: PlatformAnnouncementType;
  image_url?: string | null;
  bg_color: string;
  icon: string;
  display_location: PlatformAnnouncementLocation;
  display_size: PlatformAnnouncementSize;
  audience: AnnouncementAudience;
  start_at: string;
  end_at?: string | null;
  is_active: boolean;
  created_by?: string | null;
  views_count: number;
  created_at: string;
  updated_at: string;
}

export interface PlatformAnnouncementView {
  id: string;
  announcement_id: string;
  user_id?: string | null;
  viewed_at: string;
}

// App navigation state
export type AppPage =
  | 'auth'
  | 'student-dashboard'
  | 'teacher-dashboard'
  | 'admin-dashboard'
  | 'agent-portal'
  | 'quiz'
  | 'summary'
  | 'profile';

export type StudentSection = 'dashboard' | 'subjects' | 'summaries' | 'quizzes' | 'files' | 'assignments' | 'attendance' | 'teachers' | 'chat' | 'settings' | 'notifications' | 'tracking' | 'videos' | 'reports' | 'todos' | 'calendar' | 'subscriptionHistory' | 'grades' | 'coins';
export type TeacherSection = 'dashboard' | 'subjects' | 'summaries' | 'students' | 'files' | 'assignments' | 'attendance' | 'analytics' | 'chat' | 'settings' | 'notifications' | 'tracking' | 'questionBank' | 'videos' | 'reports' | 'todos' | 'calendar' | 'scormLibrary' | 'registration' | 'pendingOrders' | 'financialManagement' | 'cheatAlerts' | 'coins';
export type AdminSection = 'scormLibrary' | 'dashboard' | 'goals' | 'visits' | 'users' | 'subjects' | 'reports' | 'announcements' | 'platformAnnouncements' | 'banned' | 'institution' | 'chat' | 'settings' | 'comments' | 'complaints' | 'notifications' | 'performanceTracking' | 'financialManagement' | 'dataManagement' | 'paidServices' | 'pendingEnrollments' | 'legalPolicies' | 'sendNotification' | 'downloads' | 'devices' | 'auditLog' | 'sharedLabs' | 'guardians' | 'supervisorPermissions';

// -------------------------------------------------------
// Todo List
// -------------------------------------------------------
export type TodoPriority = 'task' | 'medium' | 'low';
export type TodoCategory = 'study' | 'assignment' | 'task' | 'personal';
export type TodoSource = 'auto' | 'manual';

export interface UserTodo {
  id: string;
  user_id: string;
  title: string;
  description?: string | null;
  priority: TodoPriority;
  category: TodoCategory;
  due_date?: string | null;
  subject_id?: string | null;
  subject_name?: string | null;
  source: TodoSource;
  completed: boolean;
  completed_at?: string | null;
  created_at: string;
  updated_at: string;
  /** For auto-todos: name of the teacher who created the quiz/assignment */
  teacher_name?: string | null;
  /** For auto-quiz todos: scheduled_time (HH:mm) */
  scheduled_time?: string | null;
  /** For auto-quiz todos: duration in minutes */
  duration?: number | null;
  /** For auto-todos: type of auto-generated item */
  autoType?: 'quiz' | 'assignment';
  /** For auto-assignment todos: whether the student has submitted */
  submissionStatus?: 'submitted' | 'not_submitted' | null;
}

// -------------------------------------------------------
// Sticky Notes (app-level floating notes)
// -------------------------------------------------------
export interface StickyNoteData {
  id: string;
  user_id: string;
  subject_id?: string | null;
  content: string;
  color: string;
  position_x: number;
  position_y: number;
  width?: number;
  height?: number;
  is_minimized: boolean;
  created_at: string;
  updated_at: string;
}

// -------------------------------------------------------
// Polls
// -------------------------------------------------------
export type PollType = 'vote' | 'rating' | 'open';
export type PollStatus = 'active' | 'closed';

export interface Poll {
  id: string;
  subject_id: string;
  created_by: string;
  question: string;
  description?: string | null;
  type: PollType;
  is_anonymous: boolean;
  hide_results?: boolean;
  status: PollStatus;
  closes_at?: string | null;
  created_at: string;
  updated_at: string;
  creator_name?: string;
  total_responses?: number;
  user_has_responded?: boolean;
}

export interface PollOption {
  id: string;
  poll_id: string;
  option_text: string;
  sort_order: number;
  response_count?: number;
}

export interface PollResponse {
  id: string;
  poll_id: string;
  option_id?: string | null;
  user_id: string;
  response_text?: string | null;
  rating_value?: number | null;
  created_at: string;
}

// -------------------------------------------------------
// Calendar Events (aggregated from multiple sources)
// -------------------------------------------------------
export type CalendarEventType = 'lecture' | 'quiz' | 'assignment' | 'todo' | 'poll' | 'attendance';

export interface CalendarEvent {
  id: string;
  type: CalendarEventType;
  title: string;
  description?: string | null;
  date: string;           // ISO date string (YYYY-MM-DD)
  time?: string | null;   // HH:mm or ISO datetime
  subject_id?: string | null;
  subject_name?: string | null;
  color: string;          // Tailwind color class
  icon?: string;          // Lucide icon name
  completed?: boolean;
  meta?: Record<string, unknown>; // extra data per type
}

// API response types
export interface ApiResponse<T = unknown> {
  success: boolean;
  data?: T;
  error?: string;
}

export interface GenerateSummaryResponse {
  summary: string;
  extractedText?: string;
}

export interface GenerateQuizResponse {
  questions: QuizQuestion[];
}

export interface EvaluateAnswerResponse {
  isCorrect: boolean;
}

// =====================================================
// Question Bank
// =====================================================

// v136: difficulty strategy types
export type QuestionDifficulty = 'easy' | 'medium' | 'hard' | 'very_hard';
export type QuizDifficultyMode = QuestionDifficulty | 'mixed';
export type QuizContentScope = 'file_only' | 'beyond_file';

export interface QuestionBank {
  id: string;
  teacher_id: string;
  subject_id: string;
  name: string;
  description?: string | null;
  created_at: string;
  updated_at: string;
  // v136: duplicate protection toggle (defaults to true)
  dedup_enabled?: boolean;
  // Joined data
  subject_name?: string;
  question_count?: number;
}

export interface BankQuestion {
  id: string;
  bank_id: string;
  type: 'mcq' | 'boolean' | 'completion' | 'matching';
  question: string;
  options?: string[] | null;        // for mcq
  correct_answer?: string | null;   // for mcq/boolean/completion
  pairs?: { key: string; value: string }[] | null; // for matching
  difficulty?: QuestionDifficulty | null;
  category?: string | null;
  // v136: normalized-text fingerprint used for fast duplicate detection
  fingerprint?: string | null;
  created_at: string;
}

// =====================================================
// Course Page Types
// =====================================================

// Course page tab types
export type CourseTab = 'overview' | 'lectures' | 'notes' | 'files' | 'videos' | 'exams' | 'assignments' | 'chat' | 'students' | 'teams' | 'polls' | 'lessons' | 'scorm' | 'questionBank';

// Extended lecture type with attendance info
export interface LectureWithAttendance extends Lecture {
  attendance_session?: AttendanceSession | null;
  attendance_count?: number;
  total_students?: number;
  teacher_name?: string;
  student_checked_in?: boolean;
}

// Attendance record with student profile info
export interface AttendanceRecordWithStudent extends AttendanceRecord {
  student_name?: string;
  student_email?: string;
  student_avatar?: string | null;
}

// Lecture note with author info
export interface LectureNoteWithAuthor extends LectureNote {
  author_name?: string;
}

// =====================================================
// Chat Types
// =====================================================

export interface Conversation {
  id: string;
  type: 'group' | 'individual';
  subjectId?: string | null;
  title?: string | null;
  createdAt: string;
  updatedAt: string;
  lastReadAt?: string | null;
  lastMessage?: ChatMessageInfo | null;
  unreadCount: number;
  otherParticipant?: UserProfile | null;
}

export interface ChatMessageInfo {
  id: string;
  sender_id: string;
  content: string;
  created_at: string;
}

export interface ChatMessage {
  id: string;
  sender_id: string;
  content: string;
  created_at: string;
  /** One image or one one-minute video carried by the message (v345). */
  attachment_path?: string | null;
  attachment_type?: 'image' | 'video' | null;
  attachment_mime?: string | null;
  attachment_name?: string | null;
  attachment_size?: number | null;
  attachment_duration_seconds?: number | null;
  attachment_url?: string | null;
  is_deleted?: boolean;
  is_edited?: boolean;
  edited_at?: string | null;
  conversationId?: string;
  conversation_id?: string;
  sender?: {
    id: string;
    name: string;
    email: string;
    avatar_url?: string | null;
    title_id?: string | null;
    gender?: string | null;
    role?: string | null;
  } | null;
}

// =====================================================
// Reports & Complaints
// =====================================================

export type ReportTargetType = 'comment' | 'message' | 'user' | 'other' | 'support';
export type ReportStatus = 'pending' | 'in_progress' | 'resolved' | 'dismissed';
export type ReportResponseAction = 'reply' | 'forward' | 'resolve' | 'dismiss' | 'reopen' | 'block' | 'warn' | 'message_reporter' | 'message_reported' | 'return' | 'objection';

export interface Report {
  id: string;
  report_number: string;
  reporter_id: string;
  target_type: ReportTargetType;
  target_id?: string | null;
  reason: string;
  description?: string | null;
  status: ReportStatus;
  assigned_to?: string | null;
  created_at: string;
  updated_at: string;
  target_content?: string | null;
  reporter_count?: number;
  reopen_count?: number;
  attachments?: { url: string; name: string; type: string }[];
  // Joined data
  reporter?: {
    id: string;
    name: string;
    email: string;
    avatar_url?: string | null;
    role?: string;
    gender?: string | null;
    title_id?: string | null;
  } | null;
  assigned_user?: {
    id: string;
    name: string;
    email: string;
    avatar_url?: string | null;
    role?: string;
    gender?: string | null;
    title_id?: string | null;
  } | null;
  target_user?: {
    id: string;
    name: string;
    email: string;
    avatar_url?: string | null;
    role?: string;
    gender?: string | null;
    title_id?: string | null;
    report_count?: number;
  } | null;
  responses?: ReportResponse[];
  messages?: ReportMessage[];
}

export interface ReportResponse {
  id: string;
  report_id: string;
  responder_id: string;
  action: ReportResponseAction;
  actor_role?: string | null;
  content?: string | null;
  forwarded_to?: string | null;
  created_at: string;
  // Joined data
  responder?: {
    id: string;
    name: string;
    email: string;
    avatar_url?: string | null;
    role?: string;
    gender?: string | null;
    title_id?: string | null;
  } | null;
  forwarded_to_user?: {
    id: string;
    name: string;
    email: string;
    avatar_url?: string | null;
    role?: string;
    gender?: string | null;
    title_id?: string | null;
  } | null;
}

export interface ReportMessage {
  id: string;
  report_id: string;
  sender_id: string;
  recipient_type: 'reporter' | 'reported';
  recipient_id: string;
  content: string;
  message_type: 'info' | 'warning' | 'auto';
  attachments?: { url: string; name: string; type: string }[];
  created_at: string;
  // Joined data
  sender?: {
    id: string;
    name: string;
    email: string;
    avatar_url?: string | null;
    role?: string;
    gender?: string | null;
    title_id?: string | null;
  } | null;
}

export interface TeacherSupervisorLink {
  id: string;
  teacher_id: string;
  supervisor_id: string;
  is_primary: boolean;
  created_at: string;
  // Joined data
  teacher?: {
    id: string;
    name: string;
    email: string;
    avatar_url?: string | null;
    role?: string;
  } | null;
  supervisor?: {
    id: string;
    name: string;
    email: string;
    avatar_url?: string | null;
    role?: string;
  } | null;
}

// Student performance data for student profile
export interface StudentPerformance {
  student: UserProfile;
  scores: Score[];
  attendance_records: AttendanceRecord[];
  total_sessions: number;
  attended_sessions: number;
  attendance_percentage: number;
  average_score: number;
  submissions: Submission[];
}



/** A row of public.scores, as the course students tab reads it. */
export type QuizScoreRow = {
  score: number;
  total: number;
  quiz_title?: string | null;
  completed_at?: string | null;
};

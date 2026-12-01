-- v201: indexes for ~5000 users. Idempotent. Rollback: supabase/migrations/v201_scale_indexes.rollback.sql
CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA extensions;

-- Foreign keys that had no covering index
CREATE INDEX IF NOT EXISTS idx_device_accounts_user_id ON public.device_accounts (user_id);
CREATE INDEX IF NOT EXISTS idx_device_registry_lab_id ON public.device_registry (lab_id);
CREATE INDEX IF NOT EXISTS idx_device_registry_owner_id ON public.device_registry (owner_id);
CREATE INDEX IF NOT EXISTS idx_report_audit_log_actor_id ON public.report_audit_log (actor_id);
CREATE INDEX IF NOT EXISTS idx_payments_confirmed_by ON public.payments (confirmed_by);
CREATE INDEX IF NOT EXISTS idx_subject_teachers_added_by ON public.subject_teachers (added_by);
CREATE INDEX IF NOT EXISTS idx_global_section_unlocks_created_by ON public.global_section_unlocks (created_by);
CREATE INDEX IF NOT EXISTS idx_admin_notification_log_sender_id ON public.admin_notification_log (sender_id);
CREATE INDEX IF NOT EXISTS idx_app_devices_user_id ON public.app_devices (user_id);

-- Main query paths (list newest first per owner, admin lists, search)
CREATE INDEX IF NOT EXISTS idx_users_created_at ON public.users (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_users_role_created_at ON public.users (role, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_users_phone ON public.users (phone) WHERE phone IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_users_name_trgm ON public.users USING gin (name extensions.gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_users_email_trgm ON public.users USING gin (email extensions.gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_notifications_user_created ON public.notifications (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_student_created ON public.orders (student_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_created_at ON public.orders (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_scores_student_completed ON public.scores (student_id, completed_at DESC);
CREATE INDEX IF NOT EXISTS idx_scores_completed_at ON public.scores (completed_at DESC);
CREATE INDEX IF NOT EXISTS idx_messages_conv_created ON public.messages (conversation_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_subject_students_student_status ON public.subject_students (student_id, status);
CREATE INDEX IF NOT EXISTS idx_quizzes_subject_id ON public.quizzes (subject_id);
-- notify_quiz_schedule() runs every minute: let it find only the quizzes still waiting for a notice
CREATE INDEX IF NOT EXISTS idx_quizzes_pending_notice ON public.quizzes (id)
  WHERE scheduled_date IS NOT NULL AND COALESCE(is_finished, false) = false
    AND (start_notified_at IS NULL OR reminder_notified_at IS NULL);

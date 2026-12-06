-- v240: allow the refund-request notification types.
--
-- v239 shipped the refund-request flow but the notifications table still had a
-- closed CHECK on `type`. Every insert with 'refund_request' (new request ->
-- teacher + admins) or 'refund_request_result' (review -> student) failed the
-- constraint, so those notifications were never stored (and the failure raised
-- the "فشل إرسال الإشعارات (bulk-insert)" ops alert).
--
-- Rollback: v240_refund_request_notification_type_rollback.sql

ALTER TABLE public.notifications DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE public.notifications ADD CONSTRAINT notifications_type_check
  CHECK (type IN (
    'assignment', 'grade', 'enrollment', 'file', 'file_request',
    'system', 'attendance', 'link_request', 'lecture', 'chat',
    'report', 'poll', 'team_message', 'quiz', 'payout',
    'refund_request', 'refund_request_result'
  ));

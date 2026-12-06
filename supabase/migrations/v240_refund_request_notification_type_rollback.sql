-- Rollback of v240 (only valid while no refund_request rows exist, or delete them first):
DELETE FROM public.notifications WHERE type IN ('refund_request', 'refund_request_result');
ALTER TABLE public.notifications DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE public.notifications ADD CONSTRAINT notifications_type_check
  CHECK (type IN (
    'assignment', 'grade', 'enrollment', 'file', 'file_request',
    'system', 'attendance', 'link_request', 'lecture', 'chat',
    'report', 'poll', 'team_message', 'quiz', 'payout'
  ));

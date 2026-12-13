-- v315: a plan that is switched off cannot carry the course's default mark.
--
-- The default mark decides the price. A plan that is switched off is not for sale, so a mark left
-- on it points at something nobody can buy: the resolver already skips it and prices from the next
-- active plan, but the teacher still sees «الخطة الأساسية» on a closed plan. This clears those
-- marks so the screen and the price agree, and the API now refuses to create a new one (a plan
-- cannot be switched off while it holds the mark, unless the same request drops the mark).
--
-- Safe to re-run: it only touches rows that are both inactive and marked.
--
-- ROLLBACK: see supabase/migrations/v315_clear_default_on_inactive_plan_rollback.sql

UPDATE public.subject_subscription_plans
   SET is_default = false,
       updated_at = now()
 WHERE is_active = false
   AND is_default = true;

COMMENT ON COLUMN public.subject_subscription_plans.is_default IS
  'The plan the course is priced by. One per course (partial unique index); a switched-off plan cannot hold it. No mark means the first active plan by sort_order.';

-- Rollback for v315. The cleared marks cannot be restored from the data (the previous holder of
-- each mark is not recorded), so the rollback only restores the column comment. The API rule that
-- refuses to switch off a marked plan lives in code and is reverted with it.
COMMENT ON COLUMN public.subject_subscription_plans.is_default IS
  'The plan the course is priced by. One per course (partial unique index); no mark means the first active plan by sort_order, as before.';

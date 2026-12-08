-- Rollback for v255_guard_composite_payment_ref.sql
--
-- Removes the payments guard trigger. The route-level binding checks in
-- src/app/api/student/orders/verify-after-redirect/route.ts stay in place
-- either way — this only removes the database-level refusal.

DROP TRIGGER IF EXISTS payments_guard_composite_ref ON public.payments;
DROP FUNCTION IF EXISTS public.payments_guard_composite_ref();

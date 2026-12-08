-- =============================================================
-- cleanup_test_financial_data.sql
-- One-off: remove the test money movements before launch.
--
-- RUN ONLY AFTER a verified dump:
--   docs/restore.md → take a dump, restore it into a clean PostgreSQL 17
--   and compare the row counts of every table below. If the restore is short
--   by even one row, stop.
--
-- What it deletes: every financial movement (orders, payments, ledger, fees,
-- refunds + requests + recoveries, teacher payouts + entries + audit, teacher
-- debits, webhook events, Paymob statement imports, gateway audit log), the
-- enrollments those payments created, and the two QA accounts with everything
-- of theirs.
--
-- What it keeps on purpose:
--   * `users` rows that are not the two QA accounts — including
--     migom8225@gmail.com, whose movements are deleted but whose account stays
--     (it may be a real person; deleting an account is hard to undo).
--   * `subjects` (the courses themselves), `teacher_payout_methods`
--     (the teacher's real payout destination) and their audit logs.
--   * `platform_expenses` (nothing test-only in there; it is empty today).
--
-- After it runs: the finance dashboard reads zero for every period, and
-- `financial_events` is empty — run `backfill_financial_events()` only once
-- real money exists again.
-- =============================================================

BEGIN;

-- Rows that point at the financial tables (children first: the FKs are RESTRICT).
DELETE FROM public.refund_recoveries;
DELETE FROM public.teacher_debits;
DELETE FROM public.refund_requests;
DELETE FROM public.refunds;
-- financial_events is append-only (reject triggers on UPDATE/DELETE/TRUNCATE).
-- The whole book it mirrors is being deleted, so it is emptied too; the only
-- sanctioned way is to disable its triggers for this one transaction. The
-- verified dump keeps all 18 events. Re-run backfill_financial_events() only
-- once real money exists again.
ALTER TABLE public.financial_events DISABLE TRIGGER USER;
DELETE FROM public.financial_events;
ALTER TABLE public.financial_events ENABLE TRIGGER USER;
DELETE FROM public.financial_ledger;
DELETE FROM public.payments;
DELETE FROM public.order_fees;
DELETE FROM public.orders;
DELETE FROM public.teacher_payout_ledger_entries;
DELETE FROM public.teacher_payout_audit_log;
DELETE FROM public.teacher_payouts;
DELETE FROM public.payment_gateway_audit_log;
DELETE FROM public.payment_webhook_events;
DELETE FROM public.paymob_statement_imports;

-- Enrollments that only existed because of those payments.
DELETE FROM public.subject_students;

-- The QA accounts themselves, in the app table and in auth.
DELETE FROM public.users  WHERE email IN ('qa-paymob@attendo-qa.test', 'qa-inapp-sheet@attendo-qa.test');
DELETE FROM auth.users  WHERE email IN ('qa-paymob@attendo-qa.test', 'qa-inapp-sheet@attendo-qa.test');

COMMIT;

-- Verify (all zeros):
--   select count(*) from public.orders;              -- 0
--   select count(*) from public.payments;            -- 0
--   select count(*) from public.financial_ledger;    -- 0
--   select count(*) from public.subject_students;    -- 0
--   select count(*) from public.financial_events;    -- 0
--   select count(*) from public.users;               -- 3 (superadmin, teacher, migom8225)

-- Rollback for v253_manual_activation_requests.sql
--
-- Drops the request table the feature reads and writes. Anything teachers
-- filed while the feature was live goes with it; export the table first if
-- the requests are still needed for the record.
--
-- The activation path itself is untouched by this rollback: approving a
-- request only ever called activate_subscription_after_payment, so removing
-- the table returns the app to the pre-v253 behaviour.

drop table if exists public.manual_activation_requests;

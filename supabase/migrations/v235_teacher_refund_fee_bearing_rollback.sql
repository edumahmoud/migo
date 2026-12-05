-- Rollback for v235: drop the per-teacher refund-fee-bearing flag.
-- Refunds already created keep their recorded split; only new refunds stop
-- reading the column.
alter table public.users drop column if exists bears_refund_gateway_fee;

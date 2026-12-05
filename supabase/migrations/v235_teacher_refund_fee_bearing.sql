-- v235: does this teacher bear the payment-gateway fee when a course is refunded?
--
-- The refund fee model used to follow who performed the refund (teacher/agent →
-- the teacher paid the gateway fee, platform → the platform did). It is now an
-- agreement per teacher: when this flag is true the teacher bears the gateway
-- fee on every refund of their sales, whoever performs it; when false the
-- platform bears it in both cases.
--
-- Default false = the platform bears it, which is the safer default for a
-- teacher who has not agreed to anything.
--
-- Historical safety: refunds already created keep their recorded
-- teacher_part/platform_part, and existing teacher_debits rows are untouched.
-- Only refunds created after the change read this column.
alter table public.users
  add column if not exists bears_refund_gateway_fee boolean not null default false;

comment on column public.users.bears_refund_gateway_fee is
  'v235: when true the teacher bears the gateway fee on refunds of their sales, whoever performs the refund. Default false = platform bears it.';

-- v245: get_financial_summary must agree with the dashboard's own maths.
--
-- The RPC aggregated financial_ledger on its own, with two mistakes that made the
-- transaction log (سجل العمليات) disagree with the finance dashboard (نظرة عامة) for the
-- same period:
--
--   1. It summed platform_share and teacher_share over EVERY row, refunded ones included.
--      A refunded sale is not income — the money went back to the student. On December 2026
--      that reported حصة المعلمين 1,552.50 while the dashboard reported 720.00.
--   2. net_platform_revenue subtracted the whole gateway fee from platform_share. In the
--      "deducted" fee mode platform_share is already net of the platform's share of that
--      fee, so the fee was charged twice: 494.74 instead of 229.12 on the same data.
--
-- Now:
--   * shares (platform + teacher) are counted on paid/settled rows only;
--   * gateway fees are still counted on every row — a refunded order's fee was charged at
--     payment time and the gateway never gives it back;
--   * net_platform_revenue = platform income − the gateway fees borne on refunded orders,
--     which is exactly what lib/finance/statement.ts computes (platformGross − refundFees).
--     Platform expenses live in platform_expenses and are subtracted by the dashboard, not here.
--
-- The counts are unchanged.

CREATE OR REPLACE FUNCTION public.get_financial_summary(
  p_from_date  TIMESTAMPTZ DEFAULT NULL,
  p_to_date    TIMESTAMPTZ DEFAULT NULL,
  p_teacher_id UUID        DEFAULT NULL,
  p_subject_id UUID        DEFAULT NULL,
  p_gateway_id UUID        DEFAULT NULL,
  p_status     TEXT        DEFAULT NULL
) RETURNS JSONB
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT jsonb_build_object(
    'total_gross',           COALESCE(SUM(gross_amount), 0),
    'total_platform_share',  COALESCE(SUM(platform_share) FILTER (WHERE status IN ('paid', 'settled')), 0),
    'total_teacher_share',   COALESCE(SUM(teacher_share)  FILTER (WHERE status IN ('paid', 'settled')), 0),
    'total_gateway_fees',    COALESCE(SUM(gateway_fee), 0),
    'net_platform_revenue',
        COALESCE(SUM(platform_share) FILTER (WHERE status IN ('paid', 'settled')), 0)
      - COALESCE(SUM(gateway_fee)    FILTER (WHERE status IN ('refunded', 'reversed')), 0),
    'transaction_count',     COUNT(*),
    'paid_count',            COUNT(*) FILTER (WHERE status = 'paid'),
    'settled_count',         COUNT(*) FILTER (WHERE status = 'settled'),
    'refunded_count',        COUNT(*) FILTER (WHERE status = 'refunded'),
    'reversed_count',        COUNT(*) FILTER (WHERE status = 'reversed'),
    'pending_count',         COUNT(*) FILTER (WHERE status = 'pending'),
    'failed_count',          COUNT(*) FILTER (WHERE status = 'failed')
  )
  FROM public.financial_ledger
  WHERE (p_from_date IS NULL OR created_at >= p_from_date)
    AND (p_to_date   IS NULL OR created_at <  p_to_date)
    AND (p_teacher_id IS NULL OR teacher_id = p_teacher_id)
    AND (p_subject_id IS NULL OR subject_id = p_subject_id)
    AND (p_gateway_id IS NULL OR gateway_id = p_gateway_id)
    AND (p_status     IS NULL OR status     = p_status);
$$;

-- CREATE OR REPLACE keeps the existing grants (service_role only); re-state the intent
-- so a fresh environment applying this file alone ends up with the same permissions.
REVOKE EXECUTE ON FUNCTION public.get_financial_summary(
  TIMESTAMPTZ, TIMESTAMPTZ, UUID, UUID, UUID, TEXT
) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.get_financial_summary(
  TIMESTAMPTZ, TIMESTAMPTZ, UUID, UUID, UUID, TEXT
) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_financial_summary(
  TIMESTAMPTZ, TIMESTAMPTZ, UUID, UUID, UUID, TEXT
) TO service_role;

-- =============================================================
-- v100: a payout can withhold part of the ledger it settles
-- =============================================================
-- A teacher who owes the platform (a refund of an already-settled share, or a
-- gateway fee he bore) gets that debt taken off the TRANSFER, never off the
-- ledger: the refund already removed the share from eligibility, so a
-- withheld-but-unsettled ledger row would become claimable again the moment the
-- debt closes and the teacher would be paid twice for the same refund.
--
-- `amount` stays the money that moves. `withheld_amount` is the part of the
-- settled ledger that pays debts instead. The ledger a payout consumes is
-- `amount + withheld_amount`, so both integrity checks below move with it.
--
-- ROLLBACK:
--   ALTER TABLE public.teacher_payouts DROP CONSTRAINT IF EXISTS teacher_payouts_withheld_non_negative;
--   ALTER TABLE public.teacher_payouts DROP COLUMN IF EXISTS withheld_amount;
--   -- then re-apply the two functions exactly as they are in v82_teacher_payouts.sql
--   -- (check_payout_ledger_integrity and protect_payout_immutability).
--   Rows already written keep their `amount` (the money that moved), so dropping
--   the column does not change any figure a teacher or the statement sees.

ALTER TABLE public.teacher_payouts
  ADD COLUMN IF NOT EXISTS withheld_amount NUMERIC(12,2) NOT NULL DEFAULT 0;

ALTER TABLE public.teacher_payouts
  DROP CONSTRAINT IF EXISTS teacher_payouts_withheld_non_negative;
ALTER TABLE public.teacher_payouts
  ADD CONSTRAINT teacher_payouts_withheld_non_negative CHECK (withheld_amount >= 0);

-- =============================================================
-- TRIGGER B: check_payout_ledger_integrity() — the cumulative cap moves to
--            amount + withheld_amount
-- =============================================================
CREATE OR REPLACE FUNCTION public.check_payout_ledger_integrity()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_payout        RECORD;
  v_ledger        RECORD;
  v_cumulative    NUMERIC(12,2);
BEGIN
  -- ── Concurrency safety: advisory lock ──
  -- Serializes concurrent INSERTs for the same payout_id.
  -- Without this, two transactions could both read the same SUM
  -- and both pass the cumulative check, then both INSERT,
  -- making SUM > payout.amount.
  PERFORM pg_advisory_xact_lock(hashtext('payout_link:' || NEW.payout_id::text));

  -- Fetch + lock the payout row
  SELECT amount, currency, teacher_id, status, COALESCE(withheld_amount, 0) AS withheld_amount
    INTO v_payout
  FROM public.teacher_payouts
  WHERE id = NEW.payout_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Linked payout_id % does not exist', NEW.payout_id;
  END IF;

  IF v_payout.status != 'pending' THEN
    RAISE EXCEPTION 'Cannot link ledger entries to payout % — status is % (must be pending)',
      NEW.payout_id, v_payout.status;
  END IF;

  -- Teacher ownership: link teacher_id = payout teacher_id
  IF NEW.teacher_id != v_payout.teacher_id THEN
    RAISE EXCEPTION 'Teacher ID mismatch: link teacher_id=% does not match payout teacher_id=%',
      NEW.teacher_id, v_payout.teacher_id;
  END IF;

  -- Currency consistency: link currency = payout currency
  IF NEW.currency != v_payout.currency THEN
    RAISE EXCEPTION 'Currency mismatch: link currency=% does not match payout currency=%',
      NEW.currency, v_payout.currency;
  END IF;

  -- Fetch + lock the ledger row
  SELECT teacher_id, currency, teacher_share
    INTO v_ledger
  FROM public.financial_ledger
  WHERE id = NEW.ledger_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Linked ledger_id % does not exist', NEW.ledger_id;
  END IF;

  -- Teacher ownership: link teacher_id = ledger teacher_id
  IF NEW.teacher_id != v_ledger.teacher_id THEN
    RAISE EXCEPTION 'Teacher ownership violation: link teacher_id=% does not match ledger teacher_id=%',
      NEW.teacher_id, v_ledger.teacher_id;
  END IF;

  -- Currency consistency: link currency = ledger currency
  IF NEW.currency != v_ledger.currency THEN
    RAISE EXCEPTION 'Currency mismatch: link currency=% does not match ledger currency=%',
      NEW.currency, v_ledger.currency;
  END IF;

  -- Amount integrity: amount_settled <= teacher_share
  IF NEW.amount_settled > v_ledger.teacher_share THEN
    RAISE EXCEPTION 'Amount settled % exceeds ledger entry teacher_share %',
      NEW.amount_settled, v_ledger.teacher_share;
  END IF;

  -- Amount integrity: cumulative SUM <= payout.amount
  SELECT COALESCE(SUM(amount_settled), 0) INTO v_cumulative
  FROM public.teacher_payout_ledger_entries
  WHERE payout_id = NEW.payout_id;

  -- v100: the ledger a payout consumes is the money sent PLUS what it withholds
  -- to clear the teacher's open debts. Withholding off the transfer only would
  -- leave that part claimable again once the debt closes (paid twice for one refund).
  IF v_cumulative + NEW.amount_settled > v_payout.amount + v_payout.withheld_amount THEN
    RAISE EXCEPTION 'Cumulative amount settled % + new % = % exceeds payout amount % (plus % withheld)',
      v_cumulative, NEW.amount_settled, v_cumulative + NEW.amount_settled, v_payout.amount, v_payout.withheld_amount;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_check_payout_ledger_integrity ON public.teacher_payout_ledger_entries;
CREATE TRIGGER trg_check_payout_ledger_integrity
  BEFORE INSERT ON public.teacher_payout_ledger_entries
  FOR EACH ROW
  EXECUTE FUNCTION public.check_payout_ledger_integrity();

-- =============================================================
-- TRIGGER C: protect_payout_immutability() — completion needs
--            SUM(linked) = amount + withheld_amount
-- =============================================================
CREATE OR REPLACE FUNCTION public.protect_payout_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_linked NUMERIC(12,2);
BEGIN
  -- Snapshot columns ALWAYS immutable (not just after status leaves 'pending')
  IF NEW.payout_method_type != OLD.payout_method_type
     OR NEW.payout_method_display_label != OLD.payout_method_display_label
     OR NEW.payout_method_masked != OLD.payout_method_masked THEN
    RAISE EXCEPTION 'Snapshot fields are immutable after payout creation';
  END IF;

  -- Amount ALWAYS immutable (no payout-edit workflow)
  IF NEW.amount != OLD.amount THEN
    RAISE EXCEPTION 'Amount is immutable after payout creation';
  END IF;

  -- v100: what the payout withholds is fixed at creation too
  IF NEW.withheld_amount != OLD.withheld_amount THEN
    RAISE EXCEPTION 'Withheld amount is immutable after payout creation';
  END IF;

  -- Status transition validation
  IF NEW.status != OLD.status THEN
    IF OLD.status = 'pending' AND NEW.status NOT IN ('processing', 'cancelled') THEN
      RAISE EXCEPTION 'Invalid status transition: pending → % (allowed: processing, cancelled)',
        NEW.status;
    ELSIF OLD.status = 'processing' AND NEW.status NOT IN ('completed', 'failed') THEN
      RAISE EXCEPTION 'Invalid status transition: processing → % (allowed: completed, failed)',
        NEW.status;
    ELSIF OLD.status = 'completed' THEN
      RAISE EXCEPTION 'Invalid status transition: completed is terminal — cannot transition to %',
        NEW.status;
    ELSIF OLD.status = 'failed' AND NEW.status != 'pending' THEN
      RAISE EXCEPTION 'Invalid status transition: failed → % (allowed: pending for retry)',
        NEW.status;
    ELSIF OLD.status = 'cancelled' THEN
      RAISE EXCEPTION 'Invalid status transition: cancelled is terminal — cannot transition to %',
        NEW.status;
    END IF;
  END IF;

  -- Completion integrity: SUM(linked amount_settled) = payout.amount
  IF NEW.status = 'completed' AND OLD.status != 'completed' THEN
    SELECT COALESCE(SUM(amount_settled), 0) INTO v_linked
    FROM public.teacher_payout_ledger_entries
    WHERE payout_id = NEW.id;

    -- v100: the links cover the money sent plus the withheld part.
    IF v_linked != NEW.amount + COALESCE(NEW.withheld_amount, 0) THEN
      RAISE EXCEPTION 'Cannot complete payout: linked amount % does not equal payout amount % plus % withheld (full settlement required)',
        v_linked, NEW.amount, COALESCE(NEW.withheld_amount, 0);
    END IF;
  END IF;

  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_payout_immutability ON public.teacher_payouts;
CREATE TRIGGER trg_protect_payout_immutability
  BEFORE UPDATE ON public.teacher_payouts
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_payout_immutability();

REVOKE EXECUTE ON FUNCTION public.check_payout_ledger_integrity() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.check_payout_ledger_integrity() FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_payout_ledger_integrity() TO service_role;
REVOKE EXECUTE ON FUNCTION public.protect_payout_immutability() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.protect_payout_immutability() FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.protect_payout_immutability() TO service_role;

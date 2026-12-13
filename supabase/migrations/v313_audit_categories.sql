-- v313: every audit event carries the category the admin filters by.
--
-- Until now the category was a domain ("user", "finance", "enrollment"), so the log could not be
-- filtered by what actually happened. This classifies each row by its action code: approvals,
-- rejections, creations, edits, deletions, permission changes, sign-in, and the older domain
-- categories stay for rows whose action carries no such verb.
--
-- The list and its labels live in src/lib/audit/categories.ts; this CASE is the same rules on the
-- storage side. Adding a category means changing both.
--
-- The trigger is named to sort before trg_audit_events_chain, because that trigger hashes the row
-- including its category: classification has to happen first or the chain would not verify.
--
-- ROLLBACK: see supabase/migrations/v313_audit_categories_rollback.sql

CREATE OR REPLACE FUNCTION public.audit_classify_category() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  NEW.category := CASE
    WHEN NEW.action IN ('admin_grant_enrollment', 'supervisor_capabilities.updated', 'user.role_changed')
      THEN CASE WHEN NEW.action = 'admin_grant_enrollment' THEN 'approval' ELSE 'permissions' END
    WHEN NEW.action = 'audit.integrity_checked' THEN 'system'
    WHEN NEW.action = 'audit.retention_purge' THEN 'deletion'
    WHEN NEW.action ~* 'capabilit|permission|role_changed' THEN 'permissions'
    WHEN NEW.action ~* 'reject|refus|declin|cancel' THEN 'rejection'
    WHEN NEW.action ~* 'approv|accept' THEN 'approval'
    WHEN NEW.action ~* 'execut|settle|payout|payment|refund|ledger|fee|invoice' THEN 'finance'
    WHEN NEW.action ~* 'created|insert|added|registered' THEN 'creation'
    WHEN NEW.action ~* 'deleted|removed|purge' THEN 'deletion'
    WHEN NEW.action ~* 'updated|changed|enabled|disabled|activated|deactivated|banned|unbanned|status' THEN 'edit'
    WHEN NEW.action ~* 'login|logout|sign_?in|sign_?out|session|mfa|otp' THEN 'auth'
    ELSE NEW.category
  END;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_audit_events_00_classify ON public.audit_events;
CREATE TRIGGER trg_audit_events_00_classify BEFORE INSERT ON public.audit_events
  FOR EACH ROW EXECUTE FUNCTION public.audit_classify_category();

COMMENT ON FUNCTION public.audit_classify_category() IS
  'Sets audit_events.category from the action code so the log can be filtered by what happened. Runs before the hash chain trigger so the stored hash covers the final category.';

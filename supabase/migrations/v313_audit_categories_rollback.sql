-- Rollback of v313: drop the classifier so categories stay whatever the writer set.
DROP TRIGGER IF EXISTS trg_audit_events_00_classify ON public.audit_events;
DROP FUNCTION IF EXISTS public.audit_classify_category();

-- Rollback for v132_agent_sections_restructure.sql
-- Restores the validator that was live before v132: it only checked that
-- allowed_sections is a JSON array of non-empty strings, without a fixed list of
-- section ids. That is the state the database was in when v132 was written.

begin;

create or replace function public.validate_agent_allowed_sections()
returns trigger as $$
DECLARE n int;
BEGIN
  IF NEW.allowed_sections IS NULL THEN RETURN NEW; END IF;
  IF jsonb_typeof(NEW.allowed_sections) <> 'array' THEN
    RAISE EXCEPTION 'allowed_sections must be a JSON array or NULL';
  END IF;
  SELECT count(*) INTO n FROM jsonb_array_elements(NEW.allowed_sections) AS e
   WHERE jsonb_typeof(e) <> 'string' OR e::text = '""';
  IF n > 0 THEN
    RAISE EXCEPTION 'allowed_sections array must contain only non-empty strings';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

commit;

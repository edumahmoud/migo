ALTER TABLE public.institution_settings DROP COLUMN IF EXISTS visits_hidden_countries;
DROP VIEW IF EXISTS public.page_visits_visible;
-- Re-apply v286_visits_city_country.sql, v278_visits_periods.sql and v294_visits_series_split.sql
-- to point the functions back at the table.

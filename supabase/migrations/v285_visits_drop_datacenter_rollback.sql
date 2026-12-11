-- Rollback of v285: put datacenter rows back into the count.
--
-- They stay on the row as a note (filter_reason='datacenter') and are counted
-- again, which is how v277 left them.
UPDATE public.page_visits
SET filtered = false
WHERE filter_reason = 'datacenter';

-- The rows v285 marked as legacy datacenter traffic are counted again.
UPDATE public.page_visits
SET filtered = false,
    filter_reason = NULL
WHERE filter_reason = 'legacy-datacenter';

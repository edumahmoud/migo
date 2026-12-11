-- v285: a datacenter address is not a visitor.
--
-- v277 marked datacenter visits with filter_reason='datacenter' but still
-- counted them, on the reasoning that a person on a VPN looks the same. In
-- practice the rows that came through were Vercel's own fetches, crawlers that
-- hide their user-agent and our test browser — they showed up as New York,
-- San Jose and Seattle visits in the dashboard (11 Dec). Mahmoud: «شيلهم
-- وماتحطهمش».
--
-- The classifier now returns filtered:true for a hosting address, so new rows
-- are excluded at write time. This migration reclassifies the ones already
-- stored, so the numbers on the page drop them too. Nothing is deleted.
--
-- Rollback: v285_visits_drop_datacenter_rollback.sql
-- 1. Rows the classifier already called a datacenter: leave them out now.
UPDATE public.page_visits
SET filtered = true
WHERE filter_reason = 'datacenter'
  AND NOT filtered;

-- 2. Rows written before v277 carry no verdict at all (a visit never stored the
--    user-agent or the IP, on purpose, so it cannot be re-judged). The ones
--    from outside Egypt are the old bot and test traffic — the same New York /
--    San Jose / Seattle rows that were still on the page. They are marked so
--    the display drops them too; the row and its country stay.
UPDATE public.page_visits
SET filtered = true,
    filter_reason = 'legacy-datacenter'
WHERE filter_reason IS NULL
  AND country IS NOT NULL
  AND country <> 'EG';

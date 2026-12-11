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
UPDATE public.page_visits
SET filtered = true
WHERE filter_reason = 'datacenter'
  AND NOT filtered;

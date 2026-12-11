-- v279: a datacenter address is a note, not an exclusion.
--
-- Mahmoud's call: a real visitor behind a VPN or a company network looks exactly
-- like a hosting address, and losing them is worse than counting a bot. Rows that
-- were excluded only because of the network are counted again and keep the mark.
--
-- Rollback: v279_datacenter_not_filtered_rollback.sql
UPDATE public.page_visits
   SET filtered = false
 WHERE filtered = true AND filter_reason = 'datacenter';

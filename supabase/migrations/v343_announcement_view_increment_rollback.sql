-- Rollback for v343: drop the RPC. The route logs the failure and leaves the
-- counter alone rather than falling back to a read-then-update.

begin;

drop function if exists public.increment_platform_announcement_views(uuid);

commit;

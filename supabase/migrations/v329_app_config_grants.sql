-- SEC-02 hygiene: app_config carries platform settings and has RLS enabled with no
-- policies, so it already denies every request from anon and authenticated. The
-- table grants, however, are wider than the table needs: anon holds SELECT, and
-- authenticated holds SELECT/INSERT/UPDATE/DELETE. Those grants are inert today
-- only because no policy exists; the day someone adds one, they become live.
--
-- The application never reads app_config through a user session — every read goes
-- through the service role — so the grants can simply go.

begin;

revoke all on table public.app_config from anon;
revoke all on table public.app_config from authenticated;

commit;

-- ============================================================
-- v343: the atomic increment the announcement view route already calls
-- ============================================================
-- /api/platform-announcements POST prefers an RPC called
-- increment_platform_announcement_views, and that function never existed, so every
-- view fell through to a read-then-update in the route — two concurrent views could
-- read the same value and lose one.
--
-- views_count means distinct signed-in viewers: the route only calls this after a
-- view row was actually inserted, and the unique index on
-- (announcement_id, user_id) is what makes "distinct" true.
--
-- Login-screen reach is NOT counted today. The route writes no view row for an
-- anonymous caller, so an announcement shown on the login screen reports zero.
-- Counting it properly needs a visitor identifier to dedupe against; until one
-- exists, that number would be opens, not people, and is deliberately left out.
-- ============================================================

begin;

create or replace function public.increment_platform_announcement_views(announcement_id_input uuid)
returns void
language sql
security definer
set search_path = public
as $$
  update public.platform_announcements
     set views_count = coalesce(views_count, 0) + 1
   where id = announcement_id_input;
$$;

comment on function public.increment_platform_announcement_views(uuid) is
  'Atomically bumps platform_announcements.views_count by one. Called only after a new per-user view row was inserted, so the counter is distinct viewers.';

revoke all on function public.increment_platform_announcement_views(uuid) from public, anon, authenticated;
grant execute on function public.increment_platform_announcement_views(uuid) to service_role;

commit;

-- Rollback of v322: drops the adaptive slice entirely. Nothing else references these tables,
-- so removing them returns the app to exactly what it was.
drop trigger if exists units_sync_skill_title on public.units;
drop trigger if exists lessons_sync_skill_title on public.lessons;
drop trigger if exists units_ensure_skill on public.units;
drop trigger if exists lessons_ensure_skill on public.lessons;
drop function if exists public.sync_skill_title();
drop function if exists public.ensure_unit_skill();
drop function if exists public.ensure_lesson_skill();
drop table if exists public.skill_mastery;
drop table if exists public.subject_adaptive_settings;
drop table if exists public.skills;

-- Rollback for v179
drop trigger if exists trg_institution_logo_apk_build on public.institution_settings;
drop function if exists public.trg_institution_logo_apk_build();
delete from vault.secrets where name = 'gh_apk_dispatch_token';

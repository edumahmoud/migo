-- v179: rebuild and publish the Android APK when the institution logo changes.
-- Applied live. Needs a Supabase Vault secret named gh_apk_dispatch_token
-- (GitHub fine-grained token, Actions read/write on edumahmoud/attendo-mobile only).
-- The token itself is NOT stored in this repo.
-- The workflow waits for caches, compares the logo hash with the last release and skips if unchanged.
create or replace function public.trg_institution_logo_apk_build() returns trigger
language plpgsql security definer set search_path = public, vault, extensions as $f$
declare tok text;
begin
  if tg_op = 'INSERT' or new.logo_url is distinct from old.logo_url then
    select decrypted_secret into tok from vault.decrypted_secrets where name = 'gh_apk_dispatch_token' limit 1;
    if tok is not null then
      perform net.http_post(
        url := 'https://api.github.com/repos/edumahmoud/attendo-mobile/actions/workflows/android.yml/dispatches',
        headers := jsonb_build_object('Authorization', 'Bearer ' || tok, 'Accept', 'application/vnd.github+json', 'User-Agent', 'attendo-db', 'X-GitHub-Api-Version', '2022-11-28'),
        body := jsonb_build_object('ref', 'main', 'inputs', jsonb_build_object('if_logo_changed', 'true')));
    end if;
  end if;
  return new;
exception when others then
  return new;
end $f$;

drop trigger if exists trg_institution_logo_apk_build on public.institution_settings;
create trigger trg_institution_logo_apk_build after insert or update on public.institution_settings
  for each row execute function public.trg_institution_logo_apk_build();

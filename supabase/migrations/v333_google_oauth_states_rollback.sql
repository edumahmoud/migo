-- Rollback for v333
drop function if exists public.claim_google_oauth_state(text);
drop table if exists public.google_oauth_states;

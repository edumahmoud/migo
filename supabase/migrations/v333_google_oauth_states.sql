-- ============================================================
-- v333: single-use store for Google OAuth `state` nonces
-- ============================================================
-- The Google linking callback must only store tokens for the authenticated
-- user, and each authorization round may be redeemed once. Nonces are written
-- by the server (service role) and claimed atomically on callback.
-- ============================================================

create table if not exists public.google_oauth_states (
  nonce text primary key,
  user_id uuid not null references public.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz
);

create index if not exists google_oauth_states_expires_at_idx
  on public.google_oauth_states (expires_at);

alter table public.google_oauth_states enable row level security;

-- No policies: service role only.
revoke all on public.google_oauth_states from anon;
revoke all on public.google_oauth_states from authenticated;

comment on table public.google_oauth_states is
  'Single-use nonces for the Google OAuth linking flow (v333). Service role only.';

-- Atomic single-use claim. Returns true only for the first successful claim.
create or replace function public.claim_google_oauth_state(p_nonce text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_claimed int;
begin
  update public.google_oauth_states
     set used_at = now()
   where nonce = p_nonce
     and used_at is null
     and expires_at > now();
  get diagnostics v_claimed = row_count;
  return v_claimed = 1;
end;
$$;

revoke all on function public.claim_google_oauth_state(text) from public;
revoke all on function public.claim_google_oauth_state(text) from anon;
revoke all on function public.claim_google_oauth_state(text) from authenticated;

-- Telegram-code two-factor (all roles). Applied via the Supabase SQL editor.
create table if not exists public.user_tg_2fa (user_id uuid primary key references public.users(id) on delete cascade, enabled_at timestamptz not null default now());
create table if not exists public.tg_2fa_sessions (session_id text primary key, user_id uuid not null references public.users(id) on delete cascade, verified_at timestamptz not null default now());
create index if not exists idx_tg_2fa_sessions_user on public.tg_2fa_sessions(user_id);
alter table public.user_tg_2fa enable row level security;
alter table public.tg_2fa_sessions enable row level security;

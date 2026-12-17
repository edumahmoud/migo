-- ============================================================
-- v342: the durable AI cache the code has always expected
-- ============================================================
-- src/lib/ai/cache.ts reads and writes a table called ai_cache and catches every
-- error with «Table might not exist yet — that's OK». The table never existed, so
-- the cache silently degraded to the in-process LRU: a second identical request
-- only hit the cache if it landed on the same server instance, and nothing
-- survived a cold start. This is the table the code was written against.
--
-- Server-only: RLS is enabled with no policies, so only the service role (which
-- bypasses RLS) can read or write it. No user ever sees another user's entries.
-- ============================================================

begin;

create table if not exists public.ai_cache (
  hash text primary key,
  result text not null,
  provider text not null default 'unknown',
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  hit_count integer not null default 0
);

comment on table public.ai_cache is
  'Durable AI response cache keyed by the deterministic request hash. Server-only; entries expire via expires_at.';

create index if not exists ai_cache_expires_at_idx on public.ai_cache (expires_at);

alter table public.ai_cache enable row level security;

revoke all on table public.ai_cache from anon, authenticated;

commit;

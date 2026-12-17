-- Rollback for v342: drop the durable cache. The code tolerates its absence and
-- falls back to the in-process LRU, which is the behaviour before this migration.

begin;

drop table if exists public.ai_cache;

commit;

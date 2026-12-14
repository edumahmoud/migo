-- v322 — the first slice of the adaptive path: skills, mastery, and a per-subject mode.
--
-- Nothing here changes what a student sees. A skill is created automatically for every lesson and
-- every unit, so no teacher ever tags anything; mastery is derived from the per-question
-- correctness already stored in scores.user_answers; and the per-subject mode starts at 'off'.

-- ── Skills ────────────────────────────────────────────────────────────────────
create table if not exists public.skills (
  id uuid primary key default gen_random_uuid(),
  subject_id uuid not null references public.subjects(id) on delete cascade,
  lesson_id uuid references public.lessons(id) on delete cascade,
  unit_id uuid references public.lesson_units(id) on delete cascade,
  kind text not null check (kind in ('lesson', 'unit')),
  title text not null default '',
  created_at timestamptz not null default now(),
  constraint skills_one_target check (
    (kind = 'lesson' and lesson_id is not null and unit_id is null) or
    (kind = 'unit' and unit_id is not null and lesson_id is null)
  )
);

create unique index if not exists skills_lesson_unique on public.skills (lesson_id) where lesson_id is not null;
create unique index if not exists skills_unit_unique on public.skills (unit_id) where unit_id is not null;
create index if not exists skills_subject_idx on public.skills (subject_id);

-- ── Mastery ───────────────────────────────────────────────────────────────────
-- One row per student per skill. The figures are recomputed from the answers, never typed in.
create table if not exists public.skill_mastery (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.users(id) on delete cascade,
  skill_id uuid not null references public.skills(id) on delete cascade,
  status text not null check (status in ('insufficient', 'measured')) default 'insufficient',
  evidence_count integer not null default 0,
  sitting_count integer not null default 0,
  correct_count integer not null default 0,
  accuracy numeric,
  mastery numeric,
  low numeric,
  high numeric,
  computed_at timestamptz not null default now(),
  unique (student_id, skill_id)
);

create index if not exists skill_mastery_skill_idx on public.skill_mastery (skill_id);

-- ── The per-subject switch ────────────────────────────────────────────────────
-- off: nothing is computed for students. observe: figures only. suggest/branch are for later
-- slices and are accepted here so the switch does not need a migration to be used.
create table if not exists public.subject_adaptive_settings (
  subject_id uuid primary key references public.subjects(id) on delete cascade,
  mode text not null check (mode in ('off', 'observe', 'suggest', 'branch')) default 'off',
  updated_at timestamptz not null default now(),
  updated_by uuid references public.users(id) on delete set null
);

-- ── Automatic skills: one per lesson, one per unit ────────────────────────────
create or replace function public.ensure_lesson_skill() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  subj uuid;
begin
  select subject_id into subj from public.lesson_units where id = new.unit_id;
  if subj is null then
    return new;
  end if;
  insert into public.skills (subject_id, lesson_id, kind, title)
  values (subj, new.id, 'lesson', coalesce(new.title, ''))
  on conflict do nothing;
  return new;
end $$;

create or replace function public.ensure_unit_skill() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.skills (subject_id, unit_id, kind, title)
  values (new.subject_id, new.id, 'unit', coalesce(new.title, ''))
  on conflict do nothing;
  return new;
end $$;

drop trigger if exists lessons_ensure_skill on public.lessons;
create trigger lessons_ensure_skill after insert or update of title, unit_id on public.lessons
  for each row execute function public.ensure_lesson_skill();

drop trigger if exists units_ensure_skill on public.lesson_units;
create trigger units_ensure_skill after insert or update of title on public.lesson_units
  for each row execute function public.ensure_unit_skill();

-- Backfill what already exists, so the panel is not empty on the first open.
insert into public.skills (subject_id, lesson_id, kind, title)
select u.subject_id, l.id, 'lesson', coalesce(l.title, '')
from public.lessons l join public.lesson_units u on u.id = l.unit_id
on conflict do nothing;

insert into public.skills (subject_id, unit_id, kind, title)
select u.subject_id, u.id, 'unit', coalesce(u.title, '')
from public.lesson_units u
on conflict do nothing;

-- Keep a skill's title in step with the lesson or unit it came from.
create or replace function public.sync_skill_title() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_table_name = 'lessons' then
    update public.skills set title = coalesce(new.title, '') where lesson_id = new.id;
  else
    update public.skills set title = coalesce(new.title, '') where unit_id = new.id;
  end if;
  return new;
end $$;

drop trigger if exists lessons_sync_skill_title on public.lessons;
create trigger lessons_sync_skill_title after update of title on public.lessons
  for each row execute function public.sync_skill_title();

drop trigger if exists units_sync_skill_title on public.lesson_units;
create trigger units_sync_skill_title after update of title on public.lesson_units
  for each row execute function public.sync_skill_title();

-- ── Access ────────────────────────────────────────────────────────────────────
alter table public.skills enable row level security;
alter table public.skill_mastery enable row level security;
alter table public.subject_adaptive_settings enable row level security;

-- Skills are read by the teacher panel and by the server; nobody writes them from a client.
drop policy if exists skills_read_authenticated on public.skills;
create policy skills_read_authenticated on public.skills for select to authenticated using (true);

-- Mastery rows are written only by the service role (the API), read by the teacher who owns the
-- subject. A student does not see them in this slice.
drop policy if exists skill_mastery_teacher_read on public.skill_mastery;
create policy skill_mastery_teacher_read on public.skill_mastery for select to authenticated
using (
  exists (
    select 1 from public.skills s
    join public.subjects sub on sub.id = s.subject_id
    where s.id = skill_mastery.skill_id and sub.teacher_id = auth.uid()
  )
);

-- The switch belongs to the subject's teacher.
drop policy if exists adaptive_settings_teacher_read on public.subject_adaptive_settings;
create policy adaptive_settings_teacher_read on public.subject_adaptive_settings for select to authenticated
using (
  exists (select 1 from public.subjects sub where sub.id = subject_adaptive_settings.subject_id and sub.teacher_id = auth.uid())
);

drop policy if exists adaptive_settings_teacher_write on public.subject_adaptive_settings;
create policy adaptive_settings_teacher_write on public.subject_adaptive_settings for update to authenticated
using (
  exists (select 1 from public.subjects sub where sub.id = subject_adaptive_settings.subject_id and sub.teacher_id = auth.uid())
)
with check (
  exists (select 1 from public.subjects sub where sub.id = subject_adaptive_settings.subject_id and sub.teacher_id = auth.uid())
);

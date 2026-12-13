-- v318: a quiz remembers which lesson or unit it was created for.
--
-- The editor writes lesson_id / unit_id when a teacher presses «إنشاء اختبار الدرس» or
-- «إنشاء اختبار الوحدة», and the gate endpoint reads them to decide what a passing score
-- unlocks. The columns were missing from the quizzes table, so those writes failed.
--
-- Rollback: v318_quiz_gate_target_rollback.sql

alter table public.quizzes
  add column if not exists lesson_id uuid references public.lessons(id) on delete set null,
  add column if not exists unit_id uuid references public.lesson_units(id) on delete set null;

create index if not exists quizzes_lesson_id_idx on public.quizzes (lesson_id) where lesson_id is not null;
create index if not exists quizzes_unit_id_idx on public.quizzes (unit_id) where unit_id is not null;

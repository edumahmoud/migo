-- v236: a 'prospect' link must not grant profile visibility
--
-- v186 made teacher_student_links.status='prospect' the "student looked a
-- teacher up by code, nothing paid yet" row, and documented that a prospect
-- row grants nothing. can_view_user() still treated ANY row as a relationship,
-- so a prospect row let the teacher read the student's users row (and the
-- student the teacher's) before any purchase.
--
-- This narrows only that one clause to approved + pending:
--   - approved: the real link.
--   - pending:  a link request still awaiting the teacher's answer; the
--               teacher has to see who is asking.
--   - prospect: grants nothing now.
-- Everything else in the function is byte-for-byte unchanged.
--
-- Rollback: v236_can_view_user_prospect_rollback.sql

CREATE OR REPLACE FUNCTION public.can_view_user(target uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT auth.uid() IS NOT NULL AND (
    target = auth.uid()
    OR EXISTS (SELECT 1 FROM public.users u WHERE u.id = auth.uid() AND u.role IN ('admin','superadmin'))
    OR EXISTS (
      SELECT 1 FROM public.teacher_student_links l
      WHERE ((l.teacher_id = auth.uid() AND l.student_id = target)
          OR (l.student_id = auth.uid() AND l.teacher_id = target))
        AND l.status IN ('approved','pending')
    )
    OR EXISTS (SELECT 1 FROM public.subject_students ss JOIN public.subjects s ON s.id = ss.subject_id WHERE (ss.student_id = target AND (s.teacher_id = auth.uid() OR EXISTS (SELECT 1 FROM public.subject_teachers st WHERE st.subject_id = s.id AND st.teacher_id = auth.uid()))) OR (ss.student_id = auth.uid() AND (s.teacher_id = target OR EXISTS (SELECT 1 FROM public.subject_teachers st WHERE st.subject_id = s.id AND st.teacher_id = target))))
    OR EXISTS (SELECT 1 FROM public.subject_students a JOIN public.subject_students b ON a.subject_id = b.subject_id WHERE a.student_id = auth.uid() AND b.student_id = target)
    OR EXISTS (SELECT 1 FROM public.subject_teachers a JOIN public.subject_teachers b ON a.subject_id = b.subject_id WHERE a.teacher_id = auth.uid() AND b.teacher_id = target)
    OR EXISTS (SELECT 1 FROM public.subject_teachers st JOIN public.subjects s ON s.id = st.subject_id JOIN public.subject_students ss ON ss.subject_id = s.id WHERE st.teacher_id = auth.uid() AND ss.student_id = target)
    OR EXISTS (SELECT 1 FROM public.conversation_participants a JOIN public.conversation_participants b ON a.conversation_id = b.conversation_id WHERE a.user_id = auth.uid() AND b.user_id = target)
    OR EXISTS (SELECT 1 FROM public.team_members a JOIN public.team_members b ON a.team_id = b.team_id WHERE a.student_id = auth.uid() AND b.student_id = target)
  );
$function$;

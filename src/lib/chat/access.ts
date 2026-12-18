import { NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';

// =====================================================
// Who may read or write a conversation
// =====================================================
// An individual chat belongs to its two people. A course chat belongs to the course:
// the students enrolled in it now and the teachers teaching it now. A teacher promoted
// to supervisor is neither, so the course chat closes for them even though their old
// participant row is still in the table. Returns null when access is allowed, otherwise
// the reason to refuse.

export type ConversationAccess = 'not_found' | 'not_participant' | 'course_closed' | null;

export async function conversationAccess(userId: string, conversationId: string): Promise<ConversationAccess> {
  const { data: conv } = await supabaseServer
    .from('conversations')
    .select('id, type, subject_id')
    .eq('id', conversationId)
    .maybeSingle();
  if (!conv) return 'not_found';

  const { data: mine } = await supabaseServer
    .from('conversation_participants')
    .select('user_id')
    .eq('conversation_id', conversationId)
    .eq('user_id', userId)
    .maybeSingle();
  if (!mine) return 'not_participant';

  const subjectId = (conv as { subject_id: string | null }).subject_id;
  if (!subjectId) return null;

  const { data: me } = await supabaseServer
    .from('users')
    .select('role')
    .eq('id', userId)
    .maybeSingle();
  const role = (me as { role: string } | null)?.role ?? 'student';

  if (role === 'student') {
    const { data: enrolled } = await supabaseServer
      .from('subject_students')
      .select('student_id')
      .eq('subject_id', subjectId)
      .eq('student_id', userId)
      .or('status.eq.approved,status.is.null')
      .maybeSingle();
    return enrolled ? null : 'course_closed';
  }

  if (role === 'teacher') {
    const { data: teaches } = await supabaseServer
      .from('subject_teachers')
      .select('subject_id')
      .eq('subject_id', subjectId)
      .eq('teacher_id', userId)
      .maybeSingle();
    return teaches ? null : 'course_closed';
  }

  // Any other role administers the platform; it does not sit in a course chat.
  return 'course_closed';
}

const ACCESS_ERRORS: Record<Exclude<ConversationAccess, null>, { error: string; code: string; status: number }> = {
  not_found: { error: 'المحادثة غير موجودة', code: 'CONVERSATION_NOT_FOUND', status: 404 },
  not_participant: { error: 'ليس لديك صلاحية على هذه المحادثة', code: 'NOT_A_PARTICIPANT', status: 403 },
  course_closed: { error: 'محادثة المقرر متاحة لمن يدرّس المقرر أو المسجلين فيه فقط', code: 'COURSE_CHAT_CLOSED', status: 403 },
};

export function accessError(reason: Exclude<ConversationAccess, null>) {
  const e = ACCESS_ERRORS[reason];
  return NextResponse.json({ error: e.error, code: e.code }, { status: e.status });
}


/** Drops course conversations the person can no longer open, in one role query. */
export async function filterCourseChats<T extends { subjectId?: string | null }>(userId: string, conversations: T[]): Promise<T[]> {
  const courseConvs = conversations.filter((c) => c && c.subjectId);
  if (courseConvs.length === 0) return conversations;

  const { data: me } = await supabaseServer.from('users').select('role').eq('id', userId).maybeSingle();
  const role = (me as { role: string } | null)?.role ?? 'student';
  const subjectIds = [...new Set(courseConvs.map((c) => c.subjectId as string))];

  let allowed = new Set<string>();
  if (role === 'student') {
    const { data } = await supabaseServer
      .from('subject_students')
      .select('subject_id')
      .eq('student_id', userId)
      .in('subject_id', subjectIds)
      .or('status.eq.approved,status.is.null');
    allowed = new Set(((data ?? []) as Array<{ subject_id: string }>).map((r) => r.subject_id));
  } else if (role === 'teacher') {
    const { data } = await supabaseServer
      .from('subject_teachers')
      .select('subject_id')
      .eq('teacher_id', userId)
      .in('subject_id', subjectIds);
    allowed = new Set(((data ?? []) as Array<{ subject_id: string }>).map((r) => r.subject_id));
  }

  return conversations.filter((c) => !c.subjectId || allowed.has(c.subjectId));
}


/** Of these people, who may still open the course chat? A notification goes only to them. */
export async function courseChatRecipients(subjectId: string, ids: string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const { data: rows } = await supabaseServer.from('users').select('id, role').in('id', ids);
  const roleOf = new Map(((rows ?? []) as Array<{ id: string; role: string }>).map((r) => [r.id, r.role]));
  const students = ids.filter((id) => roleOf.get(id) === 'student');
  const teachers = ids.filter((id) => roleOf.get(id) === 'teacher');
  const allowed = new Set<string>();

  if (students.length) {
    const { data } = await supabaseServer
      .from('subject_students')
      .select('student_id')
      .eq('subject_id', subjectId)
      .in('student_id', students)
      .or('status.eq.approved,status.is.null');
    for (const r of (data ?? []) as Array<{ student_id: string }>) allowed.add(r.student_id);
  }
  if (teachers.length) {
    const { data } = await supabaseServer
      .from('subject_teachers')
      .select('teacher_id')
      .eq('subject_id', subjectId)
      .in('teacher_id', teachers);
    for (const r of (data ?? []) as Array<{ teacher_id: string }>) allowed.add(r.teacher_id);
  }

  return ids.filter((id) => allowed.has(id));
}


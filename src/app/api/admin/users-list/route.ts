import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';

const COLUMNS =
  'id, email, name, username, role, teacher_code, avatar_url, gender, title_id, created_at, updated_at, locale, student_code, account_status, phone, phone_verified, auto_payout_enabled, commission_rate, registration_code';
const ROLES = ['student', 'teacher', 'admin', 'superadmin', 'registration_agent'];

/**
 * GET /api/admin/users-list?page=1&pageSize=12&q=&role=all&sort=newest
 *
 * Server-side pagination + search for the admin Users tab (works with thousands of accounts).
 * pageSize is capped at 50 (1000 with export=1, used by the Excel export).
 */
export async function GET(request: NextRequest) {
  const authResult = await requireAdmin(request);
  if (!authResult.success) return authErrorResponse(authResult);

  try {
    const sp = new URL(request.url).searchParams;
    const isExport = sp.get('export') === '1';
    const maxSize = isExport ? 1000 : 50;
    const page = Math.max(1, parseInt(sp.get('page') || '1', 10) || 1);
    const pageSize = Math.min(maxSize, Math.max(1, parseInt(sp.get('pageSize') || '12', 10) || 12));
    const role = sp.get('role') || 'all';
    const ascending = sp.get('sort') === 'oldest';
    // Strip characters that have meaning inside a PostgREST filter / LIKE pattern.
    const q = (sp.get('q') || '').trim().slice(0, 80).replace(/[%_,()*\\]/g, ' ').trim();

    let query = supabaseServer.from('users').select(COLUMNS, { count: 'exact' });
    if (role !== 'all') {
      if (!ROLES.includes(role)) return NextResponse.json({ success: false, error: 'دور غير صالح' }, { status: 400 });
      query = query.eq('role', role);
    }
    if (q) {
      const like = `%${q}%`;
      query = query.or(
        ['name', 'email', 'phone', 'student_code', 'teacher_code', 'registration_code', 'username']
          .map((c) => `${c}.ilike.${like}`)
          .join(',')
      );
    }
    const from = (page - 1) * pageSize;
    const { data, count, error } = await query
      .order('created_at', { ascending })
      .order('id', { ascending })
      .range(from, from + pageSize - 1);
    if (error) {
      console.error('[admin/users-list]', error.message);
      return NextResponse.json({ success: false, error: 'تعذر تحميل المستخدمين' }, { status: 500 });
    }

    const users = (data || []) as Array<Record<string, unknown> & { id: string; role: string }>;
    const meta: Record<string, Record<string, unknown>> = {};
    const studentIds = users.filter((u) => u.role === 'student').map((u) => u.id);
    const teacherIds = users.filter((u) => u.role === 'teacher').map((u) => u.id);
    const agentIds = users.filter((u) => u.role === 'registration_agent').map((u) => u.id);

    if (!isExport) {
      const [enr, ownSubjects, agentRows, teacherAgents] = await Promise.all([
        studentIds.length
          ? supabaseServer.from('subject_students').select('student_id, subject_id, subjects(teacher_id)').in('student_id', studentIds).eq('status', 'approved')
          : Promise.resolve({ data: [] as unknown[] }),
        teacherIds.length
          ? supabaseServer.from('subjects').select('id, teacher_id').in('teacher_id', teacherIds)
          : Promise.resolve({ data: [] as unknown[] }),
        agentIds.length
          ? supabaseServer.from('registration_agents').select('user_id, teacher_id, display_name').in('user_id', agentIds)
          : Promise.resolve({ data: [] as unknown[] }),
        teacherIds.length
          ? supabaseServer.from('registration_agents').select('teacher_id').in('teacher_id', teacherIds)
          : Promise.resolve({ data: [] as unknown[] }),
      ]);

      const stSubjects: Record<string, Set<string>> = {};
      const stTeachers: Record<string, Set<string>> = {};
      for (const r of (enr.data || []) as Array<{ student_id: string; subject_id: string; subjects: { teacher_id: string } | { teacher_id: string }[] | null }>) {
        (stSubjects[r.student_id] ||= new Set()).add(r.subject_id);
        const tid = Array.isArray(r.subjects) ? r.subjects[0]?.teacher_id : r.subjects?.teacher_id;
        if (tid) (stTeachers[r.student_id] ||= new Set()).add(tid);
      }
      const subjectsByTeacher: Record<string, string[]> = {};
      for (const r of (ownSubjects.data || []) as Array<{ id: string; teacher_id: string }>) (subjectsByTeacher[r.teacher_id] ||= []).push(r.id);
      const allSubjectIds = Object.values(subjectsByTeacher).flat();
      const teacherStudentCount: Record<string, number> = {};
      if (teacherIds.length) {
        const { data: tc } = await supabaseServer.rpc('admin_teacher_student_counts', { p_teacher_ids: teacherIds });
        for (const r of (tc || []) as Array<{ teacher_id: string; student_count: number }>) teacherStudentCount[r.teacher_id] = Number(r.student_count) || 0;
      }
      const agentCountByTeacher: Record<string, number> = {};
      for (const r of (teacherAgents.data || []) as Array<{ teacher_id: string }>) agentCountByTeacher[r.teacher_id] = (agentCountByTeacher[r.teacher_id] || 0) + 1;
      const agentInfo: Record<string, { teacher_id: string | null; display_name: string | null }> = {};
      for (const r of (agentRows.data || []) as Array<{ user_id: string; teacher_id: string | null; display_name: string | null }>) agentInfo[r.user_id] = r;

      for (const u of users) {
        const m: Record<string, unknown> = {};
        if (u.role === 'teacher') {
          m.subjectCount = subjectsByTeacher[u.id]?.length || 0;
          m.studentCount = teacherStudentCount[u.id] || 0;
          m.agentCount = agentCountByTeacher[u.id] || 0;
        } else if (u.role === 'student') {
          m.subjectCount = stSubjects[u.id]?.size || 0;
          m.teacherCount = stTeachers[u.id]?.size || 0;
        } else if (u.role === 'registration_agent') {
          m.linkedTeacherId = agentInfo[u.id]?.teacher_id || null;
          m.agentDisplayName = agentInfo[u.id]?.display_name || null;
        }
        meta[u.id] = m;
      }
    }

    return NextResponse.json({
      success: true,
      users: users.map((u) => ({ ...u, ...(meta[u.id] || {}) })),
      total: count ?? 0,
      page,
      pageSize,
    });
  } catch (e) {
    console.error('[admin/users-list] unexpected', e);
    return NextResponse.json({ success: false, error: 'حدث خطأ غير متوقع' }, { status: 500 });
  }
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as POST, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as OPTIONS };

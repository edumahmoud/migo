import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { authenticateRequest, authErrorResponse, getUserRole } from '@/lib/auth-helpers';

/**
 * POST /api/users/batch
 * Body: { userIds: string[] }
 *
 * Names and avatars for a list of ids, for screens that already show those people.
 *
 * What each caller gets is scoped to what the screen needs, because the read runs with
 * the service role and therefore past row-level security:
 * - everyone: id, name, username, role, avatar_url, title_id, gender, created_at.
 * - teacher_code: only on rows whose role is teacher. It is the code a student types to
 *   reach a teacher, printed on banners, so it is not a secret; a student code never
 *   leaves this route.
 * - email: staff only, and only for students the caller actually has a relationship
 *   with. A teacher gets the emails of students enrolled in their own subjects; an
 *   admin or superadmin gets them for any student. Everyone else gets no email at all,
 *   including a teacher asking about a student who is not in their courses.
 */

const BASE_FIELDS = 'id, name, username, role, avatar_url, title_id, gender, created_at';

/**
 * v341: per-consumer allowlists. A caller states what it is doing with the rows,
 * and only the fields that purpose needs are ever returned. A consumer that wants
 * a field has to ask for the purpose that carries it, so a new screen cannot
 * quietly inherit contact details.
 *
 * - display: what a card or list needs. Never email.
 * - contact: display plus email, and only for callers whose relationship reaches
 *   that student (see readableStudentIds).
 */
const PURPOSES = ['display', 'contact'] as const;
type BatchPurpose = (typeof PURPOSES)[number];

function parsePurpose(raw: unknown): BatchPurpose | null {
  if (raw === undefined || raw === null || raw === '') return 'display';
  return typeof raw === 'string' && (PURPOSES as readonly string[]).includes(raw) ? (raw as BatchPurpose) : null;
}

export async function POST(request: NextRequest) {
  try {
    const authResult = await authenticateRequest(request);
    if (!authResult.success) {
      return authErrorResponse(authResult);
    }
    const callerId = authResult.user.id;

    const body = await request.json();
    const { userIds } = body;
    const purpose = parsePurpose(body?.purpose);
    if (purpose === null) {
      return NextResponse.json({ error: 'غرض غير معروف' }, { status: 400 });
    }

    if (!userIds || !Array.isArray(userIds) || userIds.length === 0) {
      return NextResponse.json({ users: [] });
    }

    if (userIds.length > 100) {
      return NextResponse.json({ error: 'عدد المستخدمين كبير جداً' }, { status: 400 });
    }

    const ids = [...new Set(userIds.filter((id: unknown): id is string => typeof id === 'string' && id.length > 0))];
    if (ids.length === 0) return NextResponse.json({ users: [] });

    const { data: users, error } = await supabaseServer
      .from('users')
      .select(BASE_FIELDS)
      .in('id', ids);

    if (error) {
      if (error.message?.includes('username') || error.code === 'PGRST204') {
        const { data: fallback, error: fallbackError } = await supabaseServer
          .from('users')
          .select('id, name, role, avatar_url, title_id, gender, created_at')
          .in('id', ids);
        if (fallbackError) {
          console.error('[users/batch] Error fetching users:', fallbackError);
          return NextResponse.json({ error: 'حدث خطأ أثناء جلب بيانات المستخدمين' }, { status: 500 });
        }
        return NextResponse.json({ users: (fallback || []).map((u: Record<string, unknown>) => ({ ...u, username: null })) });
      }
      console.error('[users/batch] Error fetching users:', error);
      return NextResponse.json({ error: 'حدث خطأ أثناء جلب بيانات المستخدمين' }, { status: 500 });
    }

    const rows = (users || []) as Array<Record<string, unknown>>;
    if (rows.length === 0) return NextResponse.json({ users: [] });

    // teacher_code is a teacher's own public handle; nothing else gets a code.
    const teacherCodes = new Map<string, string>();
    const teacherIds = rows.filter((u) => u.role === 'teacher').map((u) => String(u.id));
    if (teacherIds.length > 0) {
      const { data: codes } = await supabaseServer
        .from('users')
        .select('id, teacher_code')
        .in('id', teacherIds);
      for (const c of (codes || []) as Array<{ id: string; teacher_code: string | null }>) {
        if (c.teacher_code) teacherCodes.set(c.id, c.teacher_code);
      }
    }

    // Email is staff-only and relationship-scoped.
    const viewerRole = await getUserRole(callerId);
    const isStaff = viewerRole === 'teacher' || viewerRole === 'admin' || viewerRole === 'superadmin';
    const emailMap = new Map<string, string>();
    // v341: email is a contact-purpose field only. A display call never carries it,
    // whoever the caller is.
    if (purpose === 'contact' && isStaff) {
      const studentIds = rows.filter((u) => u.role === 'student').map((u) => String(u.id));
      const readable = await readableStudentIds(callerId, viewerRole, studentIds);
      if (readable.length > 0) {
        const { data: emails } = await supabaseServer.from('users').select('id, email').in('id', readable);
        for (const e of (emails || []) as Array<{ id: string; email: string | null }>) {
          if (e.email) emailMap.set(e.id, e.email);
        }
      }
    }

    const shaped = rows.map((u) => {
      const id = String(u.id);
      return {
        ...u,
        ...(teacherCodes.has(id) ? { teacher_code: teacherCodes.get(id) } : {}),
        ...(emailMap.has(id) ? { email: emailMap.get(id) } : {}),
      };
    });

    return NextResponse.json({ users: shaped, purpose });
  } catch (err) {
    console.error('[users/batch] Unexpected error:', err);
    return NextResponse.json({ error: 'حدث خطأ غير متوقع' }, { status: 500 });
  }
}

/**
 * The subset of `studentIds` this caller may see an email for.
 *
 * A teacher's reach is the students enrolled in the subjects they own or co-teach; an
 * admin's reach is every student. Anyone else reaches nobody.
 */
async function readableStudentIds(
  callerId: string,
  viewerRole: string | null,
  studentIds: string[],
): Promise<string[]> {
  if (studentIds.length === 0) return [];
  if (viewerRole === 'admin' || viewerRole === 'superadmin') return studentIds;
  if (viewerRole !== 'teacher') return [];

  const subjectIds = new Set<string>();

  const { data: owned } = await supabaseServer
    .from('subjects')
    .select('id')
    .eq('teacher_id', callerId);
  for (const s of (owned || []) as Array<{ id: string }>) subjectIds.add(s.id);

  const { data: coTaught } = await supabaseServer
    .from('subject_teachers')
    .select('subject_id')
    .eq('teacher_id', callerId);
  for (const s of (coTaught || []) as Array<{ subject_id: string }>) subjectIds.add(s.subject_id);

  if (subjectIds.size === 0) return [];

  const { data: enrolled } = await supabaseServer
    .from('subject_students')
    .select('student_id')
    .in('subject_id', [...subjectIds])
    .in('student_id', studentIds)
    .eq('status', 'approved');

  return [...new Set(((enrolled || []) as Array<{ student_id: string }>).map((r) => r.student_id))];
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as GET, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as HEAD, apiNotFound as OPTIONS };

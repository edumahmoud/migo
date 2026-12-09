import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';
import { notifyUser } from '@/lib/notifications-service';

/**
 * GET /api/cron/expire-grants
 *
 * Closes admin grants whose month is over.
 *
 * A grant (`subject_students.enrollment_method = 'admin_grant'`) carries
 * `grant_expires_at`. Once that instant has passed the seat is closed
 * (`status = 'closed'`), which is what removes the course from the student's
 * list and returns it to "available to subscribe" — the same status a student's
 * own leave writes, so nothing downstream needs a new state.
 *
 * Authentication: `Authorization: Bearer <CRON_SECRET>` when the secret is set;
 * otherwise an admin session (so it can be triggered by hand).
 */
export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (secret) {
    const header = request.headers.get('authorization') ?? '';
    if (header !== `Bearer ${secret}`) {
      return NextResponse.json({ success: false, error: 'unauthorized' }, { status: 401 });
    }
  } else {
    const auth = await requireAdmin(request);
    if (!auth.success) return authErrorResponse(auth);
  }

  const now = new Date().toISOString();
  const { data, error } = await supabaseServer
    .from('subject_students')
    .update({ status: 'closed' })
    .eq('enrollment_method', 'admin_grant')
    .eq('status', 'approved')
    .not('grant_expires_at', 'is', null)
    .lt('grant_expires_at', now)
    .select('id, student_id, subject_id');

  if (error) {
    console.error('[cron/expire-grants] update failed:', error.message);
    return NextResponse.json({ success: false, error: 'تعذّر إقفال المنح المنتهية' }, { status: 500 });
  }

  const closed = (data ?? []) as Array<{ id: string; student_id: string; subject_id: string }>;
  if (closed.length === 0) return NextResponse.json({ success: true, closed: 0 });

  const subjectIds = Array.from(new Set(closed.map((row) => row.subject_id)));
  const { data: subjects } = await supabaseServer
    .from('subjects')
    .select('id, name')
    .in('id', subjectIds);
  const nameById = new Map(((subjects ?? []) as Array<{ id: string; name: string }>).map((s) => [s.id, s.name]));

  await Promise.all(
    closed.map(async (row) => {
      try {
        await notifyUser(
          row.student_id,
          'enrollment',
          'انتهت مدة المنحة',
          `انتهت مدة منحتك في مقرر "${nameById.get(row.subject_id) ?? 'المقرر'}". يمكنك الاشتراك فيه من جديد.`,
          `subject:${row.subject_id}`,
        );
      } catch (notifyError) {
        console.error('[cron/expire-grants] notify failed:', notifyError);
      }
    }),
  );

  return NextResponse.json({ success: true, closed: closed.length });
}

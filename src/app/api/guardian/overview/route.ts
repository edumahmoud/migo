import { NextRequest } from 'next/server';
import { buildStudentOverview } from '@/lib/student-overview';
import { guardianJson, requireGuardian } from '@/lib/guardian-auth';

/**
 * GET /api/guardian/overview
 * The three answers: attendance, performance, needs-follow-up.
 * No money, no contact details, no lesson content, no quiz questions.
 */
export async function GET(request: NextRequest) {
  const guardian = await requireGuardian(request);
  if (!guardian) return guardianJson({ success: false, error: 'unauthorized' }, { status: 401 });

  const overview = await buildStudentOverview(guardian.student_id);
  if (!overview) return guardianJson({ success: false, error: 'not_found' }, { status: 404 });

  return guardianJson({ success: true, ...overview });
}

export const runtime = 'nodejs';

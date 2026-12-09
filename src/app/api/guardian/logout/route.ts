import { clearGuardianSessionCookie, guardianJson } from '@/lib/guardian-auth';

export async function POST() {
  const response = guardianJson({ success: true });
  clearGuardianSessionCookie(response);
  return response;
}

export const runtime = 'nodejs';

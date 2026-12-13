import { NextRequest, NextResponse } from 'next/server';
import { authenticateRequest, authErrorResponse, getUserRole, getUserCapabilities, resolveEffectiveRole } from '@/lib/auth-helpers';
import { CAPABILITY_KEYS } from '@/lib/permissions/capabilities';

/**
 * GET /api/admin/my-permissions — what this signed-in admin-side user may do.
 *
 * The sidebar uses it so a supervisor only sees the sections they hold; the routes check
 * the same names again on their own, so a hidden button is never the only defence.
 */
export async function GET(request: NextRequest) {
  const auth = await authenticateRequest(request);
  if (!auth.success) return authErrorResponse(auth);

  const role = resolveEffectiveRole(await getUserRole(auth.user.id), auth.user.app_metadata?.role);
  if (role === 'superadmin' || role === 'admin') {
    return NextResponse.json({ success: true, role, capabilities: CAPABILITY_KEYS });
  }

  // The grants themselves are the second witness to "this person is a supervisor": a row in
  // supervisor_capabilities is written only for one, and it is the same table the sidebar is
  // built from. Reading it directly means a supervisor still gets their sections when the role
  // read comes back empty, which is what left them with an empty sidebar on production.
  const capabilities = await getUserCapabilities(auth.user.id);
  if (role === 'supervisor' || capabilities.length > 0) {
    return NextResponse.json({ success: true, role: role ?? 'supervisor', capabilities });
  }
  return NextResponse.json({ success: false, error: 'غير مصرح بالوصول' }, { status: 403 });
}

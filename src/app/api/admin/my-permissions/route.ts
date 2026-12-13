import { NextRequest, NextResponse } from 'next/server';
import { authenticateRequest, authErrorResponse, getUserRole, resolveEffectiveRole } from '@/lib/auth-helpers';
import { CAPABILITY_KEYS } from '@/lib/permissions/capabilities';
import { readAdminCapabilities } from '@/lib/permissions/admin-capabilities';

/**
 * GET /api/admin/my-permissions — what this signed-in admin-side user may do.
 *
 * The sidebar uses it so an admin only sees the sections they hold; the routes check the same
 * names again on their own, so a hidden button is never the only defence.
 */
export async function GET(request: NextRequest) {
  const auth = await authenticateRequest(request);
  if (!auth.success) return authErrorResponse(auth);

  const role = resolveEffectiveRole(await getUserRole(auth.user.id), auth.user.app_metadata?.role);

  // A superadmin is never gated by capabilities: they are the one who sets them.
  if (role === 'superadmin') {
    return NextResponse.json({ success: true, role, capabilities: CAPABILITY_KEYS, full_access: true });
  }

  // An admin is a supervisor: no rows means everything, rows mean exactly those.
  if (role === 'admin') {
    const held = await readAdminCapabilities(auth.user.id);
    if (held.failed) {
      return NextResponse.json({ success: false, error: 'تعذّر التحقق من الصلاحيات' }, { status: 500 });
    }
    return NextResponse.json({
      success: true,
      role,
      capabilities: held.capabilities,
      full_access: held.full_access,
    });
  }

  return NextResponse.json({ success: false, error: 'غير مصرح بالوصول' }, { status: 403 });
}

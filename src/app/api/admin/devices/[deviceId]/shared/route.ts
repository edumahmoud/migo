import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';
import { getDeviceAccount, setDeviceShared } from '@/lib/device-accounts';

/**
 * POST /api/admin/devices/[deviceId]/shared   body: { shared: boolean }
 *
 * A device carries one account at a time. This is the only way to say otherwise:
 * a family tablet, a lab machine, a shared classroom PC. Off by default — an admin
 * has to mark the device, and can take the mark back.
 *
 * GET returns what the device is now, so the admin screen can show it before it
 * changes anything.
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ deviceId: string }> }) {
  const auth = await requireAdmin(request);
  if (!auth.success) return authErrorResponse(auth);
  const { deviceId } = await params;
  const device = await getDeviceAccount(decodeURIComponent(deviceId || '').trim());
  if (!device) return NextResponse.json({ success: false, error: 'الجهاز غير معروف' }, { status: 404 });
  return NextResponse.json({ success: true, device });
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ deviceId: string }> }) {
  const auth = await requireAdmin(request);
  if (!auth.success) return authErrorResponse(auth);

  const { deviceId } = await params;
  const id = decodeURIComponent(deviceId || '').trim();
  if (!id) return NextResponse.json({ success: false, error: 'الجهاز غير معروف' }, { status: 400 });

  let shared = false;
  try {
    const body = await request.json() as { shared?: unknown };
    shared = body?.shared === true;
  } catch {
    return NextResponse.json({ success: false, error: 'طلب غير صالح' }, { status: 400 });
  }

  const updated = await setDeviceShared(id, shared, auth.user.id);
  if (!updated) return NextResponse.json({ success: false, error: 'الجهاز غير معروف' }, { status: 404 });
  return NextResponse.json({ success: true, isShared: shared });
}

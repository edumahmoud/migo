import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { requireSuperAdmin, authErrorResponse } from '@/lib/auth-helpers';
import { verifyPassword } from '@/lib/admin-security';
import { readStorageInventory, deleteStorageObjects } from '@/lib/storage-inventory';
import { verifyToken } from '../verify/route';

/**
 * Storage side of the data-management section.
 *
 * Database rows and stored files are separate: deleting the rows that point at
 * a file leaves the file in its bucket, still counted against the plan. This
 * endpoint is how the superadmin sees those files and takes the space back.
 *
 * GET  — what every bucket holds, with sizes.
 * POST — delete files: a list of paths, one whole bucket, or every bucket.
 *
 * Both require superadmin auth + a valid destruct token (X-Destruct-Token).
 * POST additionally re-verifies the destruct password and demands the same
 * "DELETE" confirmation as the row wipe.
 */

export async function GET(request: NextRequest) {
  const auth = await requireSuperAdmin(request);
  if (!auth.success) return authErrorResponse(auth);

  const token = request.headers.get('x-destruct-token');
  if (!token || !verifyToken(token, auth.user.id)) {
    return NextResponse.json({ error: 'صلاحية الحذف منتهية أو غير صالحة' }, { status: 403 });
  }

  try {
    const inventory = await readStorageInventory();
    return NextResponse.json({ success: true, ...inventory });
  } catch (err) {
    console.error('[destruct/storage] inventory failed:', err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'تعذّر قراءة التخزين' },
      { status: 500 },
    );
  }
}

export async function POST(request: NextRequest) {
  const auth = await requireSuperAdmin(request);
  if (!auth.success) return authErrorResponse(auth);

  let body: unknown;
  try { body = await request.json(); } catch {
    return NextResponse.json({ error: 'صيغة JSON غير صالحة' }, { status: 400 });
  }

  const { password, token, confirmation, scope, bucket, paths } = body as {
    password?: string;
    token?: string;
    confirmation?: string;
    scope?: 'objects' | 'bucket' | 'all';
    bucket?: string;
    paths?: string[];
  };

  if (!token || !verifyToken(token, auth.user.id)) {
    return NextResponse.json({ error: 'صلاحية الحذف منتهية أو غير صالحة. أعد إدخال كلمة المرور.' }, { status: 403 });
  }

  if (!password) {
    return NextResponse.json({ error: 'كلمة مرور الحذف مطلوبة' }, { status: 400 });
  }
  const { data: securityRow } = await supabaseServer
    .from('admin_security')
    .select('destruct_password_hash')
    .maybeSingle();
  if (!securityRow?.destruct_password_hash) {
    return NextResponse.json({ error: 'لم يتم تعيين كلمة مرور الحذف' }, { status: 400 });
  }
  const passwordValid = await verifyPassword(password, securityRow.destruct_password_hash);
  if (!passwordValid) {
    return NextResponse.json({ error: 'كلمة مرور الحذف غير صحيحة' }, { status: 401 });
  }

  if (confirmation !== 'DELETE') {
    return NextResponse.json({ error: 'يجب كتابة كلمة DELETE للتأكيد' }, { status: 400 });
  }

  if (scope !== 'objects' && scope !== 'bucket' && scope !== 'all') {
    return NextResponse.json({ error: 'نطاق حذف غير معروف' }, { status: 400 });
  }
  if ((scope === 'objects' || scope === 'bucket') && !bucket) {
    return NextResponse.json({ error: 'اسم الباكِت مطلوب' }, { status: 400 });
  }

  try {
    const result = await deleteStorageObjects({ scope, bucket, paths });
    const remaining = await readStorageInventory();
    return NextResponse.json({
      success: true,
      ...result,
      remaining: { totalBytes: remaining.totalBytes, totalCount: remaining.totalCount },
    });
  } catch (err) {
    console.error('[destruct/storage] delete failed:', err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'تعذّر حذف الملفات' },
      { status: 500 },
    );
  }
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as HEAD, apiNotFound as OPTIONS };

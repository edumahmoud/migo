import { NextRequest, NextResponse } from 'next/server';
import { authenticateRequest, authErrorResponse } from '@/lib/auth-helpers';
import { buildExportWorkbook } from '@/lib/export/xlsx-build';
import type { ExportSpec } from '@/lib/export/xlsx-spec';

/**
 * POST /api/export/xlsx
 * Writes the workbook for a browser export so it looks like every other sheet
 * the platform produces. The client sends the rows it already has; nothing here
 * reads the database or changes a figure.
 */
export const maxDuration = 60;

export async function POST(request: NextRequest) {
  const auth = await authenticateRequest(request);
  if (!auth.success) return authErrorResponse(auth);

  let spec: ExportSpec;
  try {
    spec = (await request.json()) as ExportSpec;
  } catch {
    return NextResponse.json({ success: false, error: 'طلب غير صالح' }, { status: 400 });
  }

  if (!spec?.sheets?.length) {
    return NextResponse.json({ success: false, error: 'لا توجد بيانات للتصدير' }, { status: 400 });
  }

  const buffer = await buildExportWorkbook(spec);
  const fileName = (spec.fileName || 'export.xlsx').replace(/[\\/:*?"<>|]/g, '_');

  return new NextResponse(new Uint8Array(buffer), {
    status: 200,
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`,
      'Cache-Control': 'no-store',
    },
  });
}
